import { icon } from './icons.js';

export function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

// ---------- toasts ----------

const TOAST_ICONS = { success: 'check', error: 'alert', info: 'info' };

export function toast(message, kind = 'info') {
  const region = document.getElementById('toast-region');
  const el = document.createElement('div');
  el.className = `toast toast--${kind}`;
  el.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  el.innerHTML = `${icon(TOAST_ICONS[kind] || 'info')}<span>${escapeHtml(message)}</span>`;
  region.appendChild(el);

  // Duas animações: entra agora, sai depois de 4,5 s (e sai do DOM ao terminar).
  requestAnimationFrame(() => el.classList.add('toast--visible'));
  setTimeout(() => {
    el.classList.remove('toast--visible');
    el.addEventListener('transitionend', () => el.remove(), { once: true });
    setTimeout(() => el.remove(), 600);
  }, 4500);
}

export function messageFromError(error) {
  return error && error.message ? error.message : 'Algo deu errado.';
}

// ---------- datas ----------

export function dateInputToBrDate(isoDate) {
  if (!isoDate) return '';
  const [year, month, day] = isoDate.split('-');
  return `${day}/${month}/${year}`;
}

export function brDateToDateInput(brDate) {
  if (!brDate) return '';
  const [day, month, year] = brDate.split('/');
  return `${year}-${month}-${day}`;
}

// ---------- diálogo de confirmação (substitui window.confirm) ----------

/**
 * Abre um <dialog> modal e resolve `true` se a pessoa confirmar.
 * O <dialog> nativo já cuida do foco, do Esc e do bloqueio do fundo.
 */
export function confirmDialog({
  title,
  message,
  confirmLabel = 'Confirmar',
  cancelLabel = 'Cancelar',
  danger = false,
  iconName,
}) {
  return new Promise((resolve) => {
    const dialog = document.createElement('dialog');
    dialog.className = 'dialog';
    dialog.innerHTML = `
      <form method="dialog" class="dialog__body">
        <div class="dialog__icon ${danger ? 'dialog__icon--danger' : ''}">${icon(iconName || (danger ? 'trash' : 'info'), { size: 22 })}</div>
        <h2 class="dialog__title">${escapeHtml(title)}</h2>
        ${message ? `<p class="dialog__text">${escapeHtml(message)}</p>` : ''}
        <div class="dialog__actions">
          <button value="cancel" class="btn btn--ghost">${escapeHtml(cancelLabel)}</button>
          <button value="confirm" class="btn ${danger ? 'btn--danger' : 'btn--primary'}">${escapeHtml(confirmLabel)}</button>
        </div>
      </form>
    `;
    document.body.appendChild(dialog);
    dialog.addEventListener('close', () => {
      resolve(dialog.returnValue === 'confirm');
      dialog.remove();
    });
    // Clique fora do cartão fecha (equivale a cancelar).
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) dialog.close('cancel');
    });
    dialog.showModal();
    dialog.querySelector('button[value="cancel"]').focus();
  });
}

/**
 * Diálogo com um campo de texto (criar/renomear pasta). Resolve o texto aparado, ou
 * `null` se cancelar. `validate(texto)` devolve a mensagem de erro, ou '' se estiver ok.
 */
export function promptDialog({
  title,
  label,
  value = '',
  placeholder = '',
  confirmLabel = 'Salvar',
  maxLength = 40,
  iconName = 'edit',
  validate = () => '',
}) {
  return new Promise((resolve) => {
    const dialog = document.createElement('dialog');
    dialog.className = 'dialog';
    dialog.innerHTML = `
      <form method="dialog" class="dialog__body" novalidate>
        <div class="dialog__icon">${icon(iconName, { size: 22 })}</div>
        <h2 class="dialog__title">${escapeHtml(title)}</h2>
        <div class="field">
          <label for="prompt-input">${escapeHtml(label)}</label>
          <input id="prompt-input" type="text" maxlength="${Number(maxLength)}" autocomplete="off" placeholder="${escapeHtml(placeholder)}" value="${escapeHtml(value)}" aria-describedby="prompt-input-error" />
          <span class="field__error" id="prompt-input-error" aria-live="polite"></span>
        </div>
        <div class="dialog__actions">
          <button value="cancel" type="button" class="btn btn--ghost" data-cancel>Cancelar</button>
          <button value="confirm" type="submit" class="btn btn--primary">${escapeHtml(confirmLabel)}</button>
        </div>
      </form>
    `;
    document.body.appendChild(dialog);
    const input = dialog.querySelector('#prompt-input');
    const error = dialog.querySelector('#prompt-input-error');
    let result = null;

    dialog.querySelector('form').addEventListener('submit', (event) => {
      event.preventDefault();
      const text = input.value.trim().replace(/\s+/g, ' ');
      const message = !text ? 'Escreva um nome.' : validate(text);
      if (message) {
        error.textContent = message;
        input.setAttribute('aria-invalid', 'true');
        input.focus();
        return;
      }
      result = text;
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
    input.focus();
    input.select();
  });
}

// ---------- tema claro/escuro ----------

const THEME_KEY = 'recipes_app_theme';

function readTheme() {
  try {
    return localStorage.getItem(THEME_KEY);
  } catch {
    return null;
  }
}

export function currentTheme() {
  const saved = readTheme();
  if (saved === 'light' || saved === 'dark') return saved;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    // sem armazenamento (aba privada): vale só nesta visita
  }
}

export function initTheme() {
  const saved = readTheme();
  if (saved === 'light' || saved === 'dark') {
    document.documentElement.dataset.theme = saved;
  }
}

// ---------- pequenos utilitários de UI ----------

/** Botão em estado de carregamento enquanto a promise roda (evita clique duplo). */
export async function withBusy(button, work) {
  if (!button) return work();
  button.disabled = true;
  button.classList.add('is-busy');
  try {
    return await work();
  } finally {
    button.disabled = false;
    button.classList.remove('is-busy');
  }
}

/** Liga os botões de mostrar/ocultar senha (`[data-toggle-password]`). */
export function bindPasswordToggles(root) {
  root.querySelectorAll('[data-toggle-password]').forEach((button) => {
    const input = root.querySelector(`#${button.dataset.togglePassword}`);
    button.addEventListener('click', () => {
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      button.innerHTML = icon(show ? 'eyeOff' : 'eye', { size: 18 });
      button.setAttribute('aria-label', show ? 'Ocultar senha' : 'Mostrar senha');
    });
  });
}
