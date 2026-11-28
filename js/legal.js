import { api } from './api.js';
import { escapeHtml } from './ui.js';
import { icon } from './icons.js';

/**
 * Termos de Uso e Política de Privacidade: texto vem da API (GET /legal), que também
 * define a versão exigida no cadastro. Tudo é renderizado com escapeHtml: o texto é
 * nosso, mas não há motivo para confiar em HTML vindo da rede.
 */

const DOCS = [
  { id: 'terms', label: 'Termos de Uso', short: 'Termos' },
  { id: 'privacy', label: 'Política de Privacidade', short: 'Privacidade' },
];

let legalPromise = null;

/** Busca uma vez por visita; erro não fica em cache (dá para tentar de novo). */
export function loadLegal({ refresh = false } = {}) {
  if (refresh || !legalPromise) {
    legalPromise = api.getLegal().catch((error) => {
      legalPromise = null;
      throw error;
    });
  }
  return legalPromise;
}

/** '2026-11-24' → '24/11/2026'. */
export function formatLegalVersion(version) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(version || '');
  return match ? `${match[3]}/${match[2]}/${match[1]}` : escapeHtml(version || '');
}

export function legalDocumentHtml(doc) {
  const sections = doc.sections
    .map(
      (section) => `
        <section class="legal-section">
          <h3>${escapeHtml(section.heading)}</h3>
          ${(section.paragraphs || []).map((text) => `<p>${escapeHtml(text)}</p>`).join('')}
          ${section.items?.length ? `<ul>${section.items.map((text) => `<li>${escapeHtml(text)}</li>`).join('')}</ul>` : ''}
        </section>
      `,
    )
    .join('');

  return `
    <article class="legal-doc">
      <p class="legal-doc__meta">${escapeHtml(doc.title)} · versão de ${formatLegalVersion(doc.version)}</p>
      <div class="legal-summary">
        <strong>${icon('info', { size: 18 })}Em resumo</strong>
        <ul>${doc.summary.map((text) => `<li>${escapeHtml(text)}</li>`).join('')}</ul>
      </div>
      ${sections}
    </article>
  `;
}

/** Quanto falta para o fim do documento ainda conta como "lido" (px). */
const END_TOLERANCE_PX = 24;

/**
 * Abre os dois documentos num diálogo.
 *
 * - `requireRead: true` (cadastro e novo aceite): o botão de aceite só libera depois
 *   que a pessoa rola até o fim dos DOIS documentos.
 * - `requireRead: false`: só leitura.
 *
 * Resolve `{ accepted, read, version }`: `accepted` só é true no modo de aceite.
 *
 * `alreadyRead` mantém o progresso se a pessoa fechar e abrir de novo.
 */
