import { api } from './api.js';
import { escapeHtml, toast, messageFromError, confirmDialog, withBusy, promptDialog } from './ui.js';
import { icon } from './icons.js';

/**
 * Listas feitas à mão dentro da lista de compras ("Churrasco de sábado", "Feira do mês").
 * Cada uma é uma seção ao lado das seções de receita e vai junto no compartilhamento.
 * Toda regra (acesso, Premium do dono, limites, nome reservado) é conferida na API.
 */

/** Iguais aos limites da API (que confere de novo). */
export const SECTION_LIMITS = { NAME: 60, ITEM: 200, ITEMS_PER_REQUEST: 50 };

/** Texto colado vira itens: um por linha (ou separados por vírgula numa linha só). */
export function parseItems(text) {
  const lines = String(text || '').split(/\r?\n/);
  const parts = lines.length === 1 ? lines[0].split(/[,;]/) : lines;
  const seen = new Set();
  const items = [];
  for (const raw of parts) {
    const item = raw.replace(/^\s*[-*•·]\s*/, '').replace(/\s+/g, ' ').trim().slice(0, SECTION_LIMITS.ITEM);
    const key = item.toLowerCase();
    if (!item || seen.has(key)) continue;
    seen.add(key);
    items.push(item);
  }
  return items;
}

/** Diálogo "Nova lista": nome + itens. Resolve `{ name, items }` ou `null`. */
export function openNewSectionDialog() {
  return new Promise((resolve) => {
    const dialog = document.createElement('dialog');
    dialog.className = 'dialog';
    dialog.innerHTML = `
      <form method="dialog" class="dialog__body" novalidate>
        <div class="dialog__icon">${icon('cart', { size: 22 })}</div>
        <h2 class="dialog__title">Nova lista</h2>
        <div class="field">
          <label for="section-name">Nome</label>
          <input id="section-name" type="text" maxlength="${SECTION_LIMITS.NAME}" autocomplete="off"
            placeholder="Ex.: Churrasco de sábado, Feira do mês" aria-describedby="section-name-error" />
          <span class="field__error" id="section-name-error" aria-live="polite"></span>
        </div>
        <div class="field">
          <label for="section-items">Itens</label>
          <textarea id="section-items" rows="6" aria-describedby="section-items-hint section-items-error"
            placeholder="Um por linha:&#10;2 kg de picanha&#10;carvão&#10;pão de alho"></textarea>
          <span class="hint" id="section-items-hint">Um item por linha. Dá para colar uma lista pronta.</span>
          <span class="field__error" id="section-items-error" aria-live="polite"></span>
        </div>
        <div class="dialog__actions">
          <button type="button" class="btn btn--ghost" data-cancel>Cancelar</button>
          <button type="submit" class="btn btn--primary">${icon('plus', { size: 16 })}Criar lista</button>
        </div>
      </form>`;
    document.body.appendChild(dialog);
    const nameInput = dialog.querySelector('#section-name');
    const itemsInput = dialog.querySelector('#section-items');
    const nameError = dialog.querySelector('#section-name-error');
    const itemsError = dialog.querySelector('#section-items-error');
    let result = null;

    // O aviso some assim que a pessoa corrige o campo.
    for (const [input, error] of [[nameInput, nameError], [itemsInput, itemsError]]) {
      input.addEventListener('input', () => {
        error.textContent = '';
        input.removeAttribute('aria-invalid');
      });
    }

    dialog.querySelector('form').addEventListener('submit', (event) => {
      event.preventDefault();
      const name = nameInput.value.replace(/\s+/g, ' ').trim();
      const items = parseItems(itemsInput.value);
      nameError.textContent = name ? '' : 'Dê um nome para a lista.';
      itemsError.textContent = !items.length
        ? 'Escreva pelo menos um item.'
        : items.length > SECTION_LIMITS.ITEMS_PER_REQUEST
          ? `Adicione no máximo ${SECTION_LIMITS.ITEMS_PER_REQUEST} itens de uma vez.`
          : '';
      nameInput.toggleAttribute('aria-invalid', !name);
      itemsInput.toggleAttribute('aria-invalid', Boolean(itemsError.textContent));
      if (!name) return nameInput.focus();
      if (itemsError.textContent) return itemsInput.focus();
      result = { name, items };
      dialog.close();
    });
    dialog.querySelector('[data-cancel]').addEventListener('click', () => dialog.close());
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) dialog.close();
    });
    dialog.addEventListener('close', () => {
      resolve(result);
      dialog.remove();
    });
    dialog.showModal();
    nameInput.focus();
  });
}

/** Botões de renomear/apagar no título de uma lista feita à mão. */
export function sectionActionsHtml(group) {
  if (!group.custom) return '';
  const name = escapeHtml(group.recipeTitle);
  return `
    <span class="shopping-group__actions">
      <button type="button" class="icon-btn" data-section-rename="${name}" aria-label="Renomear ${name}" title="Renomear">${icon('edit', { size: 16 })}</button>
      <button type="button" class="icon-btn" data-section-delete="${name}" aria-label="Apagar a lista ${name}" title="Apagar lista">${icon('trash', { size: 16 })}</button>
    </span>`;
}

