import { api } from './api.js';
import { escapeHtml, messageFromError, toast, withBusy } from './ui.js';
import { icon } from './icons.js';

/**
 * Edição do plano de marmitas na tela: escolher outra receita, mover marmitas
 * (arrastando ou tocando) e baixar os lembretes para o calendário.
 * Toda regra é conferida de novo na API; aqui é só a interface.
 */

const minutesText = (minutes) => {
  const total = Math.round(Number(minutes) || 0);
  if (total < 60) return `${total} min`;
  const rest = total % 60;
  return rest ? `${Math.floor(total / 60)}h${String(rest).padStart(2, '0')}` : `${Math.floor(total / 60)}h`;
};

/**
 * Painel para escolher a receita que entra no lugar de outra. Mostra as sugestões da API
 * (pelo gosto da pessoa) e busca pelo nome. Resolve o id escolhido, ou null se fechou.
 *
 * `target`: { day, meal } ou { recipeId, pool }; `imageUrl(recipe)` monta a URL da foto.
 */
export function openRecipePicker({ target, heading, subtitle, imageUrl }) {
  return new Promise((resolve) => {
    let chosen = null;
    let searchTimer = null;
    let requestId = 0;

    const dialog = document.createElement('dialog');
    dialog.className = 'dialog sheet-dialog';
    dialog.setAttribute('aria-labelledby', 'picker-title');
    dialog.innerHTML = `
      <div class="sheet-dialog__head">
        <div class="sheet-dialog__title-row">
          <h2 id="picker-title" class="dialog__title">${icon('refresh', { size: 20 })}${escapeHtml(heading)}</h2>
          <button type="button" class="icon-btn" data-close aria-label="Fechar">${icon('x')}</button>
        </div>
        <p class="sheet-dialog__recipe">${escapeHtml(subtitle)}</p>
        <label class="picker__search">
          ${icon('search', { size: 18 })}
          <span class="sr-only">Buscar receita pelo nome</span>
          <input type="search" maxlength="60" placeholder="Buscar pelo nome" autocomplete="off" data-search />
        </label>
        <p class="sheet-dialog__note" data-freezer-note hidden>${icon('snowflake', { size: 16 })}<span>Essa marmita fica depois do 3º dia: as receitas congeláveis aparecem primeiro.</span></p>
      </div>
      <div class="sheet-dialog__body" tabindex="-1" aria-live="polite">
        <div class="sheet-dialog__loading"><div class="skeleton sheet-skeleton"></div><div class="skeleton sheet-skeleton"></div><div class="skeleton sheet-skeleton"></div></div>
      </div>
      <div class="sheet-dialog__foot">
        <div class="dialog__actions">
          <button type="button" class="btn btn--ghost" data-close>Cancelar</button>
        </div>
      </div>
    `;
    document.body.appendChild(dialog);

    const body = dialog.querySelector('.sheet-dialog__body');
    const search = dialog.querySelector('[data-search]');
    const freezerNote = dialog.querySelector('[data-freezer-note]');

    function render(result, query) {
      freezerNote.hidden = !result.needsFreezer;
      if (!result.recipes.length) {
        body.innerHTML = `<p class="sheet-dialog__empty">${
          query ? 'Nenhuma receita com esse nome serve para essa refeição.' : 'Não há outras receitas para essa refeição.'
        }</p>`;
        return;
      }
      body.innerHTML = `
        <ul class="picker__list">
          ${result.recipes
            .map((recipe) => {
              const src = imageUrl(recipe);
              const warn = result.needsFreezer && !recipe.freezable;
              return `
                <li>
                  <button type="button" class="picker__option" data-pick="${escapeHtml(recipe.id)}">
                    <span class="picker__thumb">${src ? `<img src="${escapeHtml(src)}" alt="" loading="lazy" />` : icon('chef', { size: 22 })}</span>
                    <span class="picker__text">
                      <strong>${escapeHtml(recipe.title)}</strong>
                      <span class="picker__meta">
                        ${icon('clock', { size: 13 })}${escapeHtml(minutesText(recipe.prepTimeMinutes))}
                        ${recipe.freezable ? `<span class="badge badge--cold">${icon('snowflake', { size: 12 })}Congelável</span>` : ''}
                        ${recipe.inPlan ? '<span class="badge badge--neutral">Já está no plano</span>' : ''}
                      </span>
                      ${warn ? '<span class="picker__warn">Não congela: coma nos 3 primeiros dias ou prepare no meio da semana.</span>' : ''}
                    </span>
                  </button>
                </li>`;
            })
            .join('')}
        </ul>`;
      body.querySelectorAll('[data-pick]').forEach((button) =>
        button.addEventListener('click', () => {
          chosen = button.dataset.pick;
          dialog.close();
        }),
      );
    }

    async function load(query = '') {
      const id = ++requestId;
      try {
        const result = await api.getMealPrepAlternatives(target, query);
        // Resposta velha (a pessoa já digitou outra coisa) é descartada.
        if (!dialog.open || id !== requestId) return;
        render(result, query);
      } catch (error) {
        if (!dialog.open || id !== requestId) return;
        body.innerHTML = `
          <div class="sheet-dialog__error">
            <p>${escapeHtml(messageFromError(error))}</p>
            <button type="button" class="btn btn--soft btn--sm" data-retry>${icon('refresh', { size: 16 })}Tentar de novo</button>
          </div>`;
        body.querySelector('[data-retry]').addEventListener('click', () => load(search.value.trim()));
      }
    }

    search.addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => load(search.value.trim()), 300);
    });

    dialog.querySelectorAll('[data-close]').forEach((button) => button.addEventListener('click', () => dialog.close()));
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) dialog.close();
    });
    dialog.addEventListener('close', () => {
      clearTimeout(searchTimer);
      dialog.remove();
      resolve(chosen);
    });

    dialog.showModal();
    search.focus();
    load();
  });
}

