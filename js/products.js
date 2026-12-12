import { api, getBaseUrl } from './api.js';
import { escapeHtml, toast, messageFromError, confirmDialog, withBusy, promptDialog } from './ui.js';
import { icon } from './icons.js';
import { bindVideoField, bindVideoSection, handleHtml, openReportDialog, videoFieldHtml, videoSectionHtml } from './community.js';

/**
 * Análises de eletrodomésticos e utensílios de cozinha: lista, página e formulário.
 * Toda regra (dono, nota de 0 a 10, categoria "Outros", limites, moderação) é conferida
 * de novo na API; aqui é só a interface. Os helpers que vivem no app.js (seguir, plano,
 * navegação) chegam em `ctx`.
 */

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const PAGE_SIZE = 12;
const LIMITS = { TITLE: 120, BRAND: 60, MODEL: 60, CUSTOM: 40, REVIEW: 4000 };
const SORTS = [
  { key: 'recent', label: 'Mais recentes' },
  { key: 'score', label: 'Maior nota' },
  { key: 'likes', label: 'Mais curtidas' },
];

/** Filtros da lista, guardados enquanto a pessoa navega. */
// correct: false = "Buscar exatamente" o texto digitado, sem o corretor de digitação.
const lastFilters = { tab: 'all', q: '', category: '', sort: 'recent', correct: true };
/** Carga atual da lista (veja renderProductList). */
let listRenderId = 0;
/** Foto nova enviada nesta visita: evita mostrar a antiga do cache. */
const imageVersions = new Map();

let categoriesPromise = null;
function loadCategories() {
  categoriesPromise ??= api.productCategories().catch((error) => {
    categoriesPromise = null;
    throw error;
  });
  return categoriesPromise;
}

function imageSrc(product, { thumb = false } = {}) {
  const path = (thumb && product.thumbnailUrl) || product.imageUrl;
  if (!path) return null;
  const version = imageVersions.get(product.id);
  return `${getBaseUrl()}${version && !/[?&]v=/.test(path) ? `${path}${path.includes('?') ? '&' : '?'}v=${version}` : path}`;
}

function scoreTone(score) {
  return score >= 8 ? 'good' : score >= 5 ? 'mid' : 'low';
}

function scoreBadgeHtml(score, { large = false } = {}) {
  const value = Number(score);
  return `<span class="score-badge score-badge--${scoreTone(value)} ${large ? 'score-badge--lg' : ''}" title="Nota do autor: ${value} de 10">
    <strong>${value}</strong><small>/10</small><span class="sr-only">Nota do autor: ${value} de 10</span>
  </span>`;
}

function brandLine(product) {
  return [product.brand, product.model].filter(Boolean).map(escapeHtml).join(' · ');
}

function productShareUrl(id) {
  return `${location.origin}${location.pathname}#/produtos/${encodeURIComponent(id)}`;
}

// ---------- favoritos ----------

async function fetchFavoriteIds(ctx, ids) {
  if (!ctx.isLoggedIn() || !ids.length) return new Set();
  try {
    return new Set((await api.checkFavoriteProducts(ids)).favoriteIds);
  } catch {
    return new Set();
  }
}

function setFavState(button, on) {
  button.classList.toggle('is-favorite', on);
  button.setAttribute('aria-pressed', String(on));
  const label = on ? 'Tirar dos favoritos' : 'Favoritar';
  button.setAttribute('aria-label', label);
  button.title = label;
  const text = button.querySelector('[data-fav-label]');
  if (text) text.textContent = on ? 'Favorito' : 'Favoritar';
}

function bindFavorites(ctx, root, favorites, onChange) {
  root.querySelectorAll('[data-product-fav]').forEach((button) => {
    setFavState(button, favorites.has(button.dataset.productFav));
    button.addEventListener('click', async (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (!ctx.isLoggedIn()) {
        toast('Entre na sua conta para guardar favoritos.', 'info');
        ctx.navigate('/login');
        return;
      }
      const id = button.dataset.productFav;
      const on = !favorites.has(id);
      setFavState(button, on);
      button.disabled = true;
      try {
        if (on) {
          await api.favoriteProduct(id);
          favorites.add(id);
          toast('Guardado nos seus favoritos.', 'success');
        } else {
          await api.unfavoriteProduct(id);
          favorites.delete(id);
        }
        onChange?.(id, on);
      } catch (error) {
        setFavState(button, !on);
        toast(messageFromError(error), 'error');
      } finally {
        button.disabled = false;
      }
    });
  });
}

// ---------- lista ----------

function moderationChipHtml(product) {
  const m = product.moderation;
  if (!m) return '';
  if (m.takenDown) return `<span class="recipe-card__own product-card__flag">${icon('flag', { size: 13 })}Fora do ar</span>`;
  if (m.limited) return `<span class="recipe-card__own product-card__flag">${icon('alert', { size: 13 })}Fora da busca</span>`;
  return '';
}

function productCardHtml(product) {
  const image = imageSrc(product, { thumb: true });
  return `
    <div class="recipe-card-wrap">
      <button type="button" class="fav-btn" data-product-fav="${escapeHtml(product.id)}" aria-pressed="false" aria-label="Favoritar">${icon('heart', { size: 18 })}</button>
      <a class="recipe-card product-card" href="#/produtos/${escapeHtml(product.id)}">
        <div class="recipe-card__media">
          ${image ? `<img src="${escapeHtml(image)}" alt="" loading="lazy" />` : `<div class="placeholder-art">${icon('appliance', { size: 40 })}</div>`}
          <span class="recipe-card__category">${escapeHtml(product.category.label)}</span>
          ${product.own ? moderationChipHtml(product) || `<span class="recipe-card__own">${icon('user', { size: 13 })}Sua análise</span>` : ''}
          ${product.video ? `<span class="recipe-card__video" title="Tem vídeo">${icon('play', { size: 12 })}<span class="sr-only">Tem vídeo</span></span>` : ''}
          ${scoreBadgeHtml(product.score)}
        </div>
        <div class="recipe-card__body">
          <h3 class="recipe-card__title">${escapeHtml(product.title)}</h3>
          <p class="recipe-card__subtitle">${brandLine(product)}</p>
          ${product.excerpt ? `<p class="product-card__excerpt">${escapeHtml(product.excerpt)}</p>` : ''}
          <div class="recipe-card__meta">
            <span class="meta-item">${icon('thumbsUp', { size: 16 })}${Number(product.likes)}</span>
            <span class="meta-item">${icon('thumbsDown', { size: 16 })}${Number(product.dislikes)}</span>
          </div>
        </div>
      </a>
    </div>`;
}

