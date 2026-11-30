import { api } from './api.js';
import { escapeHtml, messageFromError, toast, withBusy, confirmDialog } from './ui.js';
import { icon } from './icons.js';

/**
 * Comunidade: vídeo do YouTube na receita, @username, parceiros (collab), denúncias e
 * avisos (sininho). Toda regra é conferida de novo na API; aqui é só a interface.
 */

// ---------- vídeo do YouTube ----------

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
]);

/**
 * Mesmas regras da API (youtube.helper.ts), só para a prévia no formulário. Devolve
 * { id, kind } ou null. kind = 'SHORT' quando o link é de Shorts.
 */
export function parseYoutubeUrl(text) {
  const raw = String(text || '').trim();
  if (!raw || raw.length > 300) return null;
  let url;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port) return null;
  const host = url.hostname.toLowerCase();
  let id = null;
  let kind = null;
  if (host === 'youtu.be' || host === 'www.youtu.be') {
    id = url.pathname.split('/')[1] || null;
  } else if (YOUTUBE_HOSTS.has(host)) {
    if (url.pathname === '/watch') {
      id = url.searchParams.get('v');
    } else {
      const match = /^\/(shorts|embed|live|v)\/([^/?#]+)/.exec(url.pathname);
      if (match) {
        id = match[2];
        if (match[1] === 'shorts') kind = 'SHORT';
      }
    }
  }
  return id && VIDEO_ID.test(id) ? { id, kind } : null;
}

const thumbUrl = (id) => `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
const watchUrl = (id) => `https://www.youtube.com/watch?v=${id}`;

/**
 * Seção do vídeo na página da receita. O player do YouTube só carrega quando a pessoa
 * toca em assistir (até lá, nada é pedido ao YouTube além da miniatura). Vídeo vertical
 * (Shorts) fica estreito e centralizado; o normal ocupa a largura.
 */
export function videoSectionHtml(recipe) {
  const video = recipe?.video;
  if (!video || !VIDEO_ID.test(video.id || '')) return '';
  const short = video.kind === 'SHORT';
  return `
    <section class="recipe-video ${short ? 'recipe-video--short' : ''}" id="recipe-video" data-video-id="${escapeHtml(video.id)}" aria-label="Vídeo da receita">
      <div class="recipe-video__frame">
        <button type="button" class="recipe-video__facade" data-video-play aria-label="Assistir ao vídeo de ${escapeHtml(recipe.title)}">
          <img src="${thumbUrl(video.id)}" alt="" loading="lazy" referrerpolicy="no-referrer" />
          <span class="recipe-video__play">${icon('play', { size: 28 })}</span>
          <span class="recipe-video__label">${short ? 'Assistir ao Shorts' : 'Assistir ao vídeo'}</span>
        </button>
      </div>
      <p class="recipe-video__note">
        ${icon('info', { size: 14 })}O vídeo é do YouTube e só carrega quando você toca.
        <a href="${watchUrl(video.id)}" target="_blank" rel="noopener noreferrer">Abrir no YouTube</a>
      </p>
    </section>
  `;
}

/**
 * Liga o "assistir". Se a miniatura não carregar (vídeo apagado, YouTube bloqueado na
 * rede, sem internet), a seção some e a página fica como era sem vídeo.
 */
export function bindVideoSection(root = document) {
  const section = root.querySelector('#recipe-video');
  if (!section) return;
  const img = section.querySelector('img');
  const hide = () => section.remove();
  // Vídeo inexistente: o YouTube devolve uma miniatura cinza de 120×90.
  const check = () => {
    if (img.naturalWidth > 0 && img.naturalWidth <= 120) hide();
  };
  img.addEventListener('error', hide, { once: true });
  img.addEventListener('load', check, { once: true });
  if (img.complete) check();

  section.querySelector('[data-video-play]').addEventListener('click', () => {
    const button = section.querySelector('[data-video-play]');
    const id = section.dataset.videoId;
    if (!id || !VIDEO_ID.test(id)) return hide();
    const iframe = document.createElement('iframe');
    iframe.src = `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0&playsinline=1`;
    iframe.title = button.getAttribute('aria-label') || 'Vídeo da receita';
    iframe.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
    iframe.allowFullscreen = true;
    // A página não manda Referer (meta no-referrer), mas o player do YouTube exige saber
    // de qual site vem (senão mostra "erro 153"). Só para o player: manda só a origem.
    iframe.referrerPolicy = 'strict-origin-when-cross-origin';
    iframe.className = 'recipe-video__player';
    button.replaceWith(iframe);
    iframe.focus();
  });
}

/** Campo "Vídeo do YouTube" no formulário da receita, com prévia. */
export function videoFieldHtml(recipe) {
  const current = recipe?.video?.id ? watchUrl(recipe.video.id) : '';
  const shortNow = recipe?.video?.kind === 'SHORT';
  return `
    <div class="field">
      <label for="videoUrl">Link do vídeo no YouTube</label>
      <div class="video-field">
        <input id="videoUrl" type="url" inputmode="url" maxlength="300" autocomplete="off" spellcheck="false"
          placeholder="youtube.com/watch?v=… ou youtube.com/shorts/…"
          value="${escapeHtml(shortNow && recipe.video ? `https://www.youtube.com/shorts/${recipe.video.id}` : current)}"
          aria-describedby="videoUrl-hint videoUrl-error" />
        <button type="button" class="btn btn--ghost btn--sm" id="videoUrl-clear" ${current ? '' : 'hidden'}>Tirar vídeo</button>
      </div>
      <span class="hint" id="videoUrl-hint">Opcional. Vídeo normal ou Shorts. Precisa ser público (ou não listado).</span>
      <span class="field__error" id="videoUrl-error" aria-live="polite"></span>
      <div class="video-preview" id="video-preview" hidden></div>
    </div>
  `;
}

/** Liga a prévia do vídeo; `value()` devolve o que mandar na API ('' tira o vídeo). */
export function bindVideoField() {
  const input = document.getElementById('videoUrl');
  const error = document.getElementById('videoUrl-error');
  const preview = document.getElementById('video-preview');
  const clear = document.getElementById('videoUrl-clear');

  const render = () => {
    const text = input.value.trim();
    clear.hidden = !text;
    if (!text) {
      error.textContent = '';
      input.removeAttribute('aria-invalid');
      preview.hidden = true;
      preview.innerHTML = '';
      return;
    }
    const parsed = parseYoutubeUrl(text);
    if (!parsed) {
      preview.hidden = true;
      preview.innerHTML = '';
      return;
    }
    error.textContent = '';
    input.removeAttribute('aria-invalid');
    preview.hidden = false;
    preview.className = `video-preview ${parsed.kind === 'SHORT' ? 'video-preview--short' : ''}`;
    preview.innerHTML = `
      <img src="${thumbUrl(parsed.id)}" alt="Miniatura do vídeo" referrerpolicy="no-referrer" />
      <span>${icon('check', { size: 14 })}${parsed.kind === 'SHORT' ? 'Shorts do YouTube' : 'Vídeo do YouTube'}</span>
    `;
    const img = preview.querySelector('img');
    const broken = () => {
      preview.innerHTML = `<span class="video-preview__warn">${icon('alert', { size: 14 })}Não achamos a miniatura desse vídeo. Confira se ele é público.</span>`;
    };
    img.addEventListener('error', broken, { once: true });
    img.addEventListener('load', () => {
      if (img.naturalWidth <= 120) broken();
    }, { once: true });
  };

  const validate = () => {
    const text = input.value.trim();
    if (text && !parseYoutubeUrl(text)) {
      error.textContent = 'Esse link não é de um vídeo do YouTube.';
      input.setAttribute('aria-invalid', 'true');
      return false;
    }
    return true;
  };

  let timer;
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(render, 250);
  });
  input.addEventListener('blur', () => {
    render();
    validate();
  });
  clear.addEventListener('click', () => {
    input.value = '';
    render();
    input.focus();
  });
  render();

  return {
    validate,
    value: () => input.value.trim(),
    focus: () => input.focus(),
  };
}

// ---------- @username ----------

const USERNAME_PATTERN = /^[a-z][a-z0-9._]{2,29}$/;

export function normalizeUsername(value) {
  return String(value || '').trim().replace(/^@+/, '').toLowerCase();
}

/** Mesmas regras básicas da API (o resto, como nomes reservados, a API responde). */
export function usernameLocalProblem(username) {
  if (!username) return 'Escolha um nome de usuário.';
  if (username.length < 3) return 'Use pelo menos 3 caracteres.';
  if (username.length > 30) return 'Use no máximo 30 caracteres.';
  if (!USERNAME_PATTERN.test(username) || username.endsWith('.') || username.includes('..')) {
    return 'Só letras sem acento, números, ponto e _, começando com letra.';
  }
  return '';
}

/** "@ana.souza" com o @ em destaque discreto. */
export function handleHtml(username) {
  return username ? `<span class="handle">@${escapeHtml(username)}</span>` : '';
}

/** Base de sugestão a partir do nome (só para preencher o campo; a API confere). */
export function usernameFromName(name) {
  const words = String(name || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  let base = '';
  for (const word of words) {
    const next = base ? `${base}.${word}` : word;
    if (next.length > 20) break;
    base = next;
  }
  return base.replace(/^[^a-z]+/, '');
}

/**
 * Campo de @ com conferência ao vivo ("disponível" / "em uso" + sugestões clicáveis).
 * `current`: o @ atual (no perfil, não precisa conferir). Devolve { check(), value() }.
 */
export function bindUsernameField(input, { status, current = '' }) {
  let lastChecked = { username: null, available: false };
  let timer;
  let sequence = 0;

  const show = (kind, html) => {
    status.className = `username-status ${kind ? `username-status--${kind}` : ''}`;
    status.innerHTML = html;
  };

  const check = async ({ force = false } = {}) => {
    const username = normalizeUsername(input.value);
    if (input.value !== username && document.activeElement !== input) input.value = username;
    if (current && username === current) {
      show('', '');
      lastChecked = { username, available: true };
      return true;
    }
    const local = usernameLocalProblem(username);
    if (local) {
      show('error', `${icon('alert', { size: 14 })}${escapeHtml(local)}`);
      input.setAttribute('aria-invalid', 'true');
      lastChecked = { username, available: false };
      return false;
    }
    if (!force && lastChecked.username === username) return lastChecked.available;
    const mine = ++sequence;
    show('', `<span class="username-status__spinner" aria-hidden="true"></span>Conferindo…`);
    try {
      const result = await api.usernameAvailability(username);
      if (mine !== sequence) return lastChecked.available;
      lastChecked = { username, available: result.available };
      if (result.available) {
        input.removeAttribute('aria-invalid');
        show('ok', `${icon('check', { size: 14 })}@${escapeHtml(username)} está livre.`);
      } else {
        input.setAttribute('aria-invalid', 'true');
        const suggestions = (result.suggestions || [])
          .map((s) => `<button type="button" class="chip chip--sm" data-username-suggestion="${escapeHtml(s)}">@${escapeHtml(s)}</button>`)
          .join('');
        show('error', `${icon('alert', { size: 14 })}<span>${escapeHtml(result.message || 'Esse nome de usuário não está disponível.')}</span>${suggestions ? `<span class="username-status__suggestions">Livres: ${suggestions}</span>` : ''}`);
      }
      return result.available;
    } catch (error) {
      if (mine !== sequence) return lastChecked.available;
      // Sem conferir (rede, limite): deixa tentar; a API decide no envio.
      show('', error.status === 429 ? 'Muitas conferências seguidas. A gente confere quando você salvar.' : '');
      lastChecked = { username: null, available: false };
      return true;
    }
  };

  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => check(), 450);
  });
  input.addEventListener('blur', () => {
    input.value = normalizeUsername(input.value);
    check();
  });
  status.addEventListener('click', (event) => {
    const button = event.target.closest('[data-username-suggestion]');
    if (!button) return;
    input.value = button.dataset.usernameSuggestion;
    check({ force: true });
    input.focus();
  });

  return {
    check,
    value: () => normalizeUsername(input.value),
    markTaken(message) {
      lastChecked = { username: normalizeUsername(input.value), available: false };
      input.setAttribute('aria-invalid', 'true');
      show('error', `${icon('alert', { size: 14 })}${escapeHtml(message)}`);
    },
  };
}

// ---------- denúncia ----------

const reasonsCache = new Map();

/** Motivos de denúncia: os rótulos mudam para produto (as regras são as mesmas). */
async function loadReasons(kind) {
  if (!reasonsCache.has(kind)) {
    const promise = (kind === 'product' ? api.productReportReasons() : api.reportReasons()).catch((error) => {
      reasonsCache.delete(kind);
      throw error;
    });
    reasonsCache.set(kind, promise);
  }
  return (await reasonsCache.get(kind)).items;
}

const REPORT_SUBJECT = {
  recipe: { noun: 'receita', title: 'Denunciar receita', send: (id, reason, details) => api.reportRecipe(id, reason, details) },
  product: { noun: 'análise', title: 'Denunciar análise', send: (id, reason, details) => api.reportProduct(id, reason, details) },
};

/**
 * Formulário de denúncia. Resolve true se a denúncia foi enviada.
 * `kind`: 'recipe' (padrão) ou 'product' (análise de eletrodoméstico/utensílio).
 */
export async function openReportDialog(recipe, { kind = 'recipe' } = {}) {
  const subject = REPORT_SUBJECT[kind] || REPORT_SUBJECT.recipe;
  let reasons;
  try {
    reasons = (await loadReasons(kind)).filter((reason) => reason.target !== 'VIDEO' || recipe.video);
  } catch (error) {
    toast(messageFromError(error), 'error');
    return false;
  }

  return new Promise((resolve) => {
    const dialog = document.createElement('dialog');
    dialog.className = 'dialog report-dialog';
    dialog.innerHTML = `
      <form method="dialog" class="dialog__body" novalidate>
        <div class="dialog__icon dialog__icon--danger">${icon('flag', { size: 22 })}</div>
        <h2 class="dialog__title">${subject.title}</h2>
        <p class="dialog__text">O que tem de errado em “${escapeHtml(recipe.title)}”? O autor não fica sabendo quem denunciou.</p>
        <fieldset class="report-reasons">
          <legend class="sr-only">Motivo</legend>
          ${reasons
            .map(
              (reason) => `
                <label class="report-reason">
                  <input type="radio" name="report-reason" value="${escapeHtml(reason.key)}" />
                  <span>${escapeHtml(reason.label)}</span>
                </label>`,
            )
            .join('')}
        </fieldset>
        <span class="field__error" id="report-reason-error" aria-live="polite"></span>
        <p class="report-dialog__urgent" id="report-intimate-note" hidden>
          ${icon('alert', { size: 14 })}<span>A ${subject.noun} sai do ar na hora, com a foto e o vídeo apagados. Use só para nudez, conteúdo íntimo ou pornográfico: denúncia falsa faz você perder esse recurso.
          Se envolver criança ou adolescente, denuncie também à <a href="https://new.safernet.org.br/denuncie" target="_blank" rel="noopener noreferrer">SaferNet</a> ou à polícia.</span>
        </p>
        <div class="field">
          <label for="report-details">Detalhes <span class="label-note">(opcional)</span></label>
          <textarea id="report-details" rows="3" maxlength="300" placeholder="Conte o que viu. Não coloque dados pessoais."></textarea>
        </div>
        <p class="report-dialog__note">${icon('shield', { size: 14 })}Na maioria dos motivos, uma denúncia sozinha não tira nada do ar: o Sim, Chef! junta as denúncias de várias pessoas e o histórico de cada uma antes de agir. Nudez e conteúdo íntimo saem na hora.</p>
        <div class="dialog__actions">
          <button type="button" class="btn btn--ghost" data-cancel>Cancelar</button>
          <button type="submit" class="btn btn--danger">Enviar denúncia</button>
        </div>
      </form>
    `;
    document.body.appendChild(dialog);
    let sent = false;
    const form = dialog.querySelector('form');
    const error = dialog.querySelector('#report-reason-error');

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const reason = form.querySelector('input[name="report-reason"]:checked')?.value;
      if (!reason) {
        error.textContent = 'Escolha um motivo.';
        form.querySelector('input[name="report-reason"]')?.focus();
        return;
      }
      const details = dialog.querySelector('#report-details').value.trim();
      await withBusy(event.submitter || form.querySelector('button[type="submit"]'), async () => {
        try {
          await subject.send(recipe.id, reason, details || undefined);
          sent = true;
          dialog.close();
          toast('Obrigado. Sua denúncia foi registrada.', 'success');
        } catch (err) {
          toast(messageFromError(err), 'error');
        }
      });
    });
    form.addEventListener('change', () => {
      error.textContent = '';
      const intimate = form.querySelector('input[name="report-reason"]:checked')?.value === 'INTIMATE';
      dialog.querySelector('#report-intimate-note').hidden = !intimate;
    });
    dialog.querySelector('[data-cancel]').addEventListener('click', () => dialog.close());
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) dialog.close();
    });
    dialog.addEventListener('close', () => {
      resolve(sent);
      dialog.remove();
    });
    dialog.showModal();
    dialog.querySelector('input[name="report-reason"]')?.focus();
  });
}

// ---------- parceiros (collab) ----------

const RELATION_TEXT = {
  MUTUAL: 'Vocês se seguem',
  FOLLOWING: 'Você segue',
  FOLLOWER: 'Segue você',
};

const STATUS_TEXT = {
  PENDING: 'Convite enviado',
  ACCEPTED: 'Parceiro',
  DECLINED: 'Recusou',
};

function initialsOf(name) {
  return String(name || '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0].toUpperCase())
    .join('');
}

/**
 * Painel do autor para convidar parceiros e ver/cancelar convites. A busca é pelo @ ou
 * pelo nome, e prioriza quem vocês se seguem. `onChange()` é chamado quando algo muda.
 */
export function openCollabManager(recipe, { onChange } = {}) {
  const dialog = document.createElement('dialog');
  dialog.className = 'dialog sheet-dialog collab-dialog';
  dialog.innerHTML = `
    <div class="sheet-dialog__head">
      <div class="sheet-dialog__title-row">
        <h2 class="dialog__title">${icon('users', { size: 20 })}Parceiros da receita</h2>
        <button type="button" class="icon-btn" data-close aria-label="Fechar">${icon('x', { size: 20 })}</button>
      </div>
      <p class="sheet-dialog__recipe">${escapeHtml(recipe.title)}</p>
      <p class="sheet-dialog__note">${icon('info', { size: 14 })}<span>A pessoa recebe um convite e só aparece na receita depois de aceitar.</span></p>
      <label class="picker__search">
        ${icon('atSign', { size: 18 })}
        <span class="sr-only">Buscar pelo @ ou nome</span>
        <input type="search" id="collab-q" maxlength="50" autocomplete="off" spellcheck="false" placeholder="Buscar pelo @ ou nome" />
      </label>
    </div>
    <div class="sheet-dialog__body">
      <section aria-labelledby="collab-current-title">
        <h3 class="collab-dialog__title" id="collab-current-title">Nesta receita <span id="collab-limit"></span></h3>
        <ul class="collab-list" id="collab-current"><li class="sheet-dialog__loading"><div class="skeleton sheet-skeleton"></div></li></ul>
      </section>
      <section aria-labelledby="collab-candidates-title">
        <h3 class="collab-dialog__title" id="collab-candidates-title">Sugestões</h3>
        <ul class="collab-list" id="collab-candidates" aria-live="polite"></ul>
      </section>
    </div>
  `;
  document.body.appendChild(dialog);

  const current = dialog.querySelector('#collab-current');
  const candidates = dialog.querySelector('#collab-candidates');
  const limitEl = dialog.querySelector('#collab-limit');
  const candidatesTitle = dialog.querySelector('#collab-candidates-title');
  const input = dialog.querySelector('#collab-q');
  let full = false;
  let searchSeq = 0;
  let changed = false;

  const personHtml = (person, actions) => `
    <li class="collab-person">
      <span class="avatar avatar--sm" aria-hidden="true">${escapeHtml(initialsOf(person.name))}</span>
      <span class="collab-person__text">
        <strong>${escapeHtml(person.name)}</strong>
        <span class="collab-person__meta">${handleHtml(person.username)}${person.relation ? ` · ${RELATION_TEXT[person.relation]}` : ''}${person.pastCollabs ? ` · ${person.pastCollabs === 1 ? 'já fizeram 1 parceria' : `já fizeram ${Number(person.pastCollabs)} parcerias`}` : ''}</span>
      </span>
      <span class="collab-person__actions">${actions}</span>
    </li>`;

  async function loadCurrent() {
    try {
      const { items, limit } = await api.collaborators(recipe.id);
      full = limit.used >= limit.max;
      limitEl.textContent = `(${limit.used} de ${limit.max})`;
      current.innerHTML = items.length
        ? items
            .map((person) =>
              personHtml(
                person,
                `<span class="collab-status collab-status--${person.status.toLowerCase()}">${STATUS_TEXT[person.status]}</span>${
                  person.status === 'DECLINED'
                    ? ''
                    : `<button type="button" class="btn btn--ghost btn--sm" data-remove="${escapeHtml(person.id)}" data-name="${escapeHtml(person.name)}" data-status="${person.status}">${person.status === 'PENDING' ? 'Cancelar' : 'Tirar'}</button>`
                }`,
              ),
            )
            .join('')
        : '<li class="collab-empty">Ninguém ainda. Convide quem cozinhou com você.</li>';
    } catch (error) {
      current.innerHTML = `<li class="collab-empty">${escapeHtml(messageFromError(error))}</li>`;
    }
  }

  async function loadCandidates() {
    const q = input.value.trim();
    const mine = ++searchSeq;
    candidatesTitle.textContent = q ? 'Resultados' : 'Sugestões';
    try {
      const { items } = await api.collabCandidates(recipe.id, q);
      if (mine !== searchSeq) return;
      if (!items.length) {
        candidates.innerHTML = `<li class="collab-empty">${q ? 'Ninguém encontrado. Perfis privados só aparecem para quem se segue.' : 'Quem você segue e quem segue você aparece aqui. Ou busque pelo @.'}</li>`;
        return;
      }
      candidates.innerHTML = items
        .map((person) =>
          personHtml(
            person,
            person.status && person.status !== 'DECLINED'
              ? `<span class="collab-status collab-status--${person.status.toLowerCase()}">${STATUS_TEXT[person.status]}</span>`
              : `<button type="button" class="btn btn--primary btn--sm" data-invite="${escapeHtml(person.username)}" ${full ? 'disabled title="Limite de parceiros atingido"' : ''}>${icon('userPlus', { size: 14 })}Convidar</button>`,
          ),
        )
        .join('');
    } catch (error) {
      if (mine !== searchSeq) return;
      candidates.innerHTML = `<li class="collab-empty">${escapeHtml(error.status === 429 ? 'Muitas buscas seguidas. Espere um pouco.' : messageFromError(error))}</li>`;
    }
  }

  let timer;
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(loadCandidates, 300);
  });

  dialog.addEventListener('click', async (event) => {
    if (event.target === dialog || event.target.closest('[data-close]')) {
      dialog.close();
      return;
    }
    const invite = event.target.closest('[data-invite]');
    if (invite) {
      await withBusy(invite, async () => {
        try {
          const result = await api.inviteCollaborator(recipe.id, invite.dataset.invite);
          toast(`Convite enviado para @${result.invited.username}.`, 'success');
          changed = true;
          await loadCurrent();
          await loadCandidates();
        } catch (error) {
          toast(messageFromError(error), 'error');
        }
      });
      return;
    }
    const remove = event.target.closest('[data-remove]');
    if (remove) {
      const pending = remove.dataset.status === 'PENDING';
      const ok = await confirmDialog({
        title: pending ? 'Cancelar o convite?' : 'Tirar da parceria?',
        message: pending
          ? `${remove.dataset.name} não vai mais ver o convite.`
          : `${remove.dataset.name} deixa de aparecer na receita, e a receita sai do perfil dessa pessoa. Ela recebe um aviso.`,
        confirmLabel: pending ? 'Cancelar convite' : 'Tirar',
        cancelLabel: 'Voltar',
        danger: !pending,
        iconName: 'users',
      });
      if (!ok) return;
      try {
        await api.removeCollaborator(recipe.id, remove.dataset.remove);
        changed = true;
        await loadCurrent();
        await loadCandidates();
      } catch (error) {
        toast(messageFromError(error), 'error');
      }
    }
  });

  dialog.addEventListener('close', () => {
    dialog.remove();
    if (changed) onChange?.();
  });
  dialog.showModal();
  input.focus();
  loadCurrent().then(loadCandidates);
}

/** "Por @autor com @a e @b" na página da receita. */
export function collaboratorsHtml(collaborators = []) {
  if (!collaborators.length) return '';
  const names = collaborators.map((person) => {
    const label = person.isMe ? 'você' : escapeHtml(person.name);
    return person.profileVisible
      ? `<a href="#/social/users/${escapeHtml(person.id)}" title="@${escapeHtml(person.username)}">${label}</a>`
      : `<span title="@${escapeHtml(person.username)}">${label}</span>`;
  });
  const list =
    names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} e ${names[names.length - 1]}`;
  return `<span class="recipe-collab">${icon('users', { size: 14 })}Em parceria com ${list}</span>`;
}

// ---------- avisos (sininho) ----------

let unread = 0;
let pollTimer = null;
const listeners = new Set();

export function onUnreadChange(listener) {
  listeners.add(listener);
  listener(unread);
  return () => listeners.delete(listener);
}

function setUnread(value) {
  unread = Math.max(0, Number(value) || 0);
  listeners.forEach((listener) => listener(unread));
}

/** Atualiza a bolinha. Erros (rede, limite, sessão) não incomodam: tenta depois. */
export async function refreshUnread() {
  try {
    const { unread: count } = await api.unreadNotifications();
    setUnread(count);
  } catch {
    // sem efeito
  }
}

/** Confere a cada 60 s, só com a aba visível. `stop()` ao sair da conta. */
export function startUnreadPolling(isLoggedIn) {
  if (pollTimer) return;
  const tick = () => {
    if (isLoggedIn() && document.visibilityState === 'visible') refreshUnread();
  };
  pollTimer = setInterval(tick, 60_000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && isLoggedIn()) refreshUnread();
  });
}