// ---------- lembretes no calendário ----------

const THAW_TIMES = ['19:00', '20:00', '21:00', '22:00'];
const pad = (value) => String(value).padStart(2, '0');
const isoDate = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

/** Próximas segundas-feiras (a desta semana, se hoje ainda é domingo ou segunda). */
function upcomingMondays(count = 4) {
  const today = new Date();
  today.setHours(12, 0, 0, 0);
  const day = today.getDay(); // 0 = domingo, 1 = segunda
  const first = new Date(today);
  first.setDate(today.getDate() + (day === 1 ? 0 : (8 - day) % 7));
  return Array.from({ length: count }, (_, index) => {
    const monday = new Date(first);
    monday.setDate(first.getDate() + index * 7);
    return monday;
  });
}

/**
 * Janela para baixar os lembretes (.ics): escolhe a semana e o horário de tirar do
 * freezer. O arquivo vem da API, gerado na hora, e não fica guardado em lugar nenhum.
 */
export function openCalendarDialog({ hasFreezer, download }) {
  return new Promise((resolve) => {
    const mondays = upcomingMondays();
    const weekLabel = (monday) => {
      const sunday = new Date(monday);
      sunday.setDate(monday.getDate() - 1);
      const fmt = (date) => `${pad(date.getDate())}/${pad(date.getMonth() + 1)}`;
      return `Semana de ${fmt(monday)} (preparo no domingo ${fmt(sunday)})`;
    };

    const dialog = document.createElement('dialog');
    dialog.className = 'dialog';
    dialog.setAttribute('aria-labelledby', 'calendar-title');
    dialog.innerHTML = `
      <form method="dialog" class="dialog__body calendar-form" novalidate>
        <h2 id="calendar-title" class="dialog__title">${icon('bell', { size: 20 })}Lembretes no calendário</h2>
        <p class="dialog__text">Baixe um arquivo e abra no celular: os lembretes entram no Google Agenda, no calendário do iPhone ou no da Samsung.</p>
        <div class="field">
          <label for="calendar-week">Semana das marmitas</label>
          <select id="calendar-week">
            ${mondays.map((monday) => `<option value="${isoDate(monday)}">${escapeHtml(weekLabel(monday))}</option>`).join('')}
          </select>
        </div>
        ${hasFreezer
          ? `<fieldset class="field">
              <legend>Lembrete para tirar do freezer, na noite anterior</legend>
              <div class="chip-picker">
                ${THAW_TIMES.map(
                  (time) => `
                    <label class="chip-toggle">
                      <input type="radio" name="thaw-time" value="${time}" ${time === '20:00' ? 'checked' : ''} />
                      <span>${icon('check', { size: 14 })}${time.replace(':00', 'h')}</span>
                    </label>`,
                ).join('')}
              </div>
            </fieldset>`
          : '<p class="hint">Este plano não tem marmitas para congelar: o arquivo traz só o dia do preparo.</p>'}
        <p class="hint">Mudou o plano depois? Baixe de novo e confira se o calendário não ficou com os lembretes antigos.</p>
        <div class="dialog__actions">
          <button type="button" class="btn btn--ghost" data-close>Cancelar</button>
          <button type="submit" class="btn btn--primary" data-download>${icon('download', { size: 16 })}Baixar lembretes</button>
        </div>
      </form>`;
    document.body.appendChild(dialog);

    const form = dialog.querySelector('form');
    const button = dialog.querySelector('[data-download]');
    let downloaded = false;

    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const week = dialog.querySelector('#calendar-week').value;
      const thawTime = dialog.querySelector('input[name="thaw-time"]:checked')?.value || '20:00';
      let timeZone = '';
      try {
        timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
      } catch {
        // sem Intl: a API usa o horário de Brasília
      }
      withBusy(button, async () => {
        try {
          await download({ week, thawTime, timeZone });
          downloaded = true;
          dialog.close();
        } catch (error) {
          toast(messageFromError(error), 'error');
        }
      });
    });
    dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close());
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) dialog.close();
    });
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(downloaded);
    });

    dialog.showModal();
    dialog.querySelector('#calendar-week').focus();
  });
}