function categoryOptionsHtml(categories, selected, { includeAll = false, allLabel = 'Todas as categorias' } = {}) {
  const groups = [
    ['ELETRO', 'Eletrodomésticos'],
    ['UTENSILIO', 'Utensílios'],
    ['OUTROS', 'Outros'],
  ];
  return `
    ${includeAll ? `<option value="">${allLabel}</option>` : ''}
    ${groups
      .map(([group, label]) => {
        const items = categories.filter((category) => category.group === group);
        if (!items.length) return '';
        return `<optgroup label="${label}">${items
          .map(
            (category) =>
              `<option value="${escapeHtml(category.key)}" ${category.key === selected ? 'selected' : ''}>${escapeHtml(category.label)}${
                includeAll && category.count ? ` (${Number(category.count)})` : ''
              }</option>`,
          )
          .join('')}</optgroup>`;
      })
      .join('')}`;
}

/** Palavra sem acento e sem pontuação (como a API compara as correções). */
const foldWord = (word) =>
  word.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * "Mostrando resultados para liquidificador" + "Buscar exatamente" (como na home): quem
 * digitou errado já vê as análises, e se o corretor errou, um toque busca o digitado.
 */
function correctionHtml(result) {
  const list = result.corrections || [];
  if (!list.length || !lastFilters.q) return '';
  const byWord = new Map(list.map((item) => [item.from, item.to]));
  const corrected = lastFilters.q
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => byWord.get(foldWord(word)) ?? word)
    .join(' ');
  return `
    <div class="search-correction" role="status">
      ${icon('sparkles', { size: 16 })}
      <p>
        Mostrando resultados para <strong>${escapeHtml(corrected)}</strong>.
        <button type="button" class="link-btn" id="product-search-exact">Buscar exatamente “${escapeHtml(lastFilters.q)}”</button>
      </p>
    </div>`;
}

export async function renderProductList(ctx, navId) {
  // Trocar de aba ou filtrar redesenha a lista sem mudar de página: a carga anterior,
  // se ainda estiver chegando, precisa desistir (senão escreve numa grade que já sumiu).
  const renderId = ++listRenderId;
  const stale = () => ctx.isStale(navId) || renderId !== listRenderId;
  const { app } = ctx;
  const loggedIn = ctx.isLoggedIn();
  if (!loggedIn && lastFilters.tab !== 'all') lastFilters.tab = 'all';
  const tab = lastFilters.tab;

  app.innerHTML = `
    <div class="page-header">
      <div class="page-header__text">
        <h1>Eletrodomésticos e utensílios</h1>
        <p>Antes de comprar, veja o que quem cozinha de verdade achou.</p>
      </div>
      ${loggedIn ? `<a class="btn btn--primary" href="#/produtos/nova">${icon('plus', { size: 18 })}Nova análise</a>` : ''}
    </div>
    ${loggedIn
      ? `<div class="tabs product-tabs" role="tablist" aria-label="Quais análises">
          ${[
            ['all', 'Todas'],
            ['favorites', 'Favoritas'],
            ['mine', 'Minhas'],
          ]
            .map(
              ([key, label]) =>
                `<button type="button" role="tab" class="tabs__item ${tab === key ? 'is-active' : ''}" aria-selected="${tab === key}" data-tab="${key}">${icon(key === 'favorites' ? 'heart' : key === 'mine' ? 'user' : 'appliance', { size: 17 })}${label}</button>`,
            )
            .join('')}
        </div>`
      : ''}
    ${tab === 'all'
      ? `<form class="product-filters" id="product-filters" role="search">
          <div class="field product-filters__q">
            <label class="sr-only" for="product-q">Buscar</label>
            <input id="product-q" type="search" maxlength="80" placeholder="Buscar: air fryer, Mondial, panela…" value="${escapeHtml(lastFilters.q)}" />
          </div>
          <div class="field">
            <label class="sr-only" for="product-category">Categoria</label>
            <select id="product-category"><option value="">Todas as categorias</option></select>
          </div>
          <div class="field">
            <label class="sr-only" for="product-sort">Ordem</label>
            <select id="product-sort">${SORTS.map((sort) => `<option value="${sort.key}" ${sort.key === lastFilters.sort ? 'selected' : ''}>${sort.label}</option>`).join('')}</select>
          </div>
          <button type="submit" class="btn btn--soft">${icon('search', { size: 18 })}Buscar</button>
        </form>`
      : ''}
    <div id="product-results"><div class="recipe-grid">${'<div class="recipe-card skeleton-card"><div class="skeleton skeleton-media"></div></div>'.repeat(6)}</div></div>
  `;

  app.querySelectorAll('[data-tab]').forEach((button) =>
    button.addEventListener('click', () => {
      lastFilters.tab = button.dataset.tab;
      renderProductList(ctx, navId).catch(() => {});
    }),
  );

  if (tab === 'all') {
    loadCategories()
      .then(({ items }) => {
        if (stale()) return;
        document.getElementById('product-category').innerHTML = categoryOptionsHtml(items, lastFilters.category, { includeAll: true });
      })
      .catch(() => {});
    document.getElementById('product-filters').addEventListener('submit', (event) => {
      event.preventDefault();
      lastFilters.q = document.getElementById('product-q').value.trim();
      // Busca nova volta a usar o corretor.
      lastFilters.correct = true;
      lastFilters.category = document.getElementById('product-category').value;
      lastFilters.sort = document.getElementById('product-sort').value;
      renderProductList(ctx, navId).catch(() => {});
    });
    ['product-category', 'product-sort'].forEach((fieldId) =>
      document.getElementById(fieldId).addEventListener('change', () => document.getElementById('product-filters').requestSubmit()),
    );
  }

  const fetchPage = (page) =>
    tab === 'mine'
      ? api.myProducts(page, PAGE_SIZE)
      : tab === 'favorites'
        ? api.favoriteProducts(page, PAGE_SIZE)
        : api.searchProducts({
            q: lastFilters.q,
            category: lastFilters.category,
            sort: lastFilters.sort,
            correct: lastFilters.correct,
            page,
            limit: PAGE_SIZE,
          });

  const results = document.getElementById('product-results');
  const favorites = new Set();
  let scroller = null;

  /** Cartões de uma página: corações já no estado certo. Usado na 1ª página e na rolagem. */
  const renderBatch = async (items) => {
    const ids = items.map((item) => item.id);
    if (tab === 'favorites') ids.forEach((id) => favorites.add(id));
    else (await fetchFavoriteIds(ctx, ids)).forEach((id) => favorites.add(id));
    return {
      html: items.map(productCardHtml).join(''),
      bind: (node) =>
        bindFavorites(ctx, node, favorites, (id, on) => {
          // Na aba Favoritas, tirar o coração tira o cartão (e ajusta a conta da rolagem).
          if (tab === 'favorites' && !on) {
            node.remove();
            scroller?.forget();
          }
        }),
    };
  };

  let first;
  try {
    first = await fetchPage(1);
  } catch (error) {
    if (stale()) return;
    results.innerHTML = ctx.emptyStateHtml({ iconName: 'alert', title: 'Não deu para carregar', text: messageFromError(error) });
    return;
  }
  if (stale()) return;

  if (!first.items.length) {
    const empty = {
      mine: {
        title: 'Você ainda não publicou análises',
        text: 'Conte como é a sua air fryer, o seu liquidificador ou aquela faca que você ama.',
        action: `<a class="btn btn--primary" href="#/produtos/nova">${icon('plus', { size: 18 })}Escrever uma análise</a>`,
      },
      favorites: {
        title: 'Nenhum favorito ainda',
        text: 'Toque no coração de uma análise para guardar aqui.',
      },
      all: {
        title: lastFilters.q || lastFilters.category ? 'Nada encontrado' : 'Ainda não há análises',
        text: lastFilters.q || lastFilters.category ? 'Tente outra palavra ou outra categoria.' : 'Seja a primeira pessoa a contar como é um eletrodoméstico ou utensílio.',
        action: loggedIn ? `<a class="btn btn--primary" href="#/produtos/nova">${icon('plus', { size: 18 })}Nova análise</a>` : '',
      },
    }[tab];
    results.innerHTML = ctx.emptyStateHtml({ iconName: tab === 'favorites' ? 'heart' : 'appliance', ...empty });
    return;
  }

  results.innerHTML = `${tab === 'all' ? correctionHtml(first) : ''}<p class="product-results__count">${Number(first.total)} ${Number(first.total) === 1 ? 'análise' : 'análises'}</p><div class="recipe-grid" id="product-grid"></div>`;
  results.querySelector('#product-search-exact')?.addEventListener('click', () => {
    lastFilters.correct = false;
    renderProductList(ctx, navId).catch(() => {});
  });
  const grid = results.querySelector('#product-grid');
  const firstBatch = await renderBatch(first.items);
  if (stale()) return;
  grid.innerHTML = firstBatch.html;
  [...grid.children].forEach((node) => firstBatch.bind(node));

  // Rolagem infinita, como no feed do Social: a próxima página chega perto do fim da tela.
  scroller = ctx.infiniteScroll({
    navId,
    list: grid,
    firstPage: first,
    loadPage: fetchPage,
    renderBatch,
    endText: tab === 'all' ? 'Você viu todas as análises.' : 'Você chegou ao fim.',
  });
  ctx.mountBackToTop();

}