export function resetUnread() {
  setUnread(0);
}

export function bellHtml(active) {
  return `
    <a class="icon-btn bell ${active ? 'is-active' : ''}" id="bell-btn" href="#/notificacoes" aria-label="Avisos">
      ${icon('bell')}
      <span class="bell__badge" id="bell-badge" hidden></span>
    </a>`;
}

/** Liga a bolinha do sino (texto acessível incluso). */
export function bindBell() {
  const link = document.getElementById('bell-btn');
  const badge = document.getElementById('bell-badge');
  if (!link || !badge) return;
  return onUnreadChange((count) => {
    badge.hidden = count === 0;
    badge.textContent = count > 9 ? '9+' : String(count);
    link.setAttribute('aria-label', count ? `Avisos: ${count} ${count === 1 ? 'novo' : 'novos'}` : 'Avisos');
  });
}

const REMOVED_TEXT = 'foi removida porque várias pessoas denunciaram';
/** Remoção pela 2ª denúncia de conteúdo íntimo: não foram "várias pessoas". */
const INTIMATE_REMOVED_TEXT = 'foi removida de vez porque foi denunciada de novo como nudez, conteúdo íntimo ou pornográfico';

function notificationText(item) {
  const who = item.actor
    ? `<strong>${escapeHtml(item.actor.name)}</strong> ${handleHtml(item.actor.username)}`
    : 'Alguém';
  const title = item.recipe?.title ? `“${escapeHtml(item.recipe.title)}”` : 'uma receita';
  const productTitle = item.product?.title ? `“${escapeHtml(item.product.title)}”` : 'de produto';
  const reason = item.reasonLabel ? ` Motivo mais apontado: ${escapeHtml(item.reasonLabel.toLowerCase())}.` : '';
  switch (item.type) {
    case 'NEW_FOLLOWERS': {
      const count = Number(item.followers?.count) || 0;
      const latest = item.followers?.latest;
      const name = latest
        ? `<strong>${escapeHtml(latest.name)}</strong> ${handleHtml(latest.username)}`
        : 'Alguém';
      if (count <= 1) return `${name} começou a seguir você.`;
      const others = count - 1;
      return `${name} e mais ${others.toLocaleString('pt-BR')} ${others === 1 ? 'pessoa começaram' : 'pessoas começaram'} a seguir você.`;
    }
    case 'COLLAB_INVITE':
      return `${who} convidou você para ser parceiro na receita ${title}.`;
    case 'COLLAB_ACCEPTED':
      return `${who} aceitou ser parceiro na receita ${title}.`;
    case 'COLLAB_DECLINED':
      return `${who} recusou o convite para a receita ${title}.`;
    case 'COLLAB_LEFT':
      return `${who} saiu da parceria na receita ${title}.`;
    case 'COLLAB_REMOVED':
      return `${who} tirou você da parceria na receita ${title}.`;
    case 'RECIPE_LIMITED':
      return `Sua receita ${title} recebeu denúncias e saiu da busca e do feed por enquanto.${reason} Ela continua no seu perfil e no link. Revise e edite: se estiver tudo certo, ela volta.`;
    case 'RECIPE_UNLIMITED':
      return `Sua receita ${title} voltou para a busca e o feed depois da sua edição. Obrigado!`;
    case 'RECIPE_REMOVED':
      if (item.reason === 'INTIMATE') {
        return item.asCollaborator
          ? `A receita ${title}, em que você era parceiro, ${INTIMATE_REMOVED_TEXT}.`
          : `Sua receita ${title} ${INTIMATE_REMOVED_TEXT}.`;
      }
      return item.asCollaborator
        ? `A receita ${title}, em que você era parceiro, ${REMOVED_TEXT}.${reason}`
        : `Sua receita ${title} ${REMOVED_TEXT}.${reason} Se acha que foi engano, publique de novo seguindo as regras dos Termos de Uso.`;
    case 'RECIPE_TAKEN_DOWN':
      return `Sua receita ${title} foi tirada do ar porque foi denunciada como nudez, conteúdo íntimo ou pornográfico. A foto e o vídeo foram apagados. Se foi engano, abra a receita e conteste: ela volta ao ar. Uma nova denúncia desse tipo remove a receita de vez.`;
    case 'PRODUCT_LIMITED':
      return `Sua análise ${productTitle} recebeu denúncias e saiu da busca por enquanto.${reason} Ela continua no link. Revise e edite: se estiver tudo certo, ela volta.`;
    case 'PRODUCT_UNLIMITED':
      return `Sua análise ${productTitle} voltou para a busca depois da sua edição. Obrigado!`;
    case 'PRODUCT_REMOVED':
      if (item.reason === 'INTIMATE') return `Sua análise ${productTitle} ${INTIMATE_REMOVED_TEXT}.`;
      return `Sua análise ${productTitle} foi removida porque várias pessoas denunciaram.${reason} Se acha que foi engano, publique de novo seguindo as regras dos Termos de Uso.`;
    case 'PRODUCT_TAKEN_DOWN':
      return `Sua análise ${productTitle} foi tirada do ar porque foi denunciada como nudez, conteúdo íntimo ou pornográfico. A foto e o vídeo foram apagados. Se foi engano, abra a análise e conteste: ela volta ao ar. Uma nova denúncia desse tipo remove a análise de vez.`;
    case 'PRODUCT_VIDEO_REMOVED':
      return `O vídeo da sua análise ${productTitle} foi tirado porque várias pessoas denunciaram. A análise continua no ar.`;
    case 'MODERATION_DECISION': {
      // Decisão de uma pessoa da moderação (painel), com recado opcional.
      const product = Boolean(item.product);
      const what = product ? `Sua análise ${productTitle}` : item.asCollaborator ? `A receita ${title}, em que você era parceiro,` : `Sua receita ${title}`;
      const note = item.moderation?.note ? ` Recado da moderação: “${escapeHtml(item.moderation.note)}”.` : '';
      const contact = ' Se acha que foi engano, fale com a gente pelo contato dos Termos de Uso.';
      switch (item.moderation?.action) {
        case 'LIMITED':
          return `${what} foi revisada pela moderação e saiu da busca${product ? '' : ' e do feed'}. Ela continua no link${product ? '' : ' e no seu perfil'}.${note}${contact}`;
        case 'TAKEN_DOWN':
          return `${what} foi revisada pela moderação e tirada do ar.${note}${contact}`;
        case 'REMOVED':
          return `${what} foi removida pela moderação.${note}${contact}`;
        case 'RESTORED':
          return `${what} foi revisada pela moderação e está de volta. Obrigado pela paciência!${note}`;
        case 'VIDEO_REMOVED':
          return `O vídeo da ${product ? `sua análise ${productTitle}` : `sua receita ${title}`} foi tirado pela moderação. O resto continua no ar.${note}`;
        case 'IMAGE_REMOVED':
          return `A foto da ${product ? `sua análise ${productTitle}` : `sua receita ${title}`} foi apagada pela moderação. O resto continua no ar.${note}`;
        default:
          return `${what} foi revisada pela moderação.${note}`;
      }
    }
    case 'VIDEO_REMOVED':
      return `O vídeo da sua receita ${title} foi tirado porque várias pessoas denunciaram. A receita continua no ar.`;
    default:
      return 'Você tem um aviso novo.';
  }
}

