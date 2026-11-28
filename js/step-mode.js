import { confirmDialog, escapeHtml } from './ui.js';
import { icon } from './icons.js';
import { createCookTimer } from './cook-timer.js';

/**
 * Modo Passo a Passo: tela cheia para cozinhar acompanhando a receita.
 * Primeiro os ingredientes (em telas de até 8, para não virar uma lista enorme),
 * depois um passo do modo de preparo por tela e, no fim, a tela de conclusão.
 * Aberto para todo mundo (não depende de Premium nem de login).
 * O botão "Timer" no topo abre um timer de cozinha configurável (cook-timer.js).
 */

/** Máximo de ingredientes por tela: cabe num celular sem rolar e com letra grande. */
const INGREDIENTS_PER_SCREEN = 8;
const SWIPE_MIN_DISTANCE = 60;

/**
 * Divide os ingredientes em telas equilibradas: 17 viram 6+6+5 (e não 8+8+1),
 * para nenhuma tela ficar com um item sobrando.
 */
export function splitIngredients(ingredients, maxPerScreen = INGREDIENTS_PER_SCREEN) {
  if (ingredients.length === 0) return [];
  const screens = Math.ceil(ingredients.length / maxPerScreen);
  const perScreen = Math.ceil(ingredients.length / screens);
  const chunks = [];
  for (let start = 0; start < ingredients.length; start += perScreen) {
    chunks.push(ingredients.slice(start, start + perScreen));
  }
  return chunks;
}

function buildScreens(recipe) {
  const ingredients = recipe.ingredients.map((item, index) => ({ index, text: item.description }));
  const ingredientChunks = splitIngredients(ingredients);
  const steps = recipe.instructions.map((item) => item.description);

  return [
    ...ingredientChunks.map((items, page) => ({
      type: 'ingredients',
      items,
      page: page + 1,
      pages: ingredientChunks.length,
    })),
    ...steps.map((text, index) => ({ type: 'step', text, number: index + 1, total: steps.length })),
    { type: 'done' },
  ];
}

/** Mantém a tela acesa enquanto a pessoa cozinha (onde o navegador permitir). */
function createWakeLock() {
  let sentinel = null;
  let active = false;

  async function request() {
    if (!active || !('wakeLock' in navigator) || document.visibilityState !== 'visible') return;
    try {
      sentinel = await navigator.wakeLock.request('screen');
    } catch {
      // sem permissão ou sem suporte: o modo funciona igual, só sem manter a tela acesa
    }
  }
  const onVisibility = () => request();

  return {
    start() {
      active = true;
      document.addEventListener('visibilitychange', onVisibility);
      request();
    },
    stop() {
      active = false;
      document.removeEventListener('visibilitychange', onVisibility);
      sentinel?.release().catch(() => {});
      sentinel = null;
    },
  };
}

/**
 * Abre o modo. `checked` são os índices dos ingredientes já marcados na página;
 * `onClose(checked)` devolve as marcações para a página ficar igual.
 */