// ---------- perfil de uma pessoa ----------

/**
 * Aba "Análises" do perfil (Social): as análises da pessoa, com favoritos e rolagem
 * infinita. Quem pode ver (perfil privado etc.) é conferido na API; aqui só desenha.
 * `isStale()` diz quando a pessoa já saiu da página ou trocou de aba.
 */
export async function renderAuthorProducts(ctx, container, { userId, isMe, name, navId, isStale }) {
  const fetchPage = (page) => api.socialUserProducts(userId, page, PAGE_SIZE);
  let first;
  try {
    first = await fetchPage(1);
  } catch (error) {
    if (isStale()) return;
    container.innerHTML = ctx.emptyStateHtml({ iconName: 'alert', title: 'Não deu para carregar', text: messageFromError(error) });
    return;
  }
  if (isStale()) return;

  if (!first.items.length) {
    container.innerHTML = ctx.emptyStateHtml({
      iconName: 'appliance',
      title: 'Nenhuma análise publicada ainda',
      text: isMe
        ? 'Conte como é a sua air fryer, o seu liquidificador ou aquela faca que você ama.'
        : 'Quando sair a primeira análise de equipamento, ela aparece aqui.',
      action: isMe ? `<a class="btn btn--primary" href="#/produtos/nova">${icon('plus', { size: 18 })}Escrever uma análise</a>` : '',
    });
    return;
  }

  const favorites = new Set();
  const renderBatch = async (items) => {
    (await fetchFavoriteIds(ctx, items.map((item) => item.id))).forEach((id) => favorites.add(id));
    return {
      html: items.map(productCardHtml).join(''),
      bind: (node) => bindFavorites(ctx, node, favorites),
    };
  };

  const firstBatch = await renderBatch(first.items);
  if (isStale()) return;
  container.innerHTML = '<div class="recipe-grid" id="profile-product-list"></div>';
  const grid = container.querySelector('#profile-product-list');
  grid.innerHTML = firstBatch.html;
  [...grid.children].forEach((node) => firstBatch.bind(node));
  ctx.infiniteScroll({
    navId,
    list: grid,
    firstPage: first,
    loadPage: fetchPage,
    renderBatch,
    endText: isMe ? 'Essas são todas as suas análises.' : `Essas são todas as análises de ${name}.`,
  });
}

// ---------- página da análise ----------

function reviewTextHtml(text) {
  if (!text) return '<p class="product-review__empty">O autor só deu a nota, sem texto.</p>';
  return text
    .split(/\n{2,}/)
    .map((paragraph) => `<p>${escapeHtml(paragraph).replace(/\n/g, '<br />')}</p>`)
    .join('');
}