export function openLegalReader({
  initial = 'terms',
  requireRead = true,
  title = 'Termos de Uso e Privacidade',
  intro = '',
  acceptLabel = 'Li e aceito',
  alreadyRead = new Set(),
} = {}) {
  return new Promise((resolve) => {
    const read = new Set(alreadyRead);
    const scrollPositions = {};
    let current = DOCS.some((doc) => doc.id === initial) ? initial : 'terms';
    let legal = null;
    let accepted = false;

    const dialog = document.createElement('dialog');
    dialog.className = 'dialog legal-dialog';
    dialog.setAttribute('aria-labelledby', 'legal-dialog-title');
    dialog.innerHTML = `
      <div class="legal-dialog__head">
        <div class="legal-dialog__title-row">
          <h2 id="legal-dialog-title" class="dialog__title">${escapeHtml(title)}</h2>
          <button type="button" class="icon-btn" data-close aria-label="Fechar">${icon('x')}</button>
        </div>
        ${intro ? `<p class="legal-dialog__intro">${escapeHtml(intro)}</p>` : ''}
        <div class="legal-tabs" role="tablist" aria-label="Documentos">
          ${DOCS.map(
            (doc) => `
              <button type="button" role="tab" class="legal-tabs__tab" id="legal-tab-${doc.id}" data-doc="${doc.id}" aria-controls="legal-panel">
                <span class="legal-tabs__state" aria-hidden="true"></span>
                <span class="legal-tabs__label">${doc.label}</span>
                <span class="legal-tabs__short">${doc.short}</span>
              </button>
            `,
          ).join('')}
        </div>
      </div>
      <div class="legal-dialog__body" id="legal-panel" role="tabpanel" tabindex="0">
        <div class="legal-dialog__loading"><div class="skeleton legal-skeleton"></div><div class="skeleton legal-skeleton"></div><div class="skeleton legal-skeleton"></div></div>
      </div>
      <div class="legal-dialog__foot">
        ${requireRead ? '<progress class="legal-progress" max="100" value="0" aria-label="Quanto você já leu deste documento"></progress>' : ''}
        <p class="legal-dialog__hint" aria-live="polite"></p>
        <div class="dialog__actions">
          <button type="button" class="btn btn--ghost" data-close>${requireRead ? 'Agora não' : 'Fechar'}</button>
          ${requireRead ? '<button type="button" class="btn btn--primary" data-primary disabled></button>' : ''}
        </div>
      </div>
    `;
    document.body.appendChild(dialog);

    const body = dialog.querySelector('.legal-dialog__body');
    const hint = dialog.querySelector('.legal-dialog__hint');
    const progress = dialog.querySelector('.legal-progress');
    const primary = dialog.querySelector('[data-primary]');
    const otherDoc = () => DOCS.find((doc) => doc.id !== current);

    function updateFooter() {
      DOCS.forEach((doc) => {
        const tab = dialog.querySelector(`#legal-tab-${doc.id}`);
        const selected = doc.id === current;
        tab.setAttribute('aria-selected', String(selected));
        tab.tabIndex = selected ? 0 : -1;
        tab.classList.toggle('is-read', requireRead && read.has(doc.id));
        tab.querySelector('.legal-tabs__state').innerHTML =
          requireRead && read.has(doc.id) ? icon('check', { size: 14 }) : '';
      });
      if (!requireRead) {
        hint.textContent = legal ? `Versão de ${formatLegalVersion(legal.version)}.` : '';
        return;
      }
      if (!legal) {
        primary.disabled = true;
        primary.textContent = acceptLabel;
        return;
      }
      const next = otherDoc();
      if (!read.has(current)) {
        primary.disabled = true;
        primary.textContent = 'Role até o fim para continuar';
        hint.textContent = `Leia até o fim: o aceite libera depois dos dois documentos (${read.size} de 2 lidos).`;
      } else if (!read.has(next.id)) {
        primary.disabled = false;
        primary.textContent = `Continuar: ${next.label}`;
        hint.textContent = `Falta ler a ${next.label}.`;
      } else {
        primary.disabled = false;
        primary.textContent = acceptLabel;
        hint.textContent = 'Você leu os dois documentos.';
      }
    }

    function checkScroll() {
      if (!legal) return;
      const max = body.scrollHeight - body.clientHeight;
      const ratio = max <= END_TOLERANCE_PX ? 1 : Math.min(1, body.scrollTop / max);
      if (progress) progress.value = Math.round((read.has(current) ? 1 : ratio) * 100);
      if (requireRead && !read.has(current) && (max <= END_TOLERANCE_PX || max - body.scrollTop <= END_TOLERANCE_PX)) {
        read.add(current);
        updateFooter();
      }
    }

    function show(docId, { focusPanel = false } = {}) {
      scrollPositions[current] = body.scrollTop;
      current = docId;
      if (!legal) {
        updateFooter();
        return;
      }
      body.innerHTML = legalDocumentHtml(legal[docId]);
      body.scrollTop = scrollPositions[docId] || 0;
      updateFooter();
      checkScroll();
      if (focusPanel) body.focus();
    }

    function load() {
      body.innerHTML = '<div class="legal-dialog__loading"><div class="skeleton legal-skeleton"></div><div class="skeleton legal-skeleton"></div><div class="skeleton legal-skeleton"></div></div>';
      loadLegal()
        .then((data) => {
          legal = data;
          show(current);
        })
        .catch(() => {
          // Sem o texto não há aceite (fail secure): mostra o erro e deixa tentar de novo.
          body.innerHTML = `
            <div class="legal-dialog__error">
              <p>Não foi possível carregar os documentos agora.</p>
              <button type="button" class="btn btn--soft" data-retry>Tentar de novo</button>
            </div>
          `;
          body.querySelector('[data-retry]').addEventListener('click', load);
          updateFooter();
        });
    }

    body.addEventListener('scroll', checkScroll, { passive: true });
    // Fonte, tema ou rotação de tela mudam a altura: reavalia se já chegou ao fim.
    const resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(checkScroll) : null;
    resizeObserver?.observe(body);

    dialog.querySelectorAll('.legal-tabs__tab').forEach((tab) => {
      tab.addEventListener('click', () => show(tab.dataset.doc));
      tab.addEventListener('keydown', (event) => {
        if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
        event.preventDefault();
        const target = otherDoc().id;
        show(target);
        dialog.querySelector(`#legal-tab-${target}`).focus();
      });
    });

    primary?.addEventListener('click', () => {
      if (!legal || !read.has(current)) return;
      const next = otherDoc();
      if (!read.has(next.id)) {
        show(next.id, { focusPanel: true });
        return;
      }
      accepted = true;
      dialog.close();
    });

    dialog.querySelectorAll('[data-close]').forEach((button) =>
      button.addEventListener('click', () => dialog.close()),
    );
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) dialog.close();
    });
    dialog.addEventListener('close', () => {
      resizeObserver?.disconnect();
      dialog.remove();
      // Devolve também o que já foi lido, para não obrigar a reler ao reabrir.
      resolve({ accepted, read, version: legal?.version || null });
    });

    updateFooter();
    dialog.showModal();
    dialog.querySelector(`#legal-tab-${current}`).focus();
    load();
  });
}