const NOTIFICATION_ICON = {
  NEW_FOLLOWERS: 'userPlus',
  COLLAB_INVITE: 'userPlus',
  COLLAB_ACCEPTED: 'userCheck',
  COLLAB_DECLINED: 'users',
  COLLAB_LEFT: 'users',
  COLLAB_REMOVED: 'users',
  RECIPE_LIMITED: 'alert',
  RECIPE_UNLIMITED: 'check',
  RECIPE_REMOVED: 'flag',
  RECIPE_TAKEN_DOWN: 'flag',
  VIDEO_REMOVED: 'flag',
  PRODUCT_LIMITED: 'alert',
  PRODUCT_UNLIMITED: 'check',
  PRODUCT_REMOVED: 'flag',
  PRODUCT_TAKEN_DOWN: 'flag',
  PRODUCT_VIDEO_REMOVED: 'flag',
  MODERATION_DECISION: 'flag',
};

function notificationHtml(item, relativeTime) {
  const recipeLink = item.recipe?.available && item.type !== 'RECIPE_REMOVED';
  const productLink = item.product?.available && item.type !== 'PRODUCT_REMOVED';
  let actions = '';
  if (item.type === 'COLLAB_INVITE') {
    const status = item.invite?.status;
    actions =
      status === 'PENDING'
        ? `<div class="notification__actions">
             <button type="button" class="btn btn--primary btn--sm" data-accept="${escapeHtml(item.recipe.id)}">${icon('check', { size: 14 })}Aceitar</button>
             <button type="button" class="btn btn--ghost btn--sm" data-decline="${escapeHtml(item.recipe.id)}">Recusar</button>
           </div>
           <p class="notification__hint">Ao aceitar, seu nome e seu @ aparecem na receita, e ela entra no seu perfil.</p>`
        : `<p class="notification__state">${
            status === 'ACCEPTED' ? 'Você aceitou.' : status === 'DECLINED' ? 'Você recusou.' : 'Convite cancelado ou receita removida.'
          }</p>`;
  }
  if (item.type === 'NEW_FOLLOWERS') {
    const latest = item.followers?.latest;
    const single = Number(item.followers?.count) === 1 && latest;
    actions = `<div class="notification__actions">
      ${single && !latest.followingBack ? `<button type="button" class="btn btn--primary btn--sm" data-follow-back="${escapeHtml(latest.id)}">${icon('userPlus', { size: 14 })}Seguir de volta</button>` : ''}
      <a class="btn btn--ghost btn--sm" href="#/social/followers">Ver seguidores</a>
    </div>`;
  }
  const tone = [
    'RECIPE_LIMITED',
    'RECIPE_REMOVED',
    'RECIPE_TAKEN_DOWN',
    'VIDEO_REMOVED',
    'PRODUCT_LIMITED',
    'PRODUCT_REMOVED',
    'PRODUCT_TAKEN_DOWN',
    'PRODUCT_VIDEO_REMOVED',
  ].includes(item.type)
    ? 'notification--warn'
    : '';
  return `
    <li class="notification ${item.read ? '' : 'is-unread'} ${tone}" data-notification="${escapeHtml(item.id)}">
      <span class="notification__icon" aria-hidden="true">${icon(NOTIFICATION_ICON[item.type] || 'bell', { size: 18 })}</span>
      <div class="notification__body">
        <p class="notification__text">${notificationText(item)}</p>
        <p class="notification__meta">
          <time datetime="${escapeHtml(new Date(item.createdAt).toISOString())}">${escapeHtml(relativeTime(item.createdAt))}</time>
          ${recipeLink ? ` · <a href="#/recipes/${escapeHtml(item.recipe.id)}">Ver receita</a>` : ''}
          ${productLink ? ` · <a href="#/produtos/${escapeHtml(item.product.id)}">Ver análise</a>` : ''}
          ${item.read ? '' : '<span class="sr-only">(novo)</span>'}
        </p>
        ${actions}
      </div>
    </li>`;
}