export async function renderProductDetail(ctx, id, navId) {
  const { app } = ctx;
  app.innerHTML = `<div class="skeleton skeleton-hero"></div>`;
  const product = await api.getProduct(id);
  if (ctx.isStale(navId)) return;
  const loggedIn = ctx.isLoggedIn();
  const image = imageSrc(product);
  const mod = product.moderation;

  app.classList.add('recipe-detail', 'product-detail');
  app.innerHTML = `
    <a class="back-link" href="#/produtos">${icon('arrowLeft', { size: 18 })}Voltar para eletrodomésticos e utensílios</a>

    <section class="product-hero">
      <div class="product-hero__media">
        ${image ? `<img src="${escapeHtml(image)}" alt="${escapeHtml(product.title)}" />` : `<div class="placeholder-art">${icon('appliance', { size: 120 })}</div>`}
      </div>
      <div class="product-hero__content">
        <span class="badge product-hero__category">${escapeHtml(product.category.label)}</span>
        <h1>${escapeHtml(product.title)}</h1>
        <p class="product-hero__brand"><span class="sr-only">Fabricante: </span>${brandLine(product)}</p>
        <div class="product-score">
          ${scoreBadgeHtml(product.score, { large: true })}
          <div class="product-score__text">
            <strong>Nota do autor</strong>
            <div class="score-meter score-meter--${scoreTone(product.score)}" aria-hidden="true"><span id="product-score-fill"></span></div>
          </div>
        </div>
        <div id="product-author" class="recipe-author"></div>
        <p class="product-hero__date">Publicada em ${escapeHtml(new Date(product.createdAt).toLocaleDateString('pt-BR'))}</p>
      </div>
    </section>

    <div class="detail-actions">
      <button class="btn btn--sm fav-toggle" type="button" data-product-fav="${escapeHtml(id)}" aria-pressed="false">${icon('heart', { size: 16 })}<span data-fav-label>Favoritar</span></button>
      ${loggedIn ? `<button id="product-shopping-btn" class="btn btn--sm" type="button">${icon('cart', { size: 16 })}Lista de compras</button>` : ''}
      <button id="product-share-btn" class="btn btn--sm" type="button">${icon('share', { size: 16 })}Compartilhar</button>
      ${product.own
        ? `<span class="owner-actions">
            <a class="btn btn--sm" href="#/produtos/${escapeHtml(id)}/editar">${icon('edit', { size: 16 })}Editar</a>
            <button id="product-delete-btn" class="btn btn--sm btn--danger-ghost" type="button">${icon('trash', { size: 16 })}Excluir</button>
          </span>`
        : loggedIn && !product.official
          ? `<button id="product-report-btn" class="btn btn--sm btn--ghost detail-actions__report" type="button">${icon('flag', { size: 16 })}Denunciar</button>`
          : ''}
    </div>

    <div id="product-moderation">
      ${mod?.takenDown
        ? `<div class="notice notice--warn moderation-notice">${icon('flag', { size: 18 })}
            <span><strong>Esta análise está fora do ar: ela foi denunciada como nudez, conteúdo íntimo ou pornográfico.</strong>
            Só você consegue vê-la. A foto e o vídeo foram apagados.
            ${mod.canContest ? 'Se foi engano, você pode contestar uma vez: ela volta ao ar sem a foto e o vídeo apagados. Se for denunciada de novo por esse motivo, será removida de vez.' : 'Ela já foi contestada uma vez.'}</span>
            ${mod.canContest ? '<button type="button" class="btn btn--sm" id="product-contest-btn">Contestar</button>' : ''}
          </div>`
        : mod?.limited
          ? `<div class="notice notice--warn moderation-notice">${icon('alert', { size: 18 })}
              <span><strong>Esta análise recebeu denúncias e saiu da busca por enquanto.</strong> Ela continua no link. Revise e edite: se estiver tudo certo, ela volta.</span>
            </div>`
          : ''}
    </div>

    ${videoSectionHtml(product)}

    <section class="section-card product-review">
      <div class="detail-section">
        <h2>${icon('book', { size: 22 })}A análise</h2>
        ${reviewTextHtml(product.review)}
      </div>
    </section>

    <div id="product-feedback"></div>
  `;

  // A CSP não deixa estilo inline no HTML; pelo CSSOM pode.
  document.getElementById('product-score-fill')?.style.setProperty('width', `${Number(product.score) * 10}%`);
  bindVideoSection(app);

  const favorites = await fetchFavoriteIds(ctx, [id]);
  if (ctx.isStale(navId)) return;
  bindFavorites(ctx, app.querySelector('.detail-actions'), favorites);

  document.getElementById('product-share-btn').addEventListener('click', async () => {
    const url = productShareUrl(id);
    const touch = window.matchMedia('(pointer: coarse)').matches;
    if (touch && navigator.share) {
      try {
        await navigator.share({ title: product.title, text: `${product.title}: análise no Sim, Chef!`, url });
        return;
      } catch (error) {
        if (error?.name === 'AbortError') return;
      }
    }
    if (await ctx.copyText(url)) {
      toast('Link da análise copiado.', 'success');
    } else {
      await promptDialog({ title: 'Copie o link da análise', label: 'Link', value: url, confirmLabel: 'Fechar', maxLength: 2000, iconName: 'share' });
    }
  });

  // Lista de compras: mesma regra das receitas (Premium, ou membro de lista Premium).
  document.getElementById('product-shopping-btn')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    if (button.dataset.added === 'true') return ctx.navigate('/profile/shopping');
    const plan = await ctx.fetchPlan();
    const canShop = ctx.isPremium(plan) || (await ctx.fetchShoppingAccess(plan)).canUse;
    if (!canShop) {
      const trial = await ctx.availableTrial();
      const go = await confirmDialog({
        title: 'Mandar produtos para a lista é do Premium',
        message: `Com o Premium, os eletrodomésticos e utensílios das análises vão para a sua lista de compras com um toque. Na Minha lista, que é de todos os planos, você escreve os itens à mão.${trial ? ` Dá para testar ${trial.days} dias grátis do Premium, sem cadastrar cartão de crédito.` : ''}`,
        confirmLabel: 'Conhecer o Premium',
        cancelLabel: 'Agora não',
        iconName: 'star',
      });
      if (go) ctx.navigate('/profile');
      return;
    }
    await withBusy(button, async () => {
      try {
        const result = await api.addProductToShoppingList(id);
        toast(result.added ? `“${product.title}” foi para a sua lista de compras.` : 'Ele já está na sua lista de compras.', 'success');
        button.dataset.added = 'true';
        button.innerHTML = `${icon('check', { size: 16 })}Ver lista de compras`;
      } catch (error) {
        toast(messageFromError(error), 'error');
      }
    });
  });

  document.getElementById('product-delete-btn')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    const ok = await confirmDialog({
      title: 'Excluir esta análise?',
      message: `“${product.title}” será removida para sempre.`,
      confirmLabel: 'Excluir',
      danger: true,
    });
    if (!ok) return;
    await withBusy(button, async () => {
      try {
        await api.deleteProduct(id);
        toast('Análise excluída.', 'success');
        ctx.navigate('/produtos');
      } catch (error) {
        toast(messageFromError(error), 'error');
      }
    });
  });

  document.getElementById('product-report-btn')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    if (await openReportDialog(product, { kind: 'product' })) {
      button.disabled = true;
      button.innerHTML = `${icon('check', { size: 16 })}Denunciada`;
    }
  });

  document.getElementById('product-contest-btn')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    const ok = await confirmDialog({
      title: 'Contestar a retirada?',
      message:
        'Confirme que a análise não tem nudez, conteúdo íntimo ou pornográfico. Ela volta ao ar sem a foto e o vídeo, e só dá para contestar uma vez. Publicar esse tipo de conteúdo viola os Termos de Uso e pode levar à exclusão da conta.',
      confirmLabel: 'Contestar e voltar ao ar',
      cancelLabel: 'Voltar',
      iconName: 'flag',
    });
    if (!ok) return;
    await withBusy(button, async () => {
      try {
        await api.contestProductTakedown(id);
        toast('Pronto! A análise voltou ao ar.', 'success');
        ctx.router();
      } catch (error) {
        toast(messageFromError(error), 'error');
      }
    });
  });

  renderProductVotes(ctx, id, navId);
  renderProductAuthor(ctx, id, navId);
}

