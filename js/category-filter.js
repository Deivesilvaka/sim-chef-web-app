import { escapeHtml } from './ui.js';
import { icon } from './icons.js';

/**
 * Painel de filtro por categorias da home: as categorias agrupadas por assunto, com
 * busca por nome (sem acento) e um botão que já mostra quantas receitas vão aparecer.
 * A busca traz receitas de QUALQUER uma das categorias marcadas (regra da API).
 *
 * Os grupos são só de apresentação: a lista oficial continua vindo de GET /recipes/categories.
 * Categoria nova que não esteja aqui cai em "Outras", sem quebrar nada.
 */

export const CATEGORY_GROUPS = [
  { title: 'Refeições', keys: ['CAFE_DA_MANHA', 'ALMOCO', 'JANTAR', 'LANCHES'] },
  { title: 'Carnes, peixes e ovos', keys: ['CARNES', 'AVES', 'PEIXES_E_FRUTOS_DO_MAR', 'OVOS'] },
  {
    title: 'Pratos e acompanhamentos',
    keys: ['MASSAS', 'ARROZ_FEIJAO_E_GRAOS', 'LEGUMES_E_VERDURAS', 'SALADAS', 'SOPAS_E_CALDOS', 'MOLHOS'],
  },
  { title: 'Salgados e padaria', keys: ['SALGADOS', 'PETISCOS', 'PAES', 'LATICINIOS'] },
  { title: 'Doces', keys: ['DOCES', 'SOBREMESAS', 'BOLOS_E_TORTAS'] },
  { title: 'Bebidas', keys: ['BEBIDAS'] },
];

const COUNT_DEBOUNCE_MS = 250;
const foldText = (text) => text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Agrupa as categorias da API. Some com as sem receitas, a não ser que já estejam marcadas. */
export function groupCategories(items, selected = []) {
  const visible = items.filter((item) => item.count > 0 || selected.includes(item.key));
  const byKey = new Map(visible.map((item) => [item.key, item]));
  const used = new Set();
  const groups = CATEGORY_GROUPS.map((group) => ({
    title: group.title,
    items: group.keys.filter((key) => byKey.has(key)).map((key) => {
      used.add(key);
      return byKey.get(key);
    }),
  }));
  const others = visible.filter((item) => !used.has(item.key));
  if (others.length) groups.push({ title: 'Outras', items: others });
  return groups.filter((group) => group.items.length);
}

/**
 * Abre o painel. `countFor(keys)` devolve quantas receitas a busca teria com essas
 * categorias (e os outros filtros já aplicados). Resolve a nova lista de chaves, ou
 * `null` se a pessoa fechar sem aplicar.
 */