export function openStepMode(recipe, { checked = new Set(), onClose } = {}) {
  const screens = buildScreens(recipe);
  const marked = new Set(checked);
  let current = 0;

  const dialog = document.createElement('dialog');
  dialog.className = 'step-mode';
  dialog.setAttribute('aria-label', `Modo Passo a Passo: ${recipe.title}`);
  dialog.innerHTML = `
    <div class="step-mode__frame">
      <header class="step-mode__top">
        <div class="step-mode__heading">
          <span class="step-mode__mode">${icon('play', { size: 14 })}Passo a Passo</span>
          <strong class="step-mode__recipe">${escapeHtml(recipe.title)}</strong>
        </div>
        <button type="button" class="step-mode__timer">${icon('timer', { size: 22 })}<span class="step-mode__timer-text">Timer</span></button>
        <button type="button" class="step-mode__close" data-action="close" aria-label="Fechar o modo Passo a Passo">${icon('x', { size: 24 })}</button>
      </header>
      <div class="step-mode__progress" aria-hidden="true"><div class="step-mode__bar"></div></div>
      <main class="step-mode__body" aria-live="polite"></main>
      <footer class="step-mode__nav">
        <button type="button" class="btn step-mode__btn" data-action="prev">${icon('chevronLeft', { size: 22 })}Voltar</button>
        <span class="step-mode__counter"></span>
        <button type="button" class="btn btn--primary step-mode__btn" data-action="next"></button>
      </footer>
    </div>
  `;
  document.body.appendChild(dialog);

  const body = dialog.querySelector('.step-mode__body');
  const bar = dialog.querySelector('.step-mode__bar');
  const counter = dialog.querySelector('.step-mode__counter');
  const prevButton = dialog.querySelector('[data-action="prev"]');
  const nextButton = dialog.querySelector('[data-action="next"]');
  const wakeLock = createWakeLock();
  const timer = createCookTimer(dialog.querySelector('.step-mode__timer'));

  function ingredientScreenHtml(screen) {
    const done = screen.items.filter((item) => marked.has(item.index)).length;
    return `
      <p class="step-mode__eyebrow">Ingredientes${screen.pages > 1 ? ` · ${screen.page} de ${screen.pages}` : ''}</p>
      <h2 class="step-mode__title">Separe os ingredientes</h2>
      <p class="step-mode__hint">Marque o que já separou, se quiser.</p>
      <ul class="step-mode__ingredients">
        ${screen.items
          .map(
            (item) => `
              <li>
                <label class="step-mode__ingredient">
                  <input type="checkbox" data-ingredient="${item.index}" ${marked.has(item.index) ? 'checked' : ''} />
                  <span class="step-mode__check" aria-hidden="true">${icon('check', { size: 20 })}</span>
                  <span class="step-mode__ingredient-text">${escapeHtml(item.text)}</span>
                </label>
              </li>
            `,
          )
          .join('')}
      </ul>
      <p class="step-mode__tally">${done} de ${screen.items.length} separados nesta tela</p>
    `;
  }

  function stepScreenHtml(screen) {
    return `
      <p class="step-mode__eyebrow">Passo ${screen.number} de ${screen.total}</p>
      <p class="step-mode__step">${escapeHtml(screen.text)}</p>
    `;
  }

  function doneScreenHtml() {
    const tips = recipe.chefTips || [];
    return `
      <div class="step-mode__done">
        <span class="step-mode__done-icon">${icon('partyPopper', { size: 40 })}</span>
        <h2 class="step-mode__title">Receita finalizada!</h2>
        <p class="step-mode__hint">Bom apetite. ${escapeHtml(recipe.title)} está pronta.</p>
        ${
          tips.length
            ? `<div class="step-mode__tips">
                 <p class="step-mode__eyebrow">Dicas do chef</p>
                 ${tips.map((tip) => `<p class="step-mode__tip">${icon('lightbulb', { size: 20 })}<span>${escapeHtml(tip.tip)}</span></p>`).join('')}
               </div>`
            : ''
        }
        <div class="step-mode__done-actions">
          <button type="button" class="btn btn--primary step-mode__btn" data-action="close">${icon('check', { size: 20 })}Sair do modo</button>
          <button type="button" class="btn btn--ghost" data-action="restart">Rever do início</button>
        </div>
      </div>
    `;
  }

  function render() {
    const screen = screens[current];
    body.innerHTML =
      screen.type === 'ingredients'
        ? ingredientScreenHtml(screen)
        : screen.type === 'step'
          ? stepScreenHtml(screen)
          : doneScreenHtml();
    body.scrollTop = 0;

    // Progresso pelo CSSOM (atributo style no HTML é bloqueado pela CSP).
    bar.style.width = `${((current + 1) / screens.length) * 100}%`;
    counter.textContent = `${current + 1} / ${screens.length}`;

    const isLast = current === screens.length - 1;
    const isLastStep = screens[current + 1]?.type === 'done';
    prevButton.disabled = current === 0;
    nextButton.hidden = isLast;
    nextButton.innerHTML = isLastStep
      ? `Finalizar${icon('check', { size: 22 })}`
      : `Avançar${icon('chevronRight', { size: 22 })}`;
    dialog.classList.toggle('step-mode--done', isLast);
  }

  function go(delta) {
    const next = current + delta;
    if (next < 0 || next >= screens.length) return;
    current = next;
    render();
    // Leva o foco para o conteúdo novo (leitor de tela e teclado acompanham).
    body.focus({ preventScroll: true });
  }

  function close() {
    if (dialog.open) dialog.close();
  }

  /** Sair com timer ativo cancela o timer: pergunta antes. */
  let confirmingClose = false;
  async function requestClose() {
    if (confirmingClose) return;
    if (timer.isActive()) {
      confirmingClose = true;
      const ok = await confirmDialog({
        title: 'Sair do modo Passo a Passo?',
        message: 'O timer que está ativo será cancelado.',
        confirmLabel: 'Sair e cancelar timer',
        cancelLabel: 'Continuar cozinhando',
        iconName: 'timer',
      });
      confirmingClose = false;
      if (!ok) return;
    }
    close();
  }

  dialog.addEventListener('click', (event) => {
    const action = event.target.closest('[data-action]')?.dataset.action;
    if (action === 'close') requestClose();
    else if (action === 'prev') go(-1);
    else if (action === 'next') go(1);
    else if (action === 'restart') {
      current = 0;
      render();
    }
  });

  dialog.addEventListener('change', (event) => {
    const input = event.target.closest('[data-ingredient]');
    if (!input) return;
    const index = Number(input.dataset.ingredient);
    if (input.checked) marked.add(index);
    else marked.delete(index);
    const screen = screens[current];
    const done = screen.items.filter((item) => marked.has(item.index)).length;
    dialog.querySelector('.step-mode__tally').textContent = `${done} de ${screen.items.length} separados nesta tela`;
  });

  dialog.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowRight') go(1);
    else if (event.key === 'ArrowLeft') go(-1);
  });

  // Deslizar o dedo para os lados troca de tela (celular).
  let touchStart = null;
  body.addEventListener('touchstart', (event) => {
    const touch = event.changedTouches[0];
    touchStart = { x: touch.clientX, y: touch.clientY };
  }, { passive: true });
  body.addEventListener('touchend', (event) => {
    if (!touchStart) return;
    const touch = event.changedTouches[0];
    const dx = touch.clientX - touchStart.x;
    const dy = touch.clientY - touchStart.y;
    touchStart = null;
    if (Math.abs(dx) >= SWIPE_MIN_DISTANCE && Math.abs(dx) > Math.abs(dy) * 1.5) {
      go(dx < 0 ? 1 : -1);
    }
  }, { passive: true });

  // Botão "voltar" do celular/navegador fecha o modo em vez de sair da receita:
  // abrir o modo cria uma entrada no histórico, e voltar dela fecha o modo.
  let closedByHistory = false;
  const onPopState = () => {
    if (timer.isActive()) {
      // Com timer ativo, o "voltar" não fecha direto: recoloca a entrada e pergunta.
      history.pushState({ stepMode: true }, '', location.href);
      requestClose();
      return;
    }
    closedByHistory = true;
    close();
  };
  history.pushState({ stepMode: true }, '', location.href);
  window.addEventListener('popstate', onPopState);

  // Esc com timer ativo também pergunta antes de sair. O keydown é o caminho principal:
  // o Chrome só deixa cancelar o evento "cancel" se houve interação antes do Esc.
  dialog.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !timer.isActive()) return;
    event.preventDefault();
    requestClose();
  });
  dialog.addEventListener('cancel', (event) => {
    if (!timer.isActive() || !event.cancelable) return;
    event.preventDefault();
    requestClose();
  });

  // Esc fecha (evento "close" nativo do <dialog>); limpa tudo ao sair.
  dialog.addEventListener('close', () => {
    timer.destroy();
    window.removeEventListener('popstate', onPopState);
    // Fechou pelo X/Esc/"Sair": tira a entrada extra do histórico.
    if (!closedByHistory && history.state?.stepMode) history.back();
    wakeLock.stop();
    document.documentElement.classList.remove('is-step-mode-open');
    document.body.classList.remove('is-step-mode-open');
    dialog.remove();
    onClose?.(new Set(marked));
  });

  body.tabIndex = -1;
  render();
  document.documentElement.classList.add('is-step-mode-open');
  document.body.classList.add('is-step-mode-open');
  dialog.showModal();
  nextButton.focus();
  wakeLock.start();
}