/** Autor com o botão Seguir (só aparece se o perfil dele for visível para quem vê). */
async function renderProductAuthor(ctx, id, navId) {
  if (!ctx.isLoggedIn()) return;
  let author;
  try {
    ({ author } = await api.productAuthor(id));
  } catch {
    return;
  }
  const slot = document.getElementById('product-author');
  if (ctx.isStale(navId) || !slot || !author) return;
  slot.innerHTML = `
    <a class="recipe-author__link" href="#/social/users/${escapeHtml(author.id)}">
      <span class="avatar avatar--xs" aria-hidden="true">${ctx.avatarContent(author)}</span>
      <span>Por <strong>${escapeHtml(author.isMe ? 'você' : author.name)}</strong>${ctx.officialMarkHtml(author)}${author.isMe ? '' : ` ${handleHtml(author.username)}`}</span>
    </a>
    ${ctx.followButtonHtml(author, { small: true })}
  `;
  ctx.bindFollowButtons(slot);
}

/** 👍/👎: sem login só a contagem; na própria análise também (o servidor recusa o voto). */
async function renderProductVotes(ctx, id, navId) {
  const container = document.getElementById('product-feedback');
  let votes;
  try {
    votes = await api.productVotes(id);
  } catch {
    return;
  }
  if (ctx.isStale(navId) || !container) return;
  const loggedIn = ctx.isLoggedIn();
  let busy = false;

  const button = (value, iconName, label) => {
    const count = value === 'LIKE' ? votes.likes : votes.dislikes;
    const active = votes.mine === value;
    return `<button type="button" data-value="${value}" class="vote-btn ${active ? 'is-active' : ''}" aria-pressed="${active}" ${!loggedIn || votes.own ? 'disabled' : ''}
      aria-label="${label}: ${count} ${count === 1 ? 'voto' : 'votos'}${active ? ' (seu voto)' : ''}">${icon(iconName, { size: 18 })}${label}<span class="vote-btn__count">${count}</span></button>`;
  };

  const render = () => {
    const hint = !loggedIn
      ? '<a href="#/login">Entre na sua conta</a> para dar o seu voto.'
      : votes.own
        ? 'Esta análise é sua: o voto fica com quem lê.'
        : '';
    container.innerHTML = `
      <div class="feedback-card">
        <div class="feedback-card__head"><h2>O que achou desta análise?</h2></div>
        <div class="vote-group">${button('LIKE', 'thumbsUp', 'Gostei')}${button('DISLIKE', 'thumbsDown', 'Não curti')}</div>
        ${hint ? `<p class="feedback-card__hint">${hint}</p>` : ''}
      </div>`;
    container.querySelectorAll('button[data-value]').forEach((element) =>
      element.addEventListener('click', async () => {
        if (busy) return;
        busy = true;
        const value = element.dataset.value;
        const removing = votes.mine === value;
        try {
          votes = removing ? (await api.unvoteProduct(id), await api.productVotes(id)) : await api.voteProduct(id, value);
          if (ctx.isStale(navId)) return;
          if (!removing) toast('Obrigado pelo voto!', 'success');
          render();
          container.querySelector(`button[data-value="${value}"]`)?.focus();
        } catch (error) {
          toast(messageFromError(error), 'error');
        } finally {
          busy = false;
        }
      }),
    );
  };
  render();
}

// ---------- formulário ----------