/** Campo para pôr mais itens numa lista feita à mão. */
export function sectionAddFormHtml(group) {
  if (!group.custom) return '';
  const name = escapeHtml(group.recipeTitle);
  return `
    <form class="shopping-add" data-section-add="${name}" novalidate>
      <input type="text" maxlength="${SECTION_LIMITS.ITEM}" autocomplete="off" placeholder="Adicionar item" aria-label="Adicionar item em ${name}" />
      <button type="submit" class="btn btn--soft btn--sm">${icon('plus', { size: 16 })}<span class="sr-only">Adicionar</span></button>
    </form>`;
}

/** Campo para pôr itens na "Minha lista" (lista padrão, de todos os planos). */
export function defaultAddFormHtml() {
  return `
    <form class="shopping-add" data-default-add novalidate>
      <input type="text" maxlength="${SECTION_LIMITS.ITEM}" autocomplete="off" placeholder="Adicionar item" aria-label="Adicionar item na Minha lista" />
      <button type="submit" class="btn btn--soft btn--sm">${icon('plus', { size: 16 })}<span class="sr-only">Adicionar</span></button>
    </form>`;
}

const DEFAULT_OPEN_KEY = 'simchef.shoppingDefaultOpen';

/** "Minha lista" aberta ou fechada: lembra a escolha neste aparelho (começa aberta). */
export function isDefaultSectionOpen() {
  try {
    return localStorage.getItem(DEFAULT_OPEN_KEY) !== '0';
  } catch {
    return true;
  }
}

export function rememberDefaultSectionOpen(open) {
  try {
    localStorage.setItem(DEFAULT_OPEN_KEY, open ? '1' : '0');
  } catch {
    // Sem localStorage (modo privado antigo): só não lembra.
  }
}

/** Botão de editar o texto do item (qualquer item, menos os eletrodomésticos). */
export function itemEditButtonHtml(item) {
  if (item.productId) return '';
  return `<button type="button" class="icon-btn shopping-item__edit" data-edit-item="${escapeHtml(item.id)}" aria-label="Editar ${escapeHtml(item.description)}" title="Editar">${icon('edit', { size: 16 })}</button>`;
}

/**
 * Liga renomear/apagar/adicionar/editar. `reload()` busca a lista de novo na API (ela pode
 * ser compartilhada: o que voltar do servidor é o que vale).
 */
export function bindSectionTools(root, { findItem, reload }) {
  root.querySelectorAll('[data-section-rename]').forEach((button) =>
    button.addEventListener('click', async () => {
      const current = button.dataset.sectionRename;
      const next = await promptDialog({
        title: 'Renomear lista',
        label: 'Nome',
        value: current,
        maxLength: SECTION_LIMITS.NAME,
        confirmLabel: 'Renomear',
      });
      if (!next || next === current) return;
      try {
        await api.renameShoppingSection(current, next);
        toast('Lista renomeada.', 'success');
        await reload();
      } catch (error) {
        toast(messageFromError(error), 'error');
      }
    }),
  );

  root.querySelectorAll('[data-section-delete]').forEach((button) =>
    button.addEventListener('click', async () => {
      const name = button.dataset.sectionDelete;
      const confirmed = await confirmDialog({
        title: `Apagar “${name}”?`,
        message: 'A lista sai com todos os itens dela, para todo mundo que usa esta lista de compras. Isso não pode ser desfeito.',
        confirmLabel: 'Apagar lista',
        danger: true,
        iconName: 'trash',
      });
      if (!confirmed) return;
      try {
        await api.deleteShoppingSection(name);
        toast('Lista apagada.', 'success');
        await reload();
      } catch (error) {
        toast(messageFromError(error), 'error');
      }
    }),
  );

  root.querySelectorAll('[data-section-add]').forEach((form) =>
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const input = form.querySelector('input');
      const items = parseItems(input.value);
      if (!items.length) return input.focus();
      await withBusy(form.querySelector('button'), async () => {
        try {
          const result = await api.addShoppingSectionItems(form.dataset.sectionAdd, items);
          if (!result.added) toast('Esse item já está na lista.', 'info');
          await reload();
          // Continua digitando o próximo item na mesma lista.
          document.querySelector(`[data-section-add="${CSS.escape(form.dataset.sectionAdd)}"] input`)?.focus();
        } catch (error) {
          toast(messageFromError(error), 'error');
        }
      });
    }),
  );

  root.querySelectorAll('[data-default-add]').forEach((form) =>
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const input = form.querySelector('input');
      const items = parseItems(input.value);
      if (!items.length) return input.focus();
      await withBusy(form.querySelector('button'), async () => {
        try {
          const result = await api.addShoppingDefaultItems(items);
          if (!result.added) toast('Esse item já está na lista.', 'info');
          await reload();
          document.querySelector('[data-default-add] input')?.focus();
        } catch (error) {
          toast(messageFromError(error), 'error');
        }
      });
    }),
  );

  root.querySelectorAll('[data-edit-item]').forEach((button) =>
    button.addEventListener('click', async () => {
      const item = findItem(button.dataset.editItem);
      if (!item) return;
      const next = await promptDialog({
        title: 'Editar item',
        label: 'Item',
        value: item.description,
        maxLength: SECTION_LIMITS.ITEM,
        validate: () => '',
      });
      if (!next || next === item.description) return;
      try {
        await api.updateShoppingItemText(item.id, next);
        await reload();
      } catch (error) {
        toast(messageFromError(error), 'error');
      }
    }),
  );
}