// ---------- mover marmitas (arrastar ou tocar) ----------

const DRAG_THRESHOLD = 6;
/** Faixa perto da borda (px) em que a página rola sozinha durante o arraste. */
const EDGE = 80;
const MAX_SCROLL_SPEED = 9;

/**
 * Altura em px de uma variável CSS (cabeçalho fixo e barra de abas do celular). Mede com
 * um elemento de teste porque o valor pode ser um calc() (ex.: barra + área segura do iPhone).
 */
function cssPx(name) {
  const probe = document.createElement('div');
  probe.style.cssText = `position:absolute;visibility:hidden;pointer-events:none;width:0;height:var(${name}, 0px)`;
  document.body.appendChild(probe);
  const height = probe.getBoundingClientRect().height;
  probe.remove();
  return height || 0;
}

const slotOf = (element) => ({ day: Number(element.dataset.day), meal: element.dataset.meal });
const sameSlot = (a, b) => a.dataset.day === b.dataset.day && a.dataset.meal === b.dataset.meal;

/**
 * Liga o mover de marmitas na grade da semana (`.week__slot` com data-day, data-meal e
 * data-pool, e um botão `[data-move]`).
 *
 * - Arrastar o botão (mouse ou dedo) e soltar em outra marmita do mesmo grupo.
 * - Tocar/clicar no botão escolhe a marmita; tocar no botão de outra troca as duas.
 *   Funciona no teclado (Enter/Espaço) e para quem não consegue arrastar. Esc cancela.
 *
 * `onMove(from, to)` faz a troca (API) e redesenha a grade. Devolve uma função que
 * desliga os eventos globais (chamar antes de redesenhar).
 */