export async function renderProductForm(ctx, id, navId) {
  const { app } = ctx;
  if (!ctx.requireAuthOrRedirect()) return;
  const editing = Boolean(id);
  const [product, categories] = await Promise.all([editing ? api.getProduct(id) : null, loadCategories().then((result) => result.items)]);
  if (ctx.isStale(navId)) return;
  if (editing && !product.own) {
    app.innerHTML = ctx.emptyStateHtml({
      iconName: 'lock',
      title: 'Esta análise não é sua',
      text: 'Só quem escreveu a análise pode editá-la.',
      action: `<a class="btn btn--primary" href="#/produtos/${escapeHtml(id)}">Ver a análise</a>`,
    });
    return;
  }
  const takenDown = Boolean(product?.moderation?.takenDown);
  const score = product ? Number(product.score) : 7;
  const isOther = product?.category?.key === 'OUTROS';
  const back = editing ? `#/produtos/${escapeHtml(id)}` : '#/produtos';
  const currentImage = product ? imageSrc(product) : null;

  app.classList.add('page--narrow');
  app.innerHTML = `
    <a class="back-link" href="${back}">${icon('arrowLeft', { size: 18 })}${editing ? 'Voltar para a análise' : 'Voltar'}</a>
    <div class="page-header">
      <div class="page-header__text">
        <h1>${editing ? 'Editar análise' : 'Nova análise'}</h1>
        <p>Conte como o eletrodoméstico ou utensílio se sai na sua cozinha.</p>
      </div>
    </div>

    <form id="product-form" class="editor-layout" novalidate>
      <section class="section-card">
        ${ctx.sectionHead('appliance', 'O produto')}
        <div class="form">
          <div class="field">
            <label for="p-title">Título <span class="req">*</span></label>
            <input id="p-title" type="text" required minlength="3" maxlength="${LIMITS.TITLE}" placeholder="Ex.: Air fryer 4 L com cesto quadrado" value="${escapeHtml(product?.title || '')}" />
          </div>
          <div class="grid-2">
            <div class="field">
              <label for="p-brand">Fabricante <span class="req">*</span></label>
              <input id="p-brand" type="text" required maxlength="${LIMITS.BRAND}" placeholder="Ex.: Mondial" value="${escapeHtml(product?.brand || '')}" />
            </div>
            <div class="field">
              <label for="p-model">Modelo <span class="label-note">(opcional)</span></label>
              <input id="p-model" type="text" maxlength="${LIMITS.MODEL}" placeholder="Ex.: AFN-40-BI" value="${escapeHtml(product?.model || '')}" />
            </div>
          </div>
          <div class="grid-2">
            <div class="field">
              <label for="p-category">Categoria <span class="req">*</span></label>
              <select id="p-category" required>
                ${product ? '' : '<option value="" selected disabled>Escolha…</option>'}
                ${categoryOptionsHtml(categories, product?.category?.key)}
              </select>
            </div>
            <div class="field" id="p-custom-field" ${isOther ? '' : 'hidden'}>
              <label for="p-custom">Qual categoria? <span class="req">*</span></label>
              <input id="p-custom" type="text" minlength="2" maxlength="${LIMITS.CUSTOM}" placeholder="Ex.: Desidratador" value="${escapeHtml(isOther ? product.category.label : '')}" />
            </div>
          </div>
        </div>
      </section>

      <section class="section-card">
        ${ctx.sectionHead('star', 'Sua nota <span class="req">*</span>', 'De 0 (não recomendo) a 10 (perfeito).')}
        <div class="score-picker">
          <input id="p-score" type="range" min="0" max="10" step="1" value="${score}" aria-describedby="p-score-text" />
          <output id="p-score-out" for="p-score" class="score-picker__value">${scoreBadgeHtml(score, { large: true })}</output>
        </div>
        <div class="score-picker__scale" aria-hidden="true"><span>0</span><span>5</span><span>10</span></div>
        <p class="hint" id="p-score-text"></p>
      </section>

      <section class="section-card">
        ${ctx.sectionHead('edit', 'O que achou', 'Opcional. Pontos fortes, fracos, para quem vale a pena. Não coloque dados pessoais.')}
        <div class="field">
          <label class="sr-only" for="p-review">Texto da análise</label>
          <textarea id="p-review" rows="8" maxlength="${LIMITS.REVIEW}" placeholder="Ex.: Esquenta rápido e é fácil de limpar, mas o cesto é pequeno para família grande.">${escapeHtml(product?.review || '')}</textarea>
          <span class="hint" id="p-review-count"></span>
        </div>
      </section>

      <section class="section-card">
        ${ctx.sectionHead('image', 'Foto', 'JPEG, PNG ou WEBP, até 5 MB. A localização e os outros dados da foto são apagados.')}
        ${takenDown
          ? `<div class="notice">${icon('info', { size: 18 })}<span>A análise está fora do ar. Conteste a retirada antes de colocar outra foto.</span></div>`
          : `<div class="dropzone">
              <div class="dropzone__preview" id="p-image-preview">
                ${currentImage ? `<img src="${escapeHtml(currentImage)}" alt="Foto atual" />` : `<div class="placeholder-art">${icon('image', { size: 40 })}</div>`}
              </div>
              <label class="dropzone__target" id="p-dropzone">
                ${icon('upload', { size: 28 })}
                <strong>${currentImage ? 'Trocar foto' : 'Escolher foto'}</strong>
                <span>${editing ? 'Clique ou arraste: a foto é enviada na hora' : 'Clique ou arraste: a foto vai junto quando você publicar'}</span>
                <input id="p-image" type="file" accept="image/jpeg,image/png,image/webp" />
              </label>
            </div>
            ${editing && currentImage ? `<button type="button" class="btn btn--ghost btn--sm" id="p-image-remove">${icon('trash', { size: 16 })}Tirar foto</button>` : ''}`}
      </section>

      <section class="section-card">
        ${ctx.sectionHead('play', 'Vídeo', 'Opcional. Mostre o produto funcionando: só carrega quando alguém toca para assistir.')}
        ${takenDown ? `<div class="notice">${icon('info', { size: 18 })}<span>Conteste a retirada antes de colocar um vídeo.</span></div>` : videoFieldHtml(product)}
      </section>

      <p class="form-note">${icon('shield', { size: 14 })}Ao publicar, você confirma que a análise é sua, sincera, e que o vídeo é de sua autoria (Termos de Uso). Propaganda disfarçada pode ser denunciada.</p>

      <div class="save-bar">
        <span class="save-bar__text">Campos com * são obrigatórios.</span>
        <div class="actions">
          <a class="btn btn--ghost" href="${back}">Cancelar</a>
          <button type="submit" id="p-save" class="btn btn--primary">${icon('check', { size: 18 })}${editing ? 'Salvar alterações' : 'Publicar análise'}</button>
        </div>
      </div>
    </form>
  `;

  const field = (fieldId) => document.getElementById(fieldId);
  const videoField = takenDown ? null : bindVideoField();

  // Categoria "Outros": aparece o campo do nome.
  const category = field('p-category');
  const syncCategory = () => {
    const other = category.value === 'OUTROS';
    field('p-custom-field').hidden = !other;
    field('p-custom').required = other;
  };
  category.addEventListener('change', () => {
    syncCategory();
    if (category.value === 'OUTROS') field('p-custom').focus();
  });
  syncCategory();

  const SCORE_TEXT = ['Não recomendo de jeito nenhum', 'Muito ruim', 'Ruim', 'Fraco', 'Abaixo do esperado', 'Mediano', 'Razoável', 'Bom', 'Muito bom', 'Excelente', 'Perfeito'];
  const scoreInput = field('p-score');
  const syncScore = () => {
    const value = Number(scoreInput.value);
    field('p-score-out').innerHTML = scoreBadgeHtml(value, { large: true });
    field('p-score-text').textContent = `${value} de 10: ${SCORE_TEXT[value]}.`;
    scoreInput.setAttribute('aria-valuetext', `${value} de 10, ${SCORE_TEXT[value]}`);
  };
  scoreInput.addEventListener('input', syncScore);
  syncScore();

  const review = field('p-review');
  const syncCount = () => {
    field('p-review-count').textContent = `${review.value.length.toLocaleString('pt-BR')} de ${LIMITS.REVIEW.toLocaleString('pt-BR')} caracteres`;
  };
  review.addEventListener('input', syncCount);
  syncCount();

  // Foto: na criação fica guardada até publicar; na edição vai na hora.
  let pendingImage = null;
  const preview = field('p-image-preview');
  const checkImage = (file) => {
    if (!file) return false;
    if (!IMAGE_TYPES.includes(file.type)) {
      toast('Use uma imagem JPEG, PNG ou WEBP.', 'error');
      return false;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      toast('A imagem passa de 5 MB. Escolha uma menor.', 'error');
      return false;
    }
    return true;
  };
  const pick = async (file) => {
    if (!checkImage(file)) return;
    const localUrl = URL.createObjectURL(file);
    preview.innerHTML = `<img src="${escapeHtml(localUrl)}" alt="Prévia da foto" />`;
    if (!editing) {
      pendingImage = file;
      field('p-dropzone').querySelector('strong').textContent = 'Trocar foto';
      return;
    }
    const label = field('p-dropzone').querySelector('strong');
    label.textContent = 'Enviando…';
    try {
      await api.uploadProductImage(id, file);
      imageVersions.set(id, Date.now());
      label.textContent = 'Trocar foto';
      toast('Foto atualizada!', 'success');
    } catch (error) {
      label.textContent = 'Tentar de novo';
      toast(messageFromError(error), 'error');
    }
  };
  const input = field('p-image');
  if (input) {
    const dropzone = field('p-dropzone');
    input.addEventListener('change', () => {
      pick(input.files[0]);
      input.value = '';
    });
    ['dragenter', 'dragover'].forEach((type) =>
      dropzone.addEventListener(type, (event) => {
        event.preventDefault();
        dropzone.classList.add('is-over');
      }),
    );
    ['dragleave', 'drop'].forEach((type) => dropzone.addEventListener(type, () => dropzone.classList.remove('is-over')));
    dropzone.addEventListener('drop', (event) => {
      event.preventDefault();
      pick(event.dataTransfer.files[0]);
    });
  }
  field('p-image-remove')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    const ok = await confirmDialog({ title: 'Tirar a foto?', message: 'A foto é apagada da análise.', confirmLabel: 'Tirar foto', danger: true });
    if (!ok) return;
    await withBusy(button, async () => {
      try {
        await api.removeProductImage(id);
        imageVersions.set(id, Date.now());
        preview.innerHTML = `<div class="placeholder-art">${icon('image', { size: 40 })}</div>`;
        button.remove();
        toast('Foto removida.', 'success');
      } catch (error) {
        toast(messageFromError(error), 'error');
      }
    });
  });

  field('product-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const value = (fieldId) => field(fieldId).value.trim();
    const payload = {
      title: value('p-title'),
      brand: value('p-brand'),
      model: value('p-model') || null,
      category: category.value,
      customCategory: category.value === 'OUTROS' ? value('p-custom') : null,
      score: Number(scoreInput.value),
      review: review.value.trim() || null,
    };
    if (videoField) payload.videoUrl = videoField.value();

    const problems = [];
    if (payload.title.length < 3) problems.push('o título (pelo menos 3 letras)');
    if (!payload.brand) problems.push('a fabricante');
    if (!payload.category) problems.push('a categoria');
    if (payload.category === 'OUTROS' && (payload.customCategory || '').length < 2) problems.push('o nome da categoria');
    if (problems.length) {
      toast(`Falta preencher ${problems.join(', ')}.`, 'error');
      return;
    }
    if (videoField && !videoField.validate()) {
      toast('Confira o link do vídeo: ele precisa ser do YouTube.', 'error');
      videoField.focus();
      return;
    }

    await withBusy(field('p-save'), async () => {
      let saved;
      try {
        saved = editing ? await api.updateProduct(id, payload) : await api.createProduct(payload);
      } catch (error) {
        toast(messageFromError(error), 'error');
        return;
      }
      categoriesPromise = null;
      // Foto escolhida antes de publicar: vai agora. Se falhar, a análise já está salva.
      if (pendingImage) {
        try {
          await api.uploadProductImage(saved.id, pendingImage);
          imageVersions.set(saved.id, Date.now());
        } catch (error) {
          toast(`Análise publicada, mas a foto não foi: ${messageFromError(error)} Tente de novo em Editar.`, 'error');
          ctx.navigate(`/produtos/${saved.id}`);
          return;
        }
      }
      toast(editing ? 'Análise atualizada!' : 'Análise publicada!', 'success');
      ctx.navigate(`/produtos/${saved.id}`);
    });
  });
}