/**
 * Página de avisos. Abre marcando tudo como lido (a bolinha zera), mas os novos ficam
 * destacados até sair da página.
 */
export async function renderNotificationsPage(container, { isStale, relativeTime }) {
  container.innerHTML = `
    <div class="page-header">
      <div class="page-header__text">
        <h1>Avisos</h1>
        <p>Novos seguidores, convites de parceria e novidades sobre as suas receitas e análises.</p>
      </div>
    </div>
    <ul class="notifications" id="notifications-list"><li class="skeleton skeleton-plan"></li></ul>
    <div class="notifications__more" id="notifications-more"></div>
  `;
  const list = container.querySelector('#notifications-list');
  const more = container.querySelector('#notifications-more');
  let page = 1;

  const load = async () => {
    const result = await api.notifications(page, 20);
    if (isStale()) return null;
    return result;
  };

  let first;
  try {
    first = await load();
  } catch (error) {
    if (isStale()) return;
    list.innerHTML = `<li class="collab-empty">${escapeHtml(messageFromError(error))}</li>`;
    return;
  }
  if (!first) return;

  if (!first.items.length) {
    list.outerHTML = `<div class="empty"><div class="empty__icon">${icon('bell', { size: 30 })}</div><h2>Nenhum aviso por aqui</h2><p>Quando alguém seguir você ou convidar você para uma parceria, aparece aqui.</p></div>`;
    return;
  }

  const renderMore = (result) => {
    more.innerHTML =
      result.page * result.limit < result.total
        ? '<button type="button" class="btn btn--soft" id="notifications-more-btn">Ver avisos mais antigos</button>'
        : '';
    more.querySelector('#notifications-more-btn')?.addEventListener('click', async (event) => {
      await withBusy(event.currentTarget, async () => {
        page += 1;
        try {
          const next = await load();
          if (!next) return;
          list.insertAdjacentHTML('beforeend', next.items.map((item) => notificationHtml(item, relativeTime)).join(''));
          renderMore(next);
        } catch (error) {
          page -= 1;
          toast(messageFromError(error), 'error');
        }
      });
    });
  };

  list.innerHTML = first.items.map((item) => notificationHtml(item, relativeTime)).join('');
  renderMore(first);
  if (first.items.some((item) => !item.read)) {
    api.markNotificationsRead().then((result) => setUnread(result.unread)).catch(() => {});
  }

  list.addEventListener('click', async (event) => {
    const followBack = event.target.closest('[data-follow-back]');
    if (followBack) {
      await withBusy(followBack, async () => {
        try {
          await api.follow(followBack.dataset.followBack);
          followBack.replaceWith(Object.assign(document.createElement('span'), {
            className: 'notification__state',
            textContent: 'Você segue de volta.',
          }));
          toast('Pronto! As receitas novas aparecem no seu feed.', 'success');
        } catch (error) {
          toast(messageFromError(error), 'error');
        }
      });
      return;
    }
    const accept = event.target.closest('[data-accept]');
    const decline = event.target.closest('[data-decline]');
    const button = accept || decline;
    if (!button) return;
    const recipeId = button.dataset.accept || button.dataset.decline;
    const item = button.closest('.notification');
    if (decline) {
      const ok = await confirmDialog({
        title: 'Recusar o convite?',
        message: 'Quem convidou fica sabendo que você recusou. Não dá para mudar de ideia depois, a menos que a pessoa convide de novo (depois de 30 dias).',
        confirmLabel: 'Recusar',
        cancelLabel: 'Voltar',
        iconName: 'users',
      });
      if (!ok) return;
    }
    await withBusy(button, async () => {
      try {
        await api.respondCollabInvite(recipeId, Boolean(accept));
        item.querySelector('.notification__actions')?.remove();
        item.querySelector('.notification__hint')?.remove();
        item.querySelector('.notification__body').insertAdjacentHTML(
          'beforeend',
          `<p class="notification__state">${accept ? `Você aceitou. <a href="#/recipes/${escapeHtml(recipeId)}">Ver receita</a>` : 'Você recusou.'}</p>`,
        );
        toast(accept ? 'Parceria aceita! A receita já aparece no seu perfil.' : 'Convite recusado.', accept ? 'success' : 'info');
      } catch (error) {
        toast(messageFromError(error), 'error');
      }
    });
  });
}