export function attachMealMove(grid, { onMove, announce }) {
  let selected = null;
  let drag = null;

  const slots = () => Array.from(grid.querySelectorAll('.week__slot'));
  const clearMarks = () =>
    slots().forEach((slot) => slot.classList.remove('is-drop-target', 'is-drop-invalid', 'is-dragging', 'is-selected', 'is-movable'));

  function select(slot) {
    selected = slot;
    clearMarks();
    slot.classList.add('is-selected');
    slot.querySelector('[data-move]').setAttribute('aria-pressed', 'true');
    // Destaca os lugares possíveis (mesmo grupo).
    slots()
      .filter((other) => other !== slot && other.dataset.pool === slot.dataset.pool)
      .forEach((other) => other.classList.add('is-movable'));
    announce(`${slot.dataset.label} escolhida. Agora toque no botão de mover de outra marmita para trocar de lugar, ou Esc para cancelar.`);
  }

  function unselect() {
    if (!selected) return;
    selected.querySelector('[data-move]')?.setAttribute('aria-pressed', 'false');
    selected = null;
    clearMarks();
  }

  async function move(fromSlot, toSlot) {
    if (fromSlot.dataset.pool !== toSlot.dataset.pool) {
      toast('Marmita de café da manhã só troca de lugar com outra de café da manhã.', 'error');
      return;
    }
    const from = slotOf(fromSlot);
    const to = slotOf(toSlot);
    unselect();
    await onMove(from, to);
  }

  grid.addEventListener('click', (event) => {
    const button = event.target.closest('[data-move]');
    if (!button || drag?.moved) return;
    const slot = button.closest('.week__slot');
    if (!selected) select(slot);
    else if (sameSlot(selected, slot)) {
      unselect();
      announce('Escolha cancelada.');
    } else move(selected, slot);
  });

  grid.addEventListener('pointerdown', (event) => {
    const button = event.target.closest('[data-move]');
    if (!button || event.button > 0) return;
    drag = {
      slot: button.closest('.week__slot'),
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
      ghost: null,
      over: null,
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      frame: 0,
    };
  });

  /** Destaca o lugar sob o dedo/mouse (válido em verde, outro grupo em vermelho). */
  function hitTest() {
    const under = document.elementFromPoint(drag.x, drag.y);
    const over = under?.closest('.week__slot');
    if (drag.over && drag.over !== over) drag.over.classList.remove('is-drop-target', 'is-drop-invalid');
    drag.over = over && grid.contains(over) && over !== drag.slot ? over : null;
    if (drag.over) {
      drag.over.classList.add(drag.over.dataset.pool === drag.slot.dataset.pool ? 'is-drop-target' : 'is-drop-invalid');
    }
  }

  /**
   * Enquanto arrasta perto da borda de cima ou de baixo, a página rola sozinha (mais
   * rápido quanto mais perto), mesmo com o dedo parado: dá para levar uma marmita de
   * segunda para domingo no celular.
   */
  function autoScroll() {
    if (!drag?.moved) return;
    const top = drag.insetTop + EDGE;
    const bottom = window.innerHeight - drag.insetBottom - EDGE;
    let speed = 0;
    // Devagar no começo da faixa, mais rápido bem na borda (px por quadro, ~60 por segundo).
    if (drag.y < top) speed = -Math.min(MAX_SCROLL_SPEED, Math.ceil((top - drag.y) / 10));
    else if (drag.y > bottom) speed = Math.min(MAX_SCROLL_SPEED, Math.ceil((drag.y - bottom) / 10));
    if (speed) {
      window.scrollBy(0, speed);
      hitTest();
    }
    drag.frame = requestAnimationFrame(autoScroll);
  }

  function cancelDrag() {
    if (!drag) return;
    cancelAnimationFrame(drag.frame);
    drag.ghost?.remove();
    drag.slot.classList.remove('is-dragging');
    drag.over?.classList.remove('is-drop-target', 'is-drop-invalid');
  }

  function onPointerMove(event) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (!drag.moved) {
      if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < DRAG_THRESHOLD) return;
      drag.moved = true;
      unselect();
      drag.slot.classList.add('is-dragging');
      const ghost = document.createElement('div');
      ghost.className = 'week__ghost';
      ghost.textContent = drag.slot.dataset.title;
      ghost.setAttribute('aria-hidden', 'true');
      document.body.appendChild(ghost);
      drag.ghost = ghost;
      // Medido uma vez por arraste (não a cada quadro).
      drag.insetTop = cssPx('--header-h');
      drag.insetBottom = cssPx('--tabbar-h');
      drag.frame = requestAnimationFrame(autoScroll);
    }
    event.preventDefault();
    drag.x = event.clientX;
    drag.y = event.clientY;
    // A etiqueta segue o dedo, sem sair da tela (no celular o dedo fica perto da borda).
    const ghostX = Math.max(8, Math.min(event.clientX + 12, window.innerWidth - drag.ghost.offsetWidth - 8));
    const ghostY = Math.max(8, Math.min(event.clientY + 12, window.innerHeight - drag.ghost.offsetHeight - 8));
    drag.ghost.style.transform = `translate(${ghostX}px, ${ghostY}px)`;
    hitTest();
  }

  function onPointerEnd(event) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const { moved, over, slot } = drag;
    cancelDrag();
    if (moved) {
      // O click que vem depois de arrastar não deve escolher a marmita.
      setTimeout(() => {
        drag = null;
      }, 0);
      if (event.type === 'pointerup' && over) move(slot, over);
    } else {
      drag = null;
    }
  }

  function onKey(event) {
    if (event.key === 'Escape' && drag?.moved) {
      // Esc durante o arraste: solta sem mover.
      cancelDrag();
      drag = null;
      announce('Movimento cancelado.');
      return;
    }
    if (event.key === 'Escape' && selected) {
      unselect();
      announce('Escolha cancelada.');
    }
  }

  window.addEventListener('pointermove', onPointerMove, { passive: false });
  window.addEventListener('pointerup', onPointerEnd);
  window.addEventListener('pointercancel', onPointerEnd);
  document.addEventListener('keydown', onKey);

  return () => {
    cancelDrag();
    drag = null;
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerEnd);
    window.removeEventListener('pointercancel', onPointerEnd);
    document.removeEventListener('keydown', onKey);
  };
}