// ---------- equipamentos na receita ----------

/** Igual ao RECIPE_PRODUCTS_MAX da API (que confere de novo). */
export const RECIPE_PRODUCTS_MAX = 6;

/** Seção "Equipamentos que usei" da página da receita (só análises no ar, vindas da API). */
export function recipeProductsSectionHtml(products) {
  if (!Array.isArray(products) || !products.length) return '';
  return `
    <section class="detail-section recipe-gear">
      <h2>${icon('appliance', { size: 22 })}Equipamentos que usei</h2>
      <p class="recipe-gear__hint">O autor analisou cada um. Toque para ver a análise completa.</p>
      <div class="gear-list">
        ${products.map((product) => {
          const image = imageSrc(product, { thumb: true });
          return `
            <a class="gear-card" href="#/produtos/${escapeHtml(product.id)}">
              <span class="gear-card__media">
                ${image ? `<img src="${escapeHtml(image)}" alt="" loading="lazy" />` : icon('appliance', { size: 30 })}
              </span>
              <span class="gear-card__body">
                <span class="gear-card__category">${escapeHtml(product.category.label)}</span>
                <strong class="gear-card__title">${escapeHtml(product.title)}</strong>
                <span class="gear-card__brand">${brandLine(product)}</span>
              </span>
              ${scoreBadgeHtml(product.score)}
            </a>`;
        }).join('')}
      </div>
    </section>`;
}

