import { api } from './api.js';
import { escapeHtml, messageFromError, toast, withBusy } from './ui.js';
import { icon } from './icons.js';
import { scaleIngredient } from './ingredient-scale.js';

/** Texto do aviso depois de mandar ingredientes para a lista de compras. */
export function shoppingResultMessage(result) {
  if (!result.added) return 'Esses ingredientes já estão na sua lista de compras.';
  const added = `${result.added} ${result.added === 1 ? 'item adicionado' : 'itens adicionados'} à lista de compras.`;
  const skipped = result.skipped ? ` ${result.skipped} já ${result.skipped === 1 ? 'estava' : 'estavam'} lá.` : '';
  return added + skipped;
}

/**
 * Painel por cima da tela (não troca de página) com os ingredientes de uma receita,
 * como na página da receita: a pessoa marca o que já tem e, no fim, manda o resto para
 * a lista de compras. Fecha no X, no "Fechar", no Esc ou tocando fora.
 *
 * `checked`: Set com os IDs dos ingredientes marcados. É alterado no lugar, então quem
 * chama pode guardar e reabrir o painel com as marcações de antes.
 * Resolve `true` se adicionou à lista, `false` se só fechou.
 */
export function openIngredientsSheet({ recipeId, title, batches = 1, checked = new Set() }) {
  return new Promise((resolve) => {
    let recipe = null;
    let added = false;

    const dialog = document.createElement('dialog');
    dialog.className = 'dialog sheet-dialog';
    dialog.setAttribute('aria-labelledby', 'ingredients-sheet-title');
    dialog.innerHTML = `
      <div class="sheet-dialog__head">
        <div class="sheet-dialog__title-row">
          <h2 id="ingredients-sheet-title" class="dialog__title">${icon('list', { size: 20 })}Ingredientes</h2>
          <button type="button" class="icon-btn" data-close aria-label="Fechar">${icon('x')}</button>
        </div>
        <p class="sheet-dialog__recipe">${escapeHtml(title)}</p>
        <p class="sheet-dialog__note" data-batches-note hidden></p>
      </div>
      <div class="sheet-dialog__body" tabindex="-1">
        <div class="sheet-dialog__loading"><div class="skeleton sheet-skeleton"></div><div class="skeleton sheet-skeleton"></div><div class="skeleton sheet-skeleton"></div></div>
      </div>
      <div class="sheet-dialog__foot">
        <p class="sheet-dialog__hint" aria-live="polite">Marque o que você já tem em casa.</p>
        <div class="dialog__actions">
          <button type="button" class="btn btn--ghost" data-close>Fechar</button>
          <button type="button" class="btn btn--primary" data-add disabled>${icon('cart', { size: 16 })}<span data-add-label>Adicionar à lista</span></button>
        </div>
      </div>
    `;
    document.body.appendChild(dialog);

    const body = dialog.querySelector('.sheet-dialog__body');
    const hint = dialog.querySelector('.sheet-dialog__hint');
    const addButton = dialog.querySelector('[data-add]');
    const addLabel = dialog.querySelector('[data-add-label]');

    const missing = () => (recipe ? recipe.ingredients.filter((item) => !checked.has(item.id)) : []);
    // No plano a receita pode ser feita 1,5×, 2×...: as quantidades já vêm multiplicadas,
    // e a lista de compras recebe as porções (a API recalcula do mesmo jeito).
    const factor = batches > 0 ? batches : 1;
    const targetServings = () => (recipe && factor !== 1 ? Number(recipe.servings) * factor : null);

    function updateFooter() {
      if (!recipe) return;
      const total = recipe.ingredients.length;
      const left = missing().length;
      addButton.disabled = left === 0;
      addLabel.textContent =
        left === 0 ? 'Nada para comprar' : `Adicionar ${left} à lista`;
      hint.textContent =
        checked.size === 0 || total === left
          ? 'Marque o que você já tem em casa.'
          : left === 0
            ? 'Você já tem tudo. Bom preparo!'
            : `${total - left} de ${total} marcados. Só os não marcados vão para a lista.`;
    }

    function renderList() {
      // Esquece marcações de ingredientes que a receita não tem mais (receita editada).
      const ids = new Set(recipe.ingredients.map((item) => item.id));
      [...checked].forEach((id) => { if (!ids.has(id)) checked.delete(id); });

      const note = dialog.querySelector('[data-batches-note]');
      if (factor !== 1 && Number(recipe.servings) > 0) {
        const times = String(factor).replace('.', ',');
        const portions = String(Number(recipe.servings) * factor).replace('.', ',');
        note.innerHTML = `${icon('info', { size: 16 })}<span>Quantidades para fazer ${escapeHtml(times)}× a receita (${escapeHtml(portions)} porções), como no plano.</span>`;
        note.hidden = false;
      }

      body.innerHTML = recipe.ingredients.length
        ? `<ul class="ingredient-list">
            ${recipe.ingredients
              .map(
                (item) => `
                  <li>
                    <label class="ingredient">
                      <input type="checkbox" data-ingredient-id="${escapeHtml(item.id)}" ${checked.has(item.id) ? 'checked' : ''} />
                      <span>${escapeHtml(scaleIngredient(item.description, factor))}</span>
                    </label>
                  </li>`,
              )
              .join('')}
          </ul>`
        : '<p class="sheet-dialog__empty">Esta receita não tem ingredientes cadastrados.</p>';
      body.querySelectorAll('[data-ingredient-id]').forEach((input) =>
        input.addEventListener('change', () => {
          if (input.checked) checked.add(input.dataset.ingredientId);
          else checked.delete(input.dataset.ingredientId);
          updateFooter();
        }),
      );
      updateFooter();
    }

    async function load() {
      try {
        recipe = await api.getRecipe(recipeId);
        if (!dialog.open) return;
        renderList();
      } catch (error) {
        if (!dialog.open) return;
        body.innerHTML = `
          <div class="sheet-dialog__error">
            <p>${escapeHtml(messageFromError(error))}</p>
            <button type="button" class="btn btn--soft btn--sm" data-retry>${icon('refresh', { size: 16 })}Tentar de novo</button>
          </div>`;
        body.querySelector('[data-retry]').addEventListener('click', () => {
          body.innerHTML = '<div class="sheet-dialog__loading"><div class="skeleton sheet-skeleton"></div><div class="skeleton sheet-skeleton"></div></div>';
          load();
        });
      }
    }

    addButton.addEventListener('click', () =>
      withBusy(addButton, async () => {
        const owned = recipe.ingredients.filter((item) => checked.has(item.id)).map((item) => item.id);
        try {
          const result = await api.addRecipeToShoppingList(recipeId, owned, targetServings());
          toast(shoppingResultMessage(result), 'success');
          added = true;
          dialog.close();
        } catch (error) {
          toast(messageFromError(error), 'error');
        }
      }),
    );

    dialog.querySelectorAll('[data-close]').forEach((button) => button.addEventListener('click', () => dialog.close()));
    // Tocar fora do painel fecha.
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) dialog.close();
    });
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(added);
    });

    dialog.showModal();
    dialog.querySelector('[data-close]').focus();
    load();
  });
}