export function openCategoryFilter({ items, selected = [], countFor }) {
  return new Promise((resolve) => {
    const chosen = new Set(selected);
    const groups = groupCategories(items, selected);
    let result = null;
    let countTimer = null;
    let countRequest = 0;

    const dialog = document.createElement('dialog');
    dialog.className = 'dialog category-sheet';
    dialog.setAttribute('aria-labelledby', 'category-sheet-title');
    dialog.innerHTML = `
      <div class="category-sheet__head">
        <div class="category-sheet__title-row">
          <h2 class="dialog__title" id="category-sheet-title">${icon('sliders', { size: 20 })}Categorias</h2>
          <button type="button" class="icon-btn" data-act="close" aria-label="Fechar sem aplicar">${icon('x')}</button>
        </div>
        <label class="category-sheet__search">
          ${icon('search', { size: 18 })}
          <input type="search" id="category-sheet-search" placeholder="Buscar categoria" autocomplete="off" maxlength="40" aria-label="Buscar categoria" />
        </label>
      </div>
      <div class="category-sheet__body">
        ${groups
          .map(
            (group) => `
              <fieldset class="category-sheet__group">
                <legend>${escapeHtml(group.title)}</legend>
                <div class="category-sheet__options">
                  ${group.items
                    .map(
                      (item) => `
                        <label class="category-option" data-label="${escapeHtml(foldText(item.label))}">
                          <input type="checkbox" value="${escapeHtml(item.key)}" ${chosen.has(item.key) ? 'checked' : ''} />
                          <span class="category-option__box" aria-hidden="true">${icon('check', { size: 14 })}</span>
                          <span class="category-option__label">${escapeHtml(item.label)}</span>
                          <span class="category-option__count" aria-label="${Number(item.count)} receitas">${Number(item.count)}</span>
                        </label>
                      `,
                    )
                    .join('')}
                </div>
              </fieldset>
            `,
          )
          .join('')}
        <p class="category-sheet__empty" hidden>Nenhuma categoria com esse nome.</p>
      </div>
      <div class="category-sheet__foot">
        <p class="category-sheet__hint">Mostra receitas de qualquer uma das categorias marcadas.</p>
        <div class="category-sheet__actions">
          <button type="button" class="btn btn--ghost" data-act="clear">Limpar</button>
          <button type="button" class="btn btn--primary" data-act="apply"></button>
        </div>
      </div>
    `;
    document.body.appendChild(dialog);

    const search = dialog.querySelector('#category-sheet-search');
    const applyButton = dialog.querySelector('[data-act="apply"]');
    const clearButton = dialog.querySelector('[data-act="clear"]');
    const emptyText = dialog.querySelector('.category-sheet__empty');

    function setApply(label, disabled = false) {
      applyButton.textContent = label;
      applyButton.disabled = disabled;
    }

    // Conta quantas receitas a escolha traz; só vale a resposta da última pergunta.
    function refreshCount() {
      clearButton.disabled = chosen.size === 0;
      clearTimeout(countTimer);
      if (!countFor) {
        setApply('Aplicar');
        return;
      }
      setApply('Contando receitas…');
      const ticket = ++countRequest;
      countTimer = setTimeout(async () => {
        try {
          const total = await countFor([...chosen]);
          if (ticket !== countRequest) return;
          if (total === 0) setApply('Nenhuma receita', true);
          else setApply(`Ver ${total} ${total === 1 ? 'receita' : 'receitas'}`);
        } catch {
          if (ticket === countRequest) setApply('Aplicar');
        }
      }, COUNT_DEBOUNCE_MS);
    }

    dialog.addEventListener('change', (event) => {
      const input = event.target.closest('input[type="checkbox"]');
      if (!input) return;
      if (input.checked) chosen.add(input.value);
      else chosen.delete(input.value);
      refreshCount();
    });

    search.addEventListener('input', () => {
      const term = foldText(search.value.trim());
      let shown = 0;
      dialog.querySelectorAll('.category-sheet__group').forEach((group) => {
        let groupShown = 0;
        group.querySelectorAll('.category-option').forEach((option) => {
          const match = !term || option.dataset.label.includes(term);
          option.hidden = !match;
          if (match) groupShown += 1;
        });
        group.hidden = groupShown === 0;
        shown += groupShown;
      });
      emptyText.hidden = shown > 0;
    });
    // Enter na busca não envia nada nem fecha o painel.
    search.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') event.preventDefault();
    });

    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) {
        dialog.close();
        return;
      }
      const act = event.target.closest('[data-act]')?.dataset.act;
      if (act === 'close') dialog.close();
      else if (act === 'clear') {
        chosen.clear();
        dialog.querySelectorAll('input[type="checkbox"]').forEach((input) => {
          input.checked = false;
        });
        refreshCount();
      } else if (act === 'apply' && !applyButton.disabled) {
        result = [...chosen];
        dialog.close();
      }
    });

    dialog.addEventListener('close', () => {
      clearTimeout(countTimer);
      countRequest += 1;
      dialog.remove();
      resolve(result);
    });

    refreshCount();
    dialog.showModal();
    // No celular, focar a busca abriria o teclado por cima da lista: foca a primeira opção.
    (window.matchMedia('(pointer: coarse)').matches ? dialog.querySelector('input[type="checkbox"]') : search)?.focus();
  });
}