/** Bloco do formulário da receita onde o autor escolhe as próprias análises. */
export function recipeProductPickerHtml() {
  return `
    <div class="gear-picker" id="gear-picker">
      <div class="gear-picker__selected" id="gear-selected" hidden>
        <p class="gear-picker__label" id="gear-picker-count"></p>
        <div class="gear-picker__grid" id="gear-selected-list"></div>
      </div>
      <div class="field gear-picker__search">
        <label for="gear-search">Buscar nas suas análises</label>
        <input id="gear-search" type="search" maxlength="80" autocomplete="off"
          placeholder="Ex.: panificadora, Fornello, batedeira…" aria-controls="gear-results" />
      </div>
      <p class="gear-picker__label" id="gear-results-label">Suas análises mais recentes</p>
      <div id="gear-results" aria-live="polite"><p class="hint">Carregando suas análises…</p></div>
    </div>`;
}

/** Quantas análises mostrar sem busca (as mais recentes) e com busca. */
const GEAR_RECENT = 4;
const GEAR_SEARCH_LIMIT = 8;

/**
 * Liga o seletor: os marcados ficam sempre no topo; embaixo, as 4 análises mais recentes
 * ou o resultado da busca. `value()` devolve os ids marcados (na ordem em que foram
 * marcados) ou `undefined` se a pessoa não mexeu: aí a API mantém as marcações atuais.
 */
export function bindRecipeProductPicker(current = []) {
  const root = document.getElementById('gear-picker');
  const selectedBox = document.getElementById('gear-selected');
  const selectedList = document.getElementById('gear-selected-list');
  const results = document.getElementById('gear-results');
  const resultsLabel = document.getElementById('gear-results-label');
  const search = document.getElementById('gear-search');
  const count = document.getElementById('gear-picker-count');

  /** Dados de cada análise já vista (para desenhar os marcados sem buscar de novo). */
  const known = new Map((current || []).map((product) => [product.id, product]));
  const selected = (current || []).map((product) => product.id);
  let touched = false;
  let shown = [];
  let searchId = 0;
  let timer = null;

  const optionHtml = (product, on) => {
    const image = imageSrc(product, { thumb: true });
    return `
      <button type="button" class="gear-option ${on ? 'is-selected' : ''}" data-gear="${escapeHtml(product.id)}" aria-pressed="${on}">
        <span class="gear-option__media">
          ${image ? `<img src="${escapeHtml(image)}" alt="" loading="lazy" />` : icon('appliance', { size: 24 })}
        </span>
        <span class="gear-option__body">
          <strong>${escapeHtml(product.title)}</strong>
          <span>${brandLine(product)}</span>
        </span>
        ${scoreBadgeHtml(product.score)}
        <span class="gear-option__check" aria-hidden="true">${icon('check', { size: 16 })}</span>
      </button>`;
  };

  const renderSelected = () => {
    const items = selected.map((id) => known.get(id)).filter(Boolean);
    selectedBox.hidden = !items.length;
    selectedList.innerHTML = items.map((product) => optionHtml(product, true)).join('');
    count.textContent = `Marcados (${items.length} de ${RECIPE_PRODUCTS_MAX}) · toque para tirar`;
  };

  const renderResults = (emptyHtml) => {
    // Os marcados já aparecem em cima: a lista de baixo mostra só os outros.
    const others = shown.filter((product) => !selected.includes(product.id));
    results.innerHTML = others.length
      ? `<div class="gear-picker__grid">${others.map((product) => optionHtml(product, false)).join('')}</div>`
      : emptyHtml;
  };

  let emptyHtml = '';
  const refresh = () => {
    renderSelected();
    renderResults(emptyHtml);
  };

  root.addEventListener('click', (event) => {
    const button = event.target.closest('[data-gear]');
    if (!button) return;
    const id = button.dataset.gear;
    const index = selected.indexOf(id);
    if (index >= 0) {
      selected.splice(index, 1);
    } else if (selected.length >= RECIPE_PRODUCTS_MAX) {
      toast(`Dá para marcar até ${RECIPE_PRODUCTS_MAX} equipamentos.`, 'info');
      return;
    } else {
      selected.push(id);
    }
    touched = true;
    refresh();
    // Quem estava usando o teclado continua no mesmo cartão (agora em outro lugar).
    root.querySelector(`[data-gear="${CSS.escape(id)}"]`)?.focus();
  });

  const load = async () => {
    const q = search.value.trim();
    const id = ++searchId;
    resultsLabel.textContent = q ? 'Resultado da busca' : 'Suas análises mais recentes';
    try {
      // Pede alguns a mais: os marcados saem da lista de baixo.
      const limit = (q ? GEAR_SEARCH_LIMIT : GEAR_RECENT) + selected.length;
      const result = await api.myProducts(1, Math.min(limit, 48), q);
      if (id !== searchId) return; // chegou depois de uma busca mais nova
      // Fora do ar não pode ser marcado (a API recusaria).
      const usable = (result.items || []).filter((product) => !product.moderation?.takenDown);
      usable.forEach((product) => known.set(product.id, product));
      shown = usable.filter((product) => !selected.includes(product.id)).slice(0, q ? GEAR_SEARCH_LIMIT : GEAR_RECENT);
      emptyHtml = q
        ? `<p class="hint">Nenhuma análise sua com “${escapeHtml(q)}”.</p>`
        : selected.length
          ? ''
          : `<div class="gear-picker__empty">
              ${icon('appliance', { size: 28 })}
              <p>Você ainda não escreveu nenhuma análise de equipamento.
              Depois de salvar a receita, <a href="#/produtos/nova">escreva uma</a> e volte aqui para marcar.</p>
            </div>`;
      refresh();
    } catch (error) {
      if (id !== searchId) return;
      results.innerHTML = `<p class="hint">Não deu para carregar suas análises agora (${escapeHtml(messageFromError(error))}). Os equipamentos já marcados continuam como estão.</p>`;
    }
  };

  search.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(load, 300);
  });
  // Enter na busca não envia o formulário da receita.
  search.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      clearTimeout(timer);
      load();
    }
  });

  renderSelected();
  load();

  return { value: () => (touched ? [...selected] : undefined) };
}
