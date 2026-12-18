import { api, getToken, setToken, setSession, getBaseUrl } from './api.js';
import { openIngredientsSheet, shoppingResultMessage } from './ingredients-sheet.js';
import { isScalable, scaleIngredient, SERVINGS_LIMITS } from './ingredient-scale.js';
import {
  escapeHtml,
  toast,
  messageFromError,
  dateInputToBrDate,
  confirmDialog,
  currentTheme,
  applyTheme,
  initTheme,
  withBusy,
  bindPasswordToggles,
  promptDialog,
} from './ui.js';
import { attachDragReorder, nextUid } from './sortable.js';
import {
  bindSectionTools,
  defaultAddFormHtml,
  isDefaultSectionOpen,
  itemEditButtonHtml,
  openNewSectionDialog,
  rememberDefaultSectionOpen,
  sectionActionsHtml,
  sectionAddFormHtml,
} from './shopping-sections.js';
import { icon } from './icons.js';
import { openStepMode } from './step-mode.js';
import { attachMealMove, openCalendarDialog, openRecipePicker } from './meal-prep-edit.js';
import { openCategoryFilter } from './category-filter.js';
import { loadLegal, legalDocumentHtml, formatLegalVersion, openLegalReader } from './legal.js';
import {
  bellHtml,
  bindBell,
  bindUsernameField,
  bindVideoField,
  bindVideoSection,
  collaboratorsHtml,
  handleHtml,
  openCollabManager,
  openReportDialog,
  refreshUnread,
  renderNotificationsPage,
  resetUnread,
  startUnreadPolling,
  usernameFromName,
  videoFieldHtml,
  videoSectionHtml,
} from './community.js';
import {
  bindRecipeProductPicker,
  recipeProductPickerHtml,
  recipeProductsSectionHtml,
  renderAuthorProducts,
  renderProductDetail,
  renderProductForm,
  renderProductList,
} from './products.js';

initTheme();

const RECIPE_BADGES = ['PROTEICO', 'CONGELÁVEL', 'AIR FRYER', 'SEM GLÚTEN', 'MARMITA'];
// Alimentação: a receita tem no máximo um destes selos (a API recusa mais de um).
// Vegetariana inclui as veganas, no filtro e nas preferências (a API aplica a mesma regra).
const DIETS = [
  { key: 'ONIVORO', badge: 'ONÍVORO', label: 'Onívora', plural: 'Onívoras', hint: 'com carne, frango ou peixe' },
  { key: 'VEGETARIANO', badge: 'VEGETARIANO', label: 'Vegetariana', plural: 'Vegetarianas', hint: 'sem carne nem peixe (inclui as veganas)' },
  { key: 'VEGANO', badge: 'VEGANO', label: 'Vegana', plural: 'Veganas', hint: 'nada de origem animal' },
];
const DIET_BADGES = DIETS.map((diet) => diet.badge);
// Selos de refeição: dizem em quais refeições a receita entra no plano de marmitas.
// Categorias de refeição: também colocam a receita no plano de marmitas (a API gera os selos).
const MEAL_CATEGORIES = ['Café da manhã', 'Almoço', 'Jantar'];

/** Categorias fixas (GET /recipes/categories), buscadas uma vez por visita. */
let categoriesPromise = null;
function loadCategories({ refresh = false } = {}) {
  if (refresh || !categoriesPromise) {
    categoriesPromise = api.recipeCategories().catch((error) => {
      categoriesPromise = null;
      throw error;
    });
  }
  return categoriesPromise;
}

/** Categoria que melhor descreve o prato no cartão (a de refeição só se não houver outra). */
function primaryCategory(recipe) {
  const categories = recipe?.categories || [];
  return categories.find((category) => !MEAL_CATEGORIES.includes(category)) || categories[0] || '';
}

/** Compara sem acento e sem maiúsculas ("cafe" acha "Café da manhã"). */
const foldText = (text) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

const app = document.getElementById('app');

let currentUser = null;
let planCache; // undefined = ainda não buscou; null = sem plano/erro
let pendingVerificationUserId = sessionStorage.getItem('pendingVerificationUserId') || null;

function forgetPendingVerification() {
  pendingVerificationUserId = null;
  sessionStorage.removeItem('pendingVerificationUserId');
}
/** Conta logada aceitou uma versão antiga dos Termos (ou nenhuma registrada): pede novo aceite. */
let termsOutdated = false;
/**
 * Semente da ordem de descoberta: nova a cada visita (recarregar o site = outra ordem),
 * fixa enquanto a pessoa navega e pagina (não repete nem pula receita). Não é segredo:
 * só embaralha a vitrine.
 */
/**
 * Link de compartilhar: a página da API com as meta tags da receita (título, foto ou a
 * arte do Sim, Chef!) para o preview no WhatsApp e afins, que leva para a receita no site.
 */
function recipeShareUrl(id) {
  return `${getBaseUrl()}/share/recipes/${encodeURIComponent(id)}`;
}

/** Copia texto; tenta a API moderna e, sem ela, o jeito antigo. Devolve se deu certo. */
async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // segue para o jeito antigo
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.className = 'sr-only';
  document.body.appendChild(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  area.remove();
  return ok;
}

function newDiscoverySeed() {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => (byte % 36).toString(36)).join('');
}

// correct: false = "Buscar exatamente" o texto digitado, sem o corretor de digitação.
// pantry: soma o armazém da pessoa aos ingredientes (só com login).
const lastSearch = { q: '', ingredients: [], diets: [], categories: [], pantry: false, page: 1, limit: 12, seed: newDiscoverySeed(), personalize: true, correct: true };

/**
 * Rolagem infinita da home: quantas receitas já estavam na tela e onde a pessoa parou.
 * Ao voltar de uma receita (mesma busca), recarrega tudo numa chamada só e volta à posição.
 */
const HOME_PAGE_SIZE = 12;
/** Teto da API (SearchRecipesDto.limit) para recarregar de uma vez ao voltar. */
const HOME_RESTORE_MAX = 96;
const homeScroll = { key: null, loaded: 0, scrollY: 0 };
const homeSearchKey = () =>
  JSON.stringify([lastSearch.q, lastSearch.ingredients, lastSearch.diets, lastSearch.categories, lastSearch.pantry, lastSearch.seed, lastSearch.personalize, lastSearch.correct, isLoggedIn()]);
/** O que a pessoa pediu na busca (sem a semente): quando muda, a home embaralha de novo. */
const homeCriteriaKey = () =>
  JSON.stringify([lastSearch.q, lastSearch.ingredients, lastSearch.diets, lastSearch.categories, lastSearch.pantry, lastSearch.personalize, lastSearch.correct, isLoggedIn()]);
let lastHomeCriteria = null;

// Mesmas regras da API (SearchRecipesDto): conferidas aqui só para avisar na hora.
const INGREDIENTS_MAX = 10;
const INGREDIENT_PATTERN = /^\p{L}[\p{L}\s'-]*$/u;
const selectedRecipeIds = new Set();
let selectionMode = false;

// A URL da imagem é fixa por receita; a versão só muda depois de um upload, para
// o navegador reaproveitar o cache no resto do tempo.
const imageVersions = new Map();

// Incrementado a cada navegação: uma resposta que chega depois que a pessoa já
// mudou de página percebe que ficou velha e não sobrescreve a tela atual.
let currentNavId = 0;
// Profundidade da navegação dentro do app, gravada no history.state de cada entrada.
// Serve para o botão "Voltar" do app usar o voltar nativo quando há para onde voltar,
// em vez de empurrar uma entrada nova (o que confundia o botão voltar do celular).
let navDepth = 0;
const isStaleNav = (navId) => navId !== currentNavId;

// ---------- helpers ----------

const isLoggedIn = () => Boolean(getToken());

function requireAuthOrRedirect() {
  if (!isLoggedIn()) {
    toast('Entre na sua conta para continuar.', 'info');
    navigate('/login');
    return false;
  }
  return true;
}

function navigate(hash) {
  if (location.hash === `#${hash}`) {
    router();
  } else {
    location.hash = hash;
  }
}

function clearSession() {
  setToken(null);
  resetUnread();
  currentUser = null;
  planCache = undefined;
  shoppingAccessCache = undefined;
}

async function logout() {
  await api.logout();
  clearSession();
  toast('Você saiu da sua conta.', 'info');
  navigate('/recipes');
}

async function ensureCurrentUser() {
  if (currentUser || !isLoggedIn()) return currentUser;
  try {
    currentUser = await api.getProfile();
  } catch (error) {
    // Só encerra a sessão quando ela é REALMENTE inválida (401 — já tratado em request(),
    // que dispara auth:expired). Erro de rede (status 0), timeout ou erro do servidor (5xx)
    // é passageiro: manter os tokens, o usuário continua logado e tenta de novo. Antes,
    // qualquer falha aqui apagava a sessão e deslogava por um soluço de conexão.
    if (error?.status === 401) clearSession();
  }
  return currentUser;
}

/** Compara a versão aceita pela conta com a vigente. Falha de rede: não incomoda. */
async function refreshTermsStatus() {
  if (!isLoggedIn() || !currentUser) {
    termsOutdated = false;
    return;
  }
  try {
    const legal = await loadLegal();
    termsOutdated = currentUser.termsVersion !== legal.version;
  } catch {
    termsOutdated = false;
  }
  renderConsentBanner();
}

/** Faixa abaixo do topo pedindo o novo aceite (some ao aceitar ou sair). */
function renderConsentBanner() {
  const slot = document.getElementById('consent-slot');
  if (!slot) return;
  if (!isLoggedIn() || !termsOutdated) {
    slot.innerHTML = '';
    return;
  }
  slot.innerHTML = `
    <div class="consent-banner" role="region" aria-label="Novos termos">
      <div class="consent-banner__inner">
        <span class="consent-banner__icon">${icon('shield', { size: 20 })}</span>
        <p><strong>Atualizamos os Termos de Uso e a Política de Privacidade.</strong> Leia e aceite a nova versão para continuar usando a sua conta tranquilo(a).</p>
        <button type="button" class="btn btn--primary btn--sm" id="consent-banner-btn">Ler e aceitar</button>
      </div>
    </div>
  `;
  document.getElementById('consent-banner-btn').addEventListener('click', () => reacceptTerms());
}

/** Fluxo de novo aceite (faixa e aba Conta). Resolve `true` se registrou o aceite. */
async function reacceptTerms(initial = 'terms') {
  const result = await openLegalReader({
    initial,
    title: 'Novos termos',
    intro: 'Leia até o fim os dois documentos para registrar o aceite da versão atual.',
  });
  if (!result.accepted || !result.version) return false;
  try {
    const saved = await api.acceptTerms(result.version);
    if (currentUser) {
      currentUser.termsVersion = saved.termsVersion;
      currentUser.termsAcceptedAt = saved.termsAcceptedAt;
    }
    termsOutdated = false;
    renderConsentBanner();
    toast('Obrigado! Aceite registrado.', 'success');
    return true;
  } catch (error) {
    if (/Termos de Uso foram atualizados/.test(error.message || '')) {
      await loadLegal({ refresh: true }).catch(() => {});
    }
    toast(messageFromError(error), 'error');
    return false;
  }
}

async function fetchPlan() {
  if (!isLoggedIn()) return null;
  if (planCache !== undefined) return planCache;
  try {
    planCache = await api.getPlan();
  } catch {
    planCache = null;
  }
  return planCache;
}

const isPremium = (plan) => Boolean(plan && plan.plan === 'PREMIUM');

// undefined = ainda não buscou. Zera ao sair, entrar ou mudar de lista.
let shoppingAccessCache;

/**
 * Pode usar a lista de compras? Premium, ou membro (mesmo Básico) da lista de alguém
 * com Premium. Só decide o que mostrar: a API confere tudo de novo em cada chamada.
 */
async function fetchShoppingAccess(plan) {
  if (!isLoggedIn()) return { canUse: false, role: null, sharing: null };
  if (shoppingAccessCache !== undefined) return shoppingAccessCache;
  try {
    const sharing = await api.getShoppingSharing();
    shoppingAccessCache = { canUse: Boolean(sharing.canUse), role: sharing.role, sharing };
  } catch {
    return { canUse: isPremium(plan), role: 'OWNER', sharing: null };
  }
  return shoppingAccessCache;
}

/** Dos ids informados, quais estão nas favoritas de quem está logado. Erro → nenhum. */
async function fetchFavoriteIds(ids) {
  if (!isLoggedIn() || ids.length === 0) return new Set();
  try {
    const { favoriteIds } = await api.checkFavorites(ids);
    return new Set(favoriteIds);
  } catch {
    return new Set();
  }
}

function setFavoriteButtonState(button, isFavorite) {
  button.classList.toggle('is-favorite', isFavorite);
  button.setAttribute('aria-pressed', String(isFavorite));
  const label = isFavorite ? 'Remover das favoritas' : 'Favoritar';
  button.setAttribute('aria-label', label);
  button.title = label;
  const text = button.querySelector('[data-fav-label]');
  if (text) text.textContent = isFavorite ? 'Favorita' : 'Favoritar';
}

/**
 * Liga os corações (`[data-fav]`) de um trecho da página. Atualiza na hora e desfaz
 * se a API recusar. `onChange(id, isFavorite)` é avisado depois que a API confirma.
 */
function bindFavoriteButtons(root, favorites, onChange) {
  root.querySelectorAll('[data-fav]').forEach((button) => {
    setFavoriteButtonState(button, favorites.has(button.dataset.fav));
    button.addEventListener('click', async (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (!isLoggedIn()) {
        toast('Entre na sua conta para guardar receitas favoritas.', 'info');
        navigate('/login');
        return;
      }
      const id = button.dataset.fav;
      const willBeFavorite = !favorites.has(id);
      setFavoriteButtonState(button, willBeFavorite);
      button.disabled = true;
      try {
        if (willBeFavorite) {
          await api.addFavorite(id);
          favorites.add(id);
          toast('Guardada nas suas favoritas.', 'success');
        } else {
          await api.removeFavorite(id);
          favorites.delete(id);
        }
        onChange?.(id, willBeFavorite);
      } catch (error) {
        setFavoriteButtonState(button, !willBeFavorite);
        toast(messageFromError(error), 'error');
      } finally {
        button.disabled = false;
      }
    });
  });
}

/**
 * Dos ids informados, quais receitas são da pessoa logada (a API só responde sobre as
 * dela). Serve apenas para mostrar ou esconder botões: quem decide é o servidor, em
 * cada escrita. Se a consulta falhar, nenhuma conta como dela (falha segura).
 */
async function fetchOwnedIds(ids) {
  if (!isLoggedIn() || ids.length === 0) return new Set();
  try {
    const { ownedIds } = await api.recipeOwnership(ids);
    return new Set(ownedIds);
  } catch {
    return new Set();
  }
}

function formatDate(value) {
  return value ? new Date(value).toLocaleDateString('pt-BR') : '';
}

function initials(name) {
  const parts = String(name || '?').trim().split(/\s+/);
  const letters = parts.length > 1 ? parts[0][0] + parts[parts.length - 1][0] : parts[0].slice(0, 1);
  return letters.toUpperCase();
}

function firstName(name) {
  return String(name || '').trim().split(/\s+/)[0] || '';
}

/**
 * Endereço da foto. `thumb`: a miniatura (cartões e listas), bem mais leve. A API já põe
 * a versão no endereço (`?v=`); a versão local só serve para fotos antigas, sem versão.
 */
function imageSrc(recipe, { thumb = false } = {}) {
  const path = (thumb && recipe.thumbnailUrl) || recipe.mainImageUrl;
  if (!path) return null;
  const version = imageVersions.get(recipe.id);
  const busted = version && !/[?&]v=/.test(path) ? `${path}${path.includes('?') ? '&' : '?'}v=${version}` : path;
  return `${getBaseUrl()}${busted}`;
}

function badgesHtml(badges = []) {
  return badges.length
    ? `<div class="badges">${badges.map((b) => `<span class="badge">${escapeHtml(b)}</span>`).join('')}</div>`
    : '';
}

function emptyStateHtml({ iconName = 'search', title, text = '', action = '' }) {
  return `
    <div class="empty">
      <div class="empty__icon">${icon(iconName, { size: 30 })}</div>
      <h2>${escapeHtml(title)}</h2>
      ${text ? `<p>${escapeHtml(text)}</p>` : ''}
      ${action}
    </div>
  `;
}

function passwordFieldHtml({ id, label, autocomplete, minlength = true, hint = '', extra = '' }) {
  return `
    <div class="field">
      <label for="${id}">${label}</label>
      <div class="input-group">
        <input id="${id}" type="password" ${minlength ? 'minlength="8"' : ''} maxlength="128" required autocomplete="${autocomplete}" aria-describedby="${id}-error" />
        <button type="button" class="input-group__btn" data-toggle-password="${id}" aria-label="Mostrar senha">${icon('eye', { size: 18 })}</button>
      </div>
      ${extra}
      ${hint ? `<span class="hint">${hint}</span>` : ''}
      <span class="field__error" id="${id}-error" aria-live="polite"></span>
    </div>
  `;
}

/** Remove elementos "flutuantes" de uma página (ex.: barra de seleção) ao navegar. */
function clearPortals() {
  document.querySelectorAll('[data-portal]').forEach((el) => el.remove());
}

// ---------- casca: topo, menu da conta e barra inferior ----------

function currentPath() {
  return (location.hash.replace(/^#/, '') || '/recipes').split('?')[0];
}

function renderChrome() {
  const path = currentPath();
  const loggedIn = isLoggedIn();
  const is = (test) => (test ? 'is-active' : '');
  const onList = path === '/recipes' || path === '/';
  const onNew = path === '/recipes/new';
  // Favoritas fica dentro do Perfil (aba própria): na barra do celular, o Perfil acende.
  const onProfile = path === '/profile' || path.startsWith('/profile/');
  const onSocial = path === '/social' || path.startsWith('/social/');
  const onNotifications = path === '/notificacoes';
  const onProducts = path === '/produtos' || path.startsWith('/produtos/');

  document.getElementById('brand-mark').innerHTML = icon('chef', { size: 20 });
  renderConsentBanner();
  document.getElementById('theme-toggle').innerHTML = icon(currentTheme() === 'dark' ? 'sun' : 'moon');

  document.getElementById('nav').innerHTML = `
    <a class="nav__link ${is(onList)}" href="#/recipes">${icon('book', { size: 18 })}Receitas</a>
    <a class="nav__link ${is(onProducts)}" href="#/produtos">${icon('appliance', { size: 18 })}Produtos</a>
    ${loggedIn ? `<a class="nav__link ${is(onSocial)}" href="#/social">${icon('users', { size: 18 })}Social</a>` : ''}
    ${loggedIn ? `<a class="nav__link ${is(onNew)}" href="#/recipes/new">${icon('plus', { size: 18 })}Nova receita</a>` : ''}
  `;

  const slot = document.getElementById('account-slot');
  if (loggedIn) {
    const name = currentUser?.name || '';
    const premium = isPremium(planCache);
    slot.innerHTML = `
      <div class="account">
        ${bellHtml(onNotifications)}
        <button id="account-btn" class="avatar ${premium ? 'avatar--premium' : ''}" type="button" aria-haspopup="menu" aria-expanded="false" aria-label="Abrir menu da conta">${escapeHtml(initials(name))}</button>
        <div id="account-menu" class="menu" role="menu" hidden>
          <div class="menu__header">
            <div class="menu__name">${escapeHtml(name || 'Minha conta')}</div>
            ${currentUser?.username ? `<div class="menu__email">@${escapeHtml(currentUser.username)}</div>` : ''}
            <div class="menu__email">${escapeHtml(currentUser?.email || '')}</div>
          </div>
          <a class="menu__item" role="menuitem" href="#/profile">${icon('user', { size: 18 })}Meu perfil</a>
          <a class="menu__item" role="menuitem" href="#/profile/recipes">${icon('book', { size: 18 })}Minhas receitas</a>
          <a class="menu__item" role="menuitem" href="#/profile/favorites">${icon('heart', { size: 18 })}Favoritas</a>
          <a class="menu__item" role="menuitem" href="#/produtos">${icon('appliance', { size: 18 })}Eletrodomésticos e utensílios</a>
          <a class="menu__item" role="menuitem" href="#/profile/meal-prep">${icon('lunchbox', { size: 18 })}Marmitas da semana</a>
          <a class="menu__item" role="menuitem" href="#/profile/shopping">${icon('cart', { size: 18 })}Lista de compras</a>
          <a class="menu__item" role="menuitem" href="#/social">${icon('users', { size: 18 })}Social</a>
          <a class="menu__item" role="menuitem" href="#/notificacoes">${icon('bell', { size: 18 })}Avisos</a>
          <a class="menu__item" role="menuitem" href="#/recipes/new">${icon('plus', { size: 18 })}Nova receita</a>
          <button id="logout-btn" class="menu__item menu__item--danger" role="menuitem" type="button">${icon('logout', { size: 18 })}Sair</button>
        </div>
      </div>
    `;
    const button = document.getElementById('account-btn');
    const menu = document.getElementById('account-menu');
    const setOpen = (open) => {
      menu.hidden = !open;
      button.setAttribute('aria-expanded', String(open));
    };
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      setOpen(menu.hidden);
    });
    menu.addEventListener('click', () => setOpen(false));
    document.getElementById('logout-btn').addEventListener('click', logout);
    unbindBell?.();
    unbindBell = bindBell();
  } else {
    slot.innerHTML = `
      <div class="actions">
        <a class="btn btn--ghost btn--sm" href="#/login">Entrar</a>
        <a class="btn btn--primary btn--sm hide-xs" href="#/signup">Criar conta</a>
      </div>
    `;
  }

  document.getElementById('tabbar').innerHTML = loggedIn
    ? `
      <a class="tabbar__item ${is(onList)}" href="#/recipes">${icon('book', { size: 22 })}Receitas</a>
      <a class="tabbar__item ${is(onSocial)}" href="#/social">${icon('users', { size: 22 })}Social</a>
      <a class="tabbar__item tabbar__item--cta ${is(onNew)}" href="#/recipes/new"><span class="tabbar__bubble">${icon('plus', { size: 22 })}</span>Nova</a>
      <a class="tabbar__item ${is(onProducts)}" href="#/produtos">${icon('appliance', { size: 22 })}Produtos</a>
      <a class="tabbar__item ${is(onProfile)}" href="#/profile">${icon('user', { size: 22 })}Perfil</a>
    `
    : `
      <a class="tabbar__item ${is(onList)}" href="#/recipes">${icon('book', { size: 22 })}Receitas</a>
      <a class="tabbar__item ${is(onProducts)}" href="#/produtos">${icon('appliance', { size: 22 })}Produtos</a>
      <a class="tabbar__item ${is(path === '/login')}" href="#/login">${icon('user', { size: 22 })}Entrar</a>
    `;
}

document.addEventListener('click', () => {
  const menu = document.getElementById('account-menu');
  if (menu && !menu.hidden) {
    menu.hidden = true;
    document.getElementById('account-btn')?.setAttribute('aria-expanded', 'false');
  }
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    const menu = document.getElementById('account-menu');
    if (menu && !menu.hidden) {
      menu.hidden = true;
      document.getElementById('account-btn')?.focus();
    }
  }
});

// ---------- roteador ----------

/** Bolinha do sino: confere ao navegar, no máximo a cada 15 s. */
let unbindBell = null;
let lastUnreadCheck = 0;
function maybeRefreshUnread() {
  if (!isLoggedIn() || Date.now() - lastUnreadCheck < 15_000) return;
  lastUnreadCheck = Date.now();
  refreshUnread();
}
startUnreadPolling(isLoggedIn);

async function renderNotifications(navId) {
  if (!requireAuthOrRedirect()) return;
  app.classList.add('page--narrow');
  await renderNotificationsPage(app, { isStale: () => isStaleNav(navId), relativeTime });
}

/** O que as telas de produtos (products.js) usam do app.js. */
function productCtx() {
  return {
    app,
    isStale: isStaleNav,
    isLoggedIn,
    requireAuthOrRedirect,
    navigate,
    router,
    fetchPlan,
    isPremium,
    fetchShoppingAccess,
    availableTrial,
    copyText,
    emptyStateHtml,
    sectionHead,
    followButtonHtml,
    bindFollowButtons,
    avatarContent,
    officialMarkHtml,
    infiniteScroll,
    mountBackToTop,
  };
}

async function router() {
  const navId = ++currentNavId;

  clearPortals();
  selectionMode = false;
  selectedRecipeIds.clear();
  renderChrome();

  const [hash, queryString = ''] = (location.hash.replace(/^#/, '') || '/recipes').split('?');
  const parts = hash.split('/').filter(Boolean);
  const query = new URLSearchParams(queryString);

  app.className = 'page';
  app.innerHTML = '';
  window.scrollTo({ top: 0 });
  maybeRefreshUnread();

  try {
    if (parts.length === 0 || (parts[0] === 'recipes' && parts.length === 1)) {
      return await renderRecipeList(navId);
    }
    if (parts[0] === 'login') return renderLogin();
    if (parts[0] === 'signup') return renderSignup();
    if (parts[0] === 'verify') return renderVerify();
    if (parts[0] === 'forgot') return renderForgot();
    if (parts[0] === 'terms' || parts[0] === 'privacy') return await renderLegalPage(parts[0], navId);
    if (parts[0] === 'reset-password') return renderResetPassword(query);
    if (parts[0] === 'profile') return await renderProfile(navId, parts[1] || 'account', parts[2] || null);
    if (parts[0] === 'social' && parts[1] === 'users' && parts[2]) return await renderSocialProfile(parts[2], navId, parts[3] === 'analises' ? 'products' : 'recipes');
    if (parts[0] === 'social') return await renderSocial(navId, parts[1] || 'feed');
    if (parts[0] === 'notificacoes') return await renderNotifications(navId);
    if (parts[0] === 'produtos' && parts.length === 1) return await renderProductList(productCtx(), navId);
    if (parts[0] === 'produtos' && parts[1] === 'nova') return await renderProductForm(productCtx(), null, navId);
    if (parts[0] === 'produtos' && parts[2] === 'editar') return await renderProductForm(productCtx(), parts[1], navId);
    if (parts[0] === 'produtos' && parts.length === 2) return await renderProductDetail(productCtx(), parts[1], navId);
    if (parts[0] === 'premium' && parts[1] === 'retorno') return await renderSubscriptionReturn(navId);
    if (parts[0] === 'lista' && parts[1] === 'convite') return await renderShoppingInvite(parts[2], navId);
    if (parts[0] === 'p' && parts.length === 2) return await renderPartnerLink(parts[1], navId);
    if (parts[0] === 'daily-recipe' && parts[1] === 'feedback') return renderEmailFeedback(query);
    if (parts[0] === 'daily-recipe' && parts[1] === 'unsubscribe') return renderEmailUnsubscribe(query);
    if (parts[0] === 'recipes' && parts[1] === 'new') return await renderRecipeForm(null, navId);
    if (parts[0] === 'recipes' && parts[2] === 'edit') return await renderRecipeForm(parts[1], navId);
    if (parts[0] === 'recipes' && parts.length === 2) return await renderRecipeDetail(parts[1], navId);

    app.innerHTML = emptyStateHtml({
      iconName: 'alert',
      title: 'Página não encontrada',
      text: 'O endereço pode estar errado ou a página mudou de lugar.',
      action: `<a class="btn btn--primary" href="#/recipes">Ver receitas</a>`,
    });
  } catch (error) {
    if (isStaleNav(navId)) return;
    app.innerHTML = emptyStateHtml({
      iconName: 'alert',
      title: 'Não deu para carregar',
      text: messageFromError(error),
      action: `<button id="retry-btn" class="btn btn--primary" type="button">Tentar de novo</button>`,
    });
    document.getElementById('retry-btn').addEventListener('click', router);
  }
}

// ---------- posição de rolagem ao voltar ----------

// A tela é montada de novo a cada navegação, então o navegador não consegue devolver a
// posição sozinho: guardamos a rolagem de cada entrada do histórico (pela profundidade,
// que é única entre as entradas vivas) e restauramos ao voltar/avançar.
history.scrollRestoration = 'manual';
const scrollMemory = new Map(); // navDepth -> { hash, y }
let restoringScroll = false;
let scrollSaveQueued = false;

window.addEventListener(
  'scroll',
  () => {
    if (restoringScroll || scrollSaveQueued) return;
    scrollSaveQueued = true;
    requestAnimationFrame(() => {
      scrollSaveQueued = false;
      if (!restoringScroll) scrollMemory.set(navDepth, { hash: location.hash, y: window.scrollY });
    });
  },
  { passive: true },
);

const waitUntil = (check, timeout) =>
  new Promise((resolve) => {
    const end = Date.now() + timeout;
    const tick = () => {
      if (check()) resolve(true);
      else if (Date.now() > end) resolve(false);
      else setTimeout(tick, 60);
    };
    tick();
  });

/**
 * Rola até `y`. Se a página ainda é curta (lista com rolagem infinita que só trouxe a
 * primeira página), desce até o fim para a lista carregar mais e tenta de novo, até chegar
 * ou a lista acabar.
 * - Rede lenta: enquanto a lista mostra "Carregando mais…", continua esperando (no celular
 *   cada página pode levar alguns segundos).
 * - Para se a pessoa sair da tela ou mexer na rolagem por conta própria.
 */
async function restoreScroll(navId, y) {
  let interrupted = false;
  const interrupt = () => {
    interrupted = true;
  };
  const userEvents = ['wheel', 'touchstart', 'keydown', 'mousedown'];
  userEvents.forEach((name) => window.addEventListener(name, interrupt, { passive: true }));
  const stop = () => interrupted || isStaleNav(navId);
  const pageHeight = () => document.documentElement.scrollHeight;
  const deadline = Date.now() + 30000;
  try {
    while (!stop() && Date.now() < deadline) {
      if (pageHeight() - window.innerHeight >= y) break;
      window.scrollTo(0, pageHeight() - window.innerHeight);
      const height = pageHeight();
      const waitStart = Date.now();
      const grew = await waitUntil(
        () =>
          stop() ||
          pageHeight() > height ||
          // Sem carregamento em andamento depois de um tempo: a lista acabou ou deu erro.
          (Date.now() - waitStart > 1500 && !app.querySelector('.infinite__loading')) ||
          Date.now() > deadline,
        31000,
      );
      if (!grew || pageHeight() <= height) break; // fica o mais perto possível
    }
    if (!stop()) window.scrollTo(0, Math.min(y, pageHeight() - window.innerHeight));
  } finally {
    userEvents.forEach((name) => window.removeEventListener(name, interrupt));
  }
}

window.addEventListener('hashchange', async () => {
  const state = history.state;
  let restoreY = null;
  if (state && typeof state.d === 'number') {
    // Voltar/avançar para uma entrada que já visitamos: retoma a profundidade dela.
    navDepth = state.d;
    const saved = scrollMemory.get(navDepth);
    // A lista de receitas da página inicial já restaura a posição por conta própria.
    const home = currentPath() === '/recipes' || currentPath() === '/';
    if (saved && saved.hash === location.hash && saved.y > 0 && !home) restoreY = saved.y;
  } else {
    // Navegação nova (clique num link ou location.hash=): marca a entrada.
    navDepth += 1;
    history.replaceState({ d: navDepth }, '');
  }

  if (restoreY === null) {
    router();
    return;
  }
  // Enquanto restaura, a rolagem não é gravada (o "voltar ao topo" do roteador e os
  // pulos intermediários apagariam a posição guardada).
  restoringScroll = true;
  try {
    const rendering = router();
    const navId = currentNavId;
    await rendering;
    await restoreScroll(navId, restoreY);
  } finally {
    restoringScroll = false;
  }
});

/**
 * Volta uma tela. Usa o voltar nativo quando há histórico do app (assim o botão "Voltar"
 * do app e o do celular ficam consistentes e não criam telas repetidas). Se a pessoa caiu
 * direto aqui (link compartilhado, nova aba), navega para o destino padrão.
 */
function goBack(fallbackHash = '/recipes') {
  if (navDepth > 0) history.back();
  else navigate(fallbackHash);
}

// Um único tratador para todos os botões "Voltar" do app (a classe .back-link). O href
// continua lá como destino padrão e para abrir em nova aba.
document.addEventListener('click', (event) => {
  const link = event.target.closest('a.back-link');
  if (!link || event.defaultPrevented || event.metaKey || event.ctrlKey || event.button === 1) {
    return;
  }
  event.preventDefault();
  goBack((link.getAttribute('href') || '#/recipes').replace(/^#/, ''));
});

window.addEventListener('auth:expired', () => {
  clearSession();
  toast('Sua sessão expirou. Entre novamente.', 'error');
  navigate('/login');
});

// ---------- lista de receitas ----------

function skeletonGridHtml(count = 6) {
  return `<div class="recipe-grid" aria-hidden="true">${Array.from({ length: count })
    .map(
      () => `
        <div class="recipe-card skeleton-card">
          <div class="recipe-card__media skeleton"></div>
          <div class="recipe-card__body">
            <div class="skeleton skeleton-line skeleton-line--title"></div>
            <div class="skeleton skeleton-line skeleton-line--mid"></div>
            <div class="skeleton skeleton-line skeleton-line--short"></div>
          </div>
        </div>
      `,
    )
    .join('')}</div>`;
}

function recipeCardHtml(recipe, owned, { showOwnBadge = true } = {}) {
  const image = imageSrc(recipe, { thumb: true });
  const selected = selectedRecipeIds.has(recipe.id);
  const isOwn = owned.has(recipe.id);
  const locked = selectionMode && !isOwn;
  // O coração fica fora do <a> (botão dentro de link é HTML inválido e confunde leitores de tela).
  return `
    <div class="recipe-card-wrap">
    ${selectionMode ? '' : `<button type="button" class="fav-btn" data-fav="${escapeHtml(recipe.id)}" aria-pressed="false" aria-label="Favoritar">${icon('heart', { size: 18 })}</button>`}
    <a class="recipe-card ${selected ? 'is-selected' : ''} ${locked ? 'is-locked' : ''}" href="#/recipes/${escapeHtml(recipe.id)}" data-id="${escapeHtml(recipe.id)}" ${locked ? 'aria-disabled="true" title="Só quem criou pode excluir"' : ''}>
      ${selectionMode && isOwn ? `
        <label class="recipe-card__select" title="Selecionar">
          <input type="checkbox" class="card-select" value="${escapeHtml(recipe.id)}" ${selected ? 'checked' : ''} aria-label="Selecionar ${escapeHtml(recipe.title)}" />
        </label>
      ` : ''}
      <div class="recipe-card__media">
        ${image
          ? `<img src="${escapeHtml(image)}" alt="" loading="lazy" />`
          : recipe.official
            ? `<div class="placeholder-art placeholder-art--brand">
              <span class="brand-seal">
                ${icon('chef', { size: 40 })}
                <span class="brand-seal__text"><small>Receita exclusiva</small><strong>Sim, Chef!</strong></span>
              </span>
            </div>`
            : `<div class="placeholder-art">${icon('chef', { size: 40 })}</div>`}
        ${primaryCategory(recipe) ? `<span class="recipe-card__category">${escapeHtml(primaryCategory(recipe))}</span>` : ''}
        ${isOwn && showOwnBadge ? `<span class="recipe-card__own">${icon('user', { size: 13 })}Sua receita</span>` : ''}
        ${recipe.role === 'COLLABORATOR' ? `<span class="recipe-card__own">${icon('users', { size: 13 })}Parceria</span>` : ''}
        ${recipe.video ? `<span class="recipe-card__video" title="Tem vídeo">${icon('play', { size: 12 })}<span class="sr-only">Tem vídeo</span></span>` : ''}
      </div>
      <div class="recipe-card__body">
        <h3 class="recipe-card__title">${escapeHtml(recipe.title)}</h3>
        ${recipe.subtitle ? `<p class="recipe-card__subtitle">${escapeHtml(recipe.subtitle)}</p>` : ''}
        ${badgesHtml((recipe.badges || []).slice(0, 3))}
        ${ingredientMatchHtml(recipe)}
        <div class="recipe-card__meta">
          <span class="meta-item">${icon('clock', { size: 16 })}${Number(recipe.prepTimeMinutes)} min</span>
          <span class="meta-item">${icon('users', { size: 16 })}${Number(recipe.servings)} ${Number(recipe.servings) === 1 ? 'porção' : 'porções'}</span>
        </div>
      </div>
    </a>
    </div>
  `;
}

/**
 * "2 de 3 ingredientes · falta cebola": só aparece quando a busca é por ingredientes.
 * Com o armazém: "Usa 3 do que você tem" (sem listar o que falta do armazém, que costuma
 * ter muito mais coisa do que uma receita usa).
 */
function ingredientMatchHtml(recipe) {
  if (!Array.isArray(recipe.matchedIngredients)) return '';
  if (lastSearch.ingredients.length === 0 && !lastSearch.pantry) return '';
  const matched = recipe.matchedIngredients;
  const missing = lastSearch.ingredients.filter((term) => !matched.includes(term));
  const missingHtml = missing.length ? `<span class="match-info__missing">· falta ${missing.map(escapeHtml).join(', ')}</span>` : '';

  if (lastSearch.pantry) {
    const shown = matched.slice(0, 4);
    const more = matched.length - shown.length;
    return `
      <div class="match-info">
        <span class="match-info__count">${icon('pantry', { size: 14 })}Usa ${matched.length} do que você tem</span>
        <span class="match-info__terms">
          ${shown.map((term) => `<span class="match-info__have">${escapeHtml(term)}</span>`).join(', ')}${more > 0 ? ` e mais ${more}` : ''}
          ${missingHtml}
        </span>
      </div>
    `;
  }

  const all = missing.length === 0;
  return `
    <div class="match-info ${all ? 'match-info--all' : ''}">
      <span class="match-info__count">${icon(all ? 'check' : 'list', { size: 14 })}${matched.length} de ${lastSearch.ingredients.length}</span>
      <span class="match-info__terms">
        ${matched.map((term) => `<span class="match-info__have">${escapeHtml(term)}</span>`).join(', ')}
        ${missingHtml}
      </span>
    </div>
  `;
}

function ingredientTagsHtml() {
  return lastSearch.ingredients
    .map(
      (term, index) => `
        <span class="tag">${escapeHtml(term)}<button type="button" class="tag__remove" data-remove-tag="${index}" aria-label="Remover ${escapeHtml(term)}">${icon('x', { size: 12 })}</button></span>
      `,
    )
    .join('');
}

function paginationHtml(page, totalPages) {
  if (totalPages <= 1) return '';
  const pages = new Set([1, totalPages, page - 1, page, page + 1]);
  const list = [...pages].filter((p) => p >= 1 && p <= totalPages).sort((a, b) => a - b);
  let html = `<button class="page-btn" data-page="${page - 1}" ${page <= 1 ? 'disabled' : ''} aria-label="Página anterior">${icon('chevronLeft', { size: 18 })}</button>`;
  list.forEach((p, index) => {
    if (index > 0 && p - list[index - 1] > 1) html += '<span class="page-gap">…</span>';
    html += `<button class="page-btn ${p === page ? 'is-current' : ''}" data-page="${p}" ${p === page ? 'aria-current="page"' : ''}>${p}</button>`;
  });
  html += `<button class="page-btn" data-page="${page + 1}" ${page >= totalPages ? 'disabled' : ''} aria-label="Próxima página">${icon('chevronRight', { size: 18 })}</button>`;
  return `<nav class="pagination" aria-label="Paginação">${html}</nav>`;
}

/** Palavra como a API compara: minúscula, sem acento e sem pontuação. */
const foldWord = (word) => word.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * O texto que a pessoa digitou, com as palavras trocadas pelo corretor da API
 * ("Panqeuca banana" → "panqueca banana"). O resto fica como foi digitado.
 */
function correctedQueryText(query, corrections) {
  const byWord = new Map(corrections.map((item) => [item.from, item.to]));
  return query
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => byWord.get(foldWord(word)) ?? word)
    .join(' ');
}

/**
 * "Mostrando resultados para panqueca banana" + "Buscar exatamente" (como o Google):
 * quem digitou errado já vê as receitas, e se o corretor errou, um toque busca o que
 * foi digitado, sem correção.
 */
function correctionsHtml(result) {
  const list = result.corrections || [];
  if (!list.length || !lastSearch.q) return '';
  return `
    <div class="search-correction" role="status">
      ${icon('sparkles', { size: 16 })}
      <p>
        Mostrando resultados para <strong>${escapeHtml(correctedQueryText(lastSearch.q, list))}</strong>.
        <button type="button" class="link-btn" id="search-exact-btn">Buscar exatamente “${escapeHtml(lastSearch.q)}”</button>
      </p>
    </div>`;
}

/** Explica a ordem da vitrine (e deixa embaralhar de novo). Busca por ingredientes ou texto tem ordem própria. */
function discoveryBarHtml(result) {
  if (lastSearch.ingredients.length || lastSearch.q || (lastSearch.pantry && result.pantry?.items) || result.total < 2) return '';
  const taste = result.personalization?.taste;
  const canUseProfile = isLoggedIn() && !lastSearch.personalize;
  return `
    <div class="discovery-bar">
      <span class="discovery-bar__text">${icon('sparkles', { size: 16 })}${
        taste
          ? 'Ordem pensada no que você curte, com surpresas no meio.'
          : 'Ordem surpresa: a cada visita, receitas diferentes primeiro.'
      }</span>
      <span class="discovery-bar__actions">
        ${canUseProfile ? `<button type="button" id="use-profile-btn" class="btn btn--ghost btn--sm">Usar meu perfil</button>` : ''}
        <button type="button" id="shuffle-btn" class="btn btn--soft btn--sm">${icon('refresh', { size: 16 })}Embaralhar</button>
      </span>
    </div>
  `;
}

/** Armazém ligado mas vazio: a busca segue normal, e o aviso leva até o armazém. */
function pantryNoticeHtml(result) {
  if (!lastSearch.pantry || !result.pantry || result.pantry.items > 0) return '';
  return `
    <div class="search-correction" role="status">
      ${icon('pantry', { size: 16 })}
      <p>Seu armazém está vazio. <a href="#/profile/armazem">Adicione o que você tem em casa</a> para ver as receitas que usam esses itens.</p>
    </div>`;
}

// ---------- top 10 da semana (público) ----------

const WEEKLY_TOP_CACHE_MS = 5 * 60 * 1000;
let weeklyTopCache = null;

/** A API já guarda por 5 min; aqui evita repetir a chamada ao voltar para a home. */
async function fetchWeeklyTop() {
  if (weeklyTopCache && Date.now() - weeklyTopCache.at < WEEKLY_TOP_CACHE_MS) return weeklyTopCache.data;
  const data = await api.getWeeklyTop();
  weeklyTopCache = { at: Date.now(), data };
  return data;
}

/** Só aparece na home "limpa": com busca ou filtro, a pessoa quer outra coisa. */
const hasHomeCriteria = () =>
  Boolean(lastSearch.q || lastSearch.ingredients.length || lastSearch.pantry || lastSearch.diets.length || lastSearch.categories.length);

function weeklyTopHtml(data) {
  return `
    <div class="weekly-top__head">
      <h2>${icon('star', { size: 20 })}Top 10 da semana</h2>
      <p>As receitas mais bem avaliadas nos últimos ${Number(data.days) || 7} dias.</p>
    </div>
    <ol class="top-strip">
      ${data.items
        .map((recipe) => {
          const image = imageSrc(recipe);
          const category = recipe.categories?.[0];
          return `
            <li>
              <a class="top-card" href="#/recipes/${escapeHtml(recipe.id)}" aria-label="${Number(recipe.rank)}º lugar: ${escapeHtml(recipe.title)}, ${Number(recipe.likes)} ${Number(recipe.likes) === 1 ? 'voto' : 'votos'} Gostei na semana">
                <span class="top-card__media">
                  ${image ? `<img src="${escapeHtml(image)}" alt="" loading="lazy" />` : `<span class="top-card__placeholder">${icon('chef', { size: 34 })}</span>`}
                  <span class="top-card__rank" aria-hidden="true">${Number(recipe.rank)}</span>
                </span>
                <span class="top-card__body">
                  <span class="top-card__title">${escapeHtml(recipe.title)}</span>
                  <span class="top-card__meta" aria-hidden="true">${icon('thumbsUp', { size: 14 })}${Number(recipe.likes)}${category ? ` · ${escapeHtml(category)}` : ''}</span>
                </span>
              </a>
            </li>`;
        })
        .join('')}
    </ol>`;
}

async function loadWeeklyTop(navId) {
  const section = document.getElementById('weekly-top');
  if (!section) return;
  let data;
  try {
    data = await fetchWeeklyTop();
  } catch {
    return; // sem o ranking agora: a home segue normal
  }
  if (isStaleNav(navId) || !data?.items?.length) return;
  section.innerHTML = weeklyTopHtml(data);
  section.dataset.ready = 'true';
  section.hidden = hasHomeCriteria();
}

async function renderRecipeList(navId = currentNavId) {
  const loggedIn = isLoggedIn();
  // O armazém é da conta: sem login, a busca não usa.
  if (!loggedIn) lastSearch.pantry = false;
  const greeting = currentUser?.name ? `Olá, ${escapeHtml(firstName(currentUser.name))}!` : 'Bem-vindo à cozinha';

  app.innerHTML = `
    <section class="hero">
      <span class="eyebrow">${icon('sparkles', { size: 16 })}${greeting}</span>
      <h1>O que vamos cozinhar hoje?</h1>
      <p>Busque pelo nome ou diga o que tem em casa: mostramos primeiro as receitas que usam mais dos seus ingredientes.</p>
      <form id="search-form" class="search" role="search">
        <div class="search__field">
          ${icon('search', { size: 18 })}
          <input id="search-q" type="search" placeholder="Buscar receitas (ex.: panqueca banana)" value="${escapeHtml(lastSearch.q)}" aria-label="Buscar receitas pelo nome ou pela descrição" />
        </div>
        <div class="search__field search__field--tags">
          ${icon('list', { size: 18 })}
          <div class="tag-input" id="tag-input">
            <span id="ingredient-tags">${ingredientTagsHtml()}</span>
            <input id="search-ingredient" type="text" autocomplete="off" maxlength="50" placeholder="${lastSearch.ingredients.length ? 'Mais um…' : 'Ingredientes: frango, tomate…'}" aria-label="Ingredientes que você tem. Digite e aperte Enter ou vírgula" />
          </div>
        </div>
        <button type="submit" class="btn btn--primary">Buscar</button>
      </form>
      <div class="diet-filter" role="group" aria-label="Filtros">
        <button type="button" id="category-filter-btn" class="filter-button" aria-haspopup="dialog">${icon('sliders', { size: 16 })}<span>Categorias</span><span class="filter-button__count" hidden></span></button>
        ${loggedIn ? `<button type="button" id="pantry-filter-btn" class="diet-filter__chip diet-filter__chip--pantry" aria-pressed="${lastSearch.pantry}" title="Receitas que usam o que está no seu armazém">${icon('pantry', { size: 14 })}Meu armazém</button>` : ''}
        ${DIETS.map(
          (diet) => `<button type="button" class="diet-filter__chip" data-diet="${diet.key}" aria-pressed="${lastSearch.diets.includes(diet.key)}" title="${escapeHtml(diet.hint)}">${icon('check', { size: 14 })}${diet.plural}</button>`,
        ).join('')}
      </div>
    </section>
    <section id="weekly-top" class="weekly-top" aria-label="Top 10 da semana" hidden></section>
    <div id="results">
      <div class="toolbar"><span class="toolbar__info">Carregando receitas…</span></div>
      ${skeletonGridHtml()}
    </div>
  `;

  mountBackToTop();
  loadWeeklyTop(navId);
  const trackScroll = () => {
    if (!document.getElementById('results')) {
      window.removeEventListener('scroll', trackScroll);
      return;
    }
    // Só grava enquanto a home está na tela (a troca de rota rola para o topo depois).
    if (currentPath() === '/recipes' || currentPath() === '/') homeScroll.scrollY = window.scrollY;
  };
  window.addEventListener('scroll', trackScroll, { passive: true });

  const ingredientInput = document.getElementById('search-ingredient');

  function renderTags() {
    document.getElementById('ingredient-tags').innerHTML = ingredientTagsHtml();
    ingredientInput.placeholder = lastSearch.ingredients.length ? 'Mais um…' : 'Ingredientes: frango, tomate…';
  }

  /** Transforma o texto digitado em etiquetas. Devolve false se algo foi recusado. */
  function commitIngredientText() {
    const parts = ingredientInput.value.split(',').map((part) => part.trim().toLowerCase().replace(/\s+/g, ' ')).filter(Boolean);
    ingredientInput.value = '';
    for (const term of parts) {
      if (lastSearch.ingredients.includes(term)) continue;
      if (lastSearch.ingredients.length >= INGREDIENTS_MAX) {
        toast(`Use até ${INGREDIENTS_MAX} ingredientes por busca.`, 'error');
        return false;
      }
      if (term.length < 2 || !INGREDIENT_PATTERN.test(term)) {
        toast(`"${term}" não parece um ingrediente: use só letras (ex.: pão de queijo).`, 'error');
        return false;
      }
      lastSearch.ingredients.push(term);
    }
    renderTags();
    return true;
  }

  ingredientInput.addEventListener('keydown', (event) => {
    if ((event.key === 'Enter' && ingredientInput.value.trim()) || event.key === ',') {
      event.preventDefault();
      commitIngredientText();
    } else if (event.key === 'Backspace' && !ingredientInput.value && lastSearch.ingredients.length) {
      lastSearch.ingredients.pop();
      renderTags();
    }
  });
  // Colar "frango, tomate, cebola" já vira três etiquetas.
  ingredientInput.addEventListener('input', () => {
    if (ingredientInput.value.includes(',')) commitIngredientText();
  });
  document.getElementById('tag-input').addEventListener('click', (event) => {
    const remove = event.target.closest('[data-remove-tag]');
    if (remove) {
      lastSearch.ingredients.splice(Number(remove.dataset.removeTag), 1);
      renderTags();
    }
    ingredientInput.focus();
  });

  function syncDietChips() {
    document.querySelectorAll('[data-diet]').forEach((chip) =>
      chip.setAttribute('aria-pressed', String(lastSearch.diets.includes(chip.dataset.diet))),
    );
  }

  /**
   * Categorias: o botão abre um painel com as categorias agrupadas (category-filter.js).
   * A busca só roda ao aplicar; o botão mostra quantas estão marcadas.
   */
  let categoryList = [];
  function syncCategoryChips() {
    const button = document.getElementById('category-filter-btn');
    if (!button) return;
    const count = lastSearch.categories.length;
    const badge = button.querySelector('.filter-button__count');
    badge.hidden = count === 0;
    badge.textContent = String(count);
    button.classList.toggle('is-active', count > 0);
    button.setAttribute('aria-label', count ? `Categorias: ${count} ${count === 1 ? 'marcada' : 'marcadas'}` : 'Filtrar por categorias');
  }
  syncCategoryChips();
  loadCategories()
    .then((data) => {
      if (!isStaleNav(navId)) categoryList = data.items;
    })
    .catch(() => {
      // Sem a lista agora: o botão tenta de novo ao ser clicado.
    });

  document.getElementById('category-filter-btn').addEventListener('click', async (event) => {
    const button = event.currentTarget;
    if (!categoryList.length) {
      try {
        categoryList = (await loadCategories()).items;
      } catch (error) {
        toast(messageFromError(error), 'error');
        return;
      }
      if (isStaleNav(navId)) return;
    }
    const chosen = await openCategoryFilter({
      items: categoryList,
      selected: lastSearch.categories,
      // Prévia com os outros filtros da tela, para o número bater com o resultado.
      countFor: async (categories) =>
        (await api.searchRecipes({ ...lastSearch, categories, page: 1, limit: 1 })).total,
    });
    button.focus({ preventScroll: true });
    if (chosen === null || isStaleNav(navId)) return;
    const changed =
      chosen.length !== lastSearch.categories.length || chosen.some((key) => !lastSearch.categories.includes(key));
    if (!changed) return;
    lastSearch.categories = chosen;
    syncCategoryChips();
    lastSearch.page = 1;
    loadResults(currentNavId);
  });

  // Armazém: liga e desliga na hora, como a alimentação.
  function syncPantryChip() {
    document.getElementById('pantry-filter-btn')?.setAttribute('aria-pressed', String(lastSearch.pantry));
  }
  document.getElementById('pantry-filter-btn')?.addEventListener('click', () => {
    lastSearch.pantry = !lastSearch.pantry;
    syncPantryChip();
    lastSearch.page = 1;
    loadResults(currentNavId);
  });

  // Alimentação filtra na hora (não precisa apertar Buscar).
  document.querySelectorAll('[data-diet]').forEach((chip) =>
    chip.addEventListener('click', () => {
      const key = chip.dataset.diet;
      lastSearch.diets = lastSearch.diets.includes(key)
        ? lastSearch.diets.filter((item) => item !== key)
        : [...lastSearch.diets, key];
      syncDietChips();
      lastSearch.page = 1;
      loadResults(currentNavId);
    }),
  );

  document.getElementById('search-form').addEventListener('submit', (event) => {
    event.preventDefault();
    if (!commitIngredientText()) return;
    lastSearch.q = document.getElementById('search-q').value.trim();
    // Busca nova volta a usar o corretor.
    lastSearch.correct = true;
    lastSearch.page = 1;
    loadResults(currentNavId);
  });

  await loadResults(navId, { restore: true });

  /**
   * `restore`: se a busca é a mesma da última vez, traz de uma vez as receitas que já
   * estavam carregadas e volta à posição (voltar de uma receita, selecionar, excluir).
   */
  async function loadResults(forNav, { restore = false } = {}) {
    // Busca nova (filtro, texto, alimentação...) = ordem nova. Paginar, voltar de uma
    // receita e "Tentar de novo" mantêm a semente, para não repetir nem pular receita.
    const criteria = homeCriteriaKey();
    if (!restore && lastHomeCriteria !== null && criteria !== lastHomeCriteria) {
      lastSearch.seed = newDiscoverySeed();
    }
    lastHomeCriteria = criteria;
    const weeklyTop = document.getElementById('weekly-top');
    if (weeklyTop?.dataset.ready) weeklyTop.hidden = hasHomeCriteria();
    const key = homeSearchKey();
    const restoring = restore && homeScroll.key === key && homeScroll.loaded > 0;
    const pages = restoring ? Math.max(1, Math.min(Math.ceil(homeScroll.loaded / HOME_PAGE_SIZE), HOME_RESTORE_MAX / HOME_PAGE_SIZE)) : 1;
    const savedY = restoring ? homeScroll.scrollY : 0;
    let result;
    try {
      result = await api.searchRecipes({ ...lastSearch, page: 1, limit: pages * HOME_PAGE_SIZE });
    } catch (error) {
      if (isStaleNav(forNav)) return;
      // Ex.: muitas buscas seguidas (429) ou API fora do ar: avisa em vez de deixar a tela parada.
      document.getElementById('results').innerHTML = emptyStateHtml({
        iconName: 'alert',
        title: 'Não deu para buscar agora',
        text: error.status === 429 ? 'Muitas buscas em pouco tempo. Espere um minuto e tente de novo.' : messageFromError(error),
        action: '<button id="retry-search" class="btn btn--soft" type="button">Tentar de novo</button>',
      });
      document.getElementById('retry-search').addEventListener('click', () => loadResults(currentNavId));
      return;
    }
    if (isStaleNav(forNav)) return;
    const pageIds = result.items.map((recipe) => recipe.id);
    const owned = await fetchOwnedIds(pageIds);
    if (isStaleNav(forNav)) return;
    if (owned.size === 0 && selectionMode) {
      selectionMode = false;
      selectedRecipeIds.clear();
    }
    homeScroll.key = key;
    homeScroll.loaded = result.items.length;
    const results = document.getElementById('results');

    // Preferências do perfil aplicadas como filtro (Premium): aparecem e dá para tirar.
    const profileDiets = result.personalization?.diets || [];
    const filters = [
      lastSearch.q && { key: 'q', label: `“${lastSearch.q}”` },
      profileDiets.length && {
        key: 'profile-diets',
        label: `Suas preferências: ${DIETS.filter((diet) => profileDiets.includes(diet.key)).map((diet) => diet.label).join(', ')}`,
      },
      lastSearch.pantry && {
        key: 'pantry',
        label: result.pantry?.items ? `Meu armazém (${countText(result.pantry.items, 'item', 'itens')})` : 'Meu armazém',
      },
      ...lastSearch.ingredients.map((term, index) => ({ key: `ingredient:${index}`, label: term })),
      ...lastSearch.diets.map((key) => ({ key: `diet:${key}`, label: DIETS.find((diet) => diet.key === key)?.plural || key })),
      ...lastSearch.categories.map((key) => ({ key: `category:${key}`, label: categoryList.find((item) => item.key === key)?.label || key })),
    ].filter(Boolean);

    // Sem contador de receitas: com um acervo grande o número só ocupa espaço.
    const toolbar = !filters.length && owned.size === 0 ? '' : `
      <div class="toolbar">
        <div class="active-filters">
          ${filters
            .map((f) => `<button class="filter-chip" type="button" data-clear="${f.key}" aria-label="Remover filtro ${escapeHtml(f.label)}">${escapeHtml(f.label)}${icon('x', { size: 14 })}</button>`)
            .join('')}
        </div>
        ${owned.size > 0 ? `
          <button id="select-toggle" class="btn btn--sm ${selectionMode ? 'btn--soft' : ''}" type="button">
            ${icon(selectionMode ? 'x' : 'checkSquare', { size: 16 })}${selectionMode ? 'Cancelar seleção' : 'Selecionar'}
          </button>
        ` : ''}
      </div>
      ${discoveryBarHtml(result)}
      ${correctionsHtml(result)}
      ${pantryNoticeHtml(result)}
    `;

    if (result.items.length === 0) {
      results.innerHTML = toolbar + emptyStateHtml({
        iconName: filters.length ? 'search' : 'chef',
        title: filters.length ? 'Nada encontrado' : 'Nenhuma receita ainda',
        text: filters.length
          ? lastSearch.ingredients.length || (lastSearch.pantry && result.pantry?.items)
            ? 'Nenhuma receita usa esses ingredientes. Tente outros ou remova algum.'
            : lastSearch.diets.length || lastSearch.categories.length
              ? 'Nenhuma receita com essa combinação de filtros. Tente outra ou limpe os filtros.'
              : 'Tente outro nome ou limpe os filtros.'
          : 'Que tal cadastrar a primeira receita?',
        action: filters.length
          ? `<button id="clear-filters" class="btn btn--soft" type="button">Limpar filtros</button>`
          : loggedIn
            ? `<a class="btn btn--primary" href="#/recipes/new">${icon('plus', { size: 18 })}Criar receita</a>`
            : '',
      });
    } else {
      results.innerHTML = `${toolbar}<div class="recipe-grid" id="home-recipe-list"></div>`;
    }

    results.querySelectorAll('[data-clear]').forEach((chip) =>
      chip.addEventListener('click', () => {
        const key = chip.dataset.clear;
        if (key === 'q') {
          lastSearch.q = '';
          lastSearch.correct = true;
          document.getElementById('search-q').value = '';
        } else if (key === 'pantry') {
          lastSearch.pantry = false;
          syncPantryChip();
        } else if (key === 'profile-diets') {
          // Só nesta visita: o perfil continua salvo.
          lastSearch.personalize = false;
        } else if (key.startsWith('diet:')) {
          lastSearch.diets = lastSearch.diets.filter((item) => item !== key.slice(5));
          syncDietChips();
        } else if (key.startsWith('category:')) {
          lastSearch.categories = lastSearch.categories.filter((item) => item !== key.slice(9));
          syncCategoryChips();
        } else {
          lastSearch.ingredients.splice(Number(key.split(':')[1]), 1);
          renderTags();
        }
        lastSearch.page = 1;
        loadResults(currentNavId);
      }),
    );

    document.getElementById('search-exact-btn')?.addEventListener('click', () => {
      lastSearch.correct = false;
      lastSearch.page = 1;
      loadResults(currentNavId);
    });
    document.getElementById('shuffle-btn')?.addEventListener('click', () => {
      lastSearch.seed = newDiscoverySeed();
      lastSearch.page = 1;
      loadResults(currentNavId);
    });
    document.getElementById('use-profile-btn')?.addEventListener('click', () => {
      lastSearch.personalize = true;
      lastSearch.page = 1;
      loadResults(currentNavId);
    });

    document.getElementById('clear-filters')?.addEventListener('click', () => {
      lastSearch.q = '';
      lastSearch.correct = true;
      lastSearch.ingredients = [];
      lastSearch.pantry = false;
      lastSearch.diets = [];
      lastSearch.categories = [];
      lastSearch.page = 1;
      document.getElementById('search-q').value = '';
      renderTags();
      syncPantryChip();
      syncDietChips();
      syncCategoryChips();
      loadResults(currentNavId);
    });

    bindSelectToggle();
    updateSelectionBar();

    const list = document.getElementById('home-recipe-list');
    if (!list) return;

    // Cada lote busca as próprias favoritas e "é minha"; receita sua que só aparece
    // mais abaixo também libera o botão Selecionar.
    const renderBatch = async (items) => {
      const ids = items.map((recipe) => recipe.id);
      const [batchOwned, favorites] = await Promise.all([
        ids.every((id) => pageIds.includes(id)) ? owned : fetchOwnedIds(ids),
        fetchFavoriteIds(ids),
      ]);
      if (batchOwned.size > 0) ensureSelectToggle();
      return {
        html: items.map((recipe) => recipeCardHtml(recipe, batchOwned)).join(''),
        bind: (node) => {
          bindFavoriteButtons(node, favorites);
          if (selectionMode) bindSelection(node);
        },
      };
    };
    await appendBatch(list, result.items, renderBatch);
    if (isStaleNav(forNav)) return;
    if (restoring) window.scrollTo({ top: savedY });

    infiniteScroll({
      navId: forNav,
      list,
      firstPage: { ...result, page: pages, limit: HOME_PAGE_SIZE },
      loadPage: (page) => api.searchRecipes({ ...lastSearch, page, limit: HOME_PAGE_SIZE }),
      renderBatch,
      endText: filters.length ? 'Essas são todas as receitas desta busca.' : 'Você viu todas as receitas. Que tal embaralhar?',
      onLoaded: (count) => {
        if (homeScroll.key === key) homeScroll.loaded = count;
      },
    });
  }

  /** Recarrega mantendo o que já estava carregado e a posição na página. */
  function reloadInPlace() {
    homeScroll.scrollY = window.scrollY;
    loadResults(currentNavId, { restore: true });
  }

  function ensureSelectToggle() {
    if (document.getElementById('select-toggle')) return;
    document.querySelector('#results .toolbar')?.insertAdjacentHTML(
      'beforeend',
      `<button id="select-toggle" class="btn btn--sm" type="button">${icon('checkSquare', { size: 16 })}Selecionar</button>`,
    );
    bindSelectToggle();
  }

  function bindSelectToggle() {
    const toggle = document.getElementById('select-toggle');
    if (!toggle || toggle.dataset.bound) return;
    toggle.dataset.bound = 'true';
    toggle.addEventListener('click', () => {
      selectionMode = !selectionMode;
      if (!selectionMode) selectedRecipeIds.clear();
      reloadInPlace();
    });
  }

  function bindSelection(results) {
    results.querySelectorAll('.recipe-card').forEach((card) => {
      // No modo seleção, clicar no cartão marca/desmarca em vez de abrir a receita.
      card.addEventListener('click', (event) => {
        event.preventDefault();
        const id = card.dataset.id;
        const checkbox = card.querySelector('.card-select');
        if (!checkbox) return; // receita de outra pessoa: não pode ser selecionada
        if (event.target !== checkbox) checkbox.checked = !checkbox.checked;
        if (checkbox.checked) selectedRecipeIds.add(id);
        else selectedRecipeIds.delete(id);
        card.classList.toggle('is-selected', checkbox.checked);
        updateSelectionBar();
      });
    });
  }

  function updateSelectionBar() {
    let bar = document.getElementById('selection-bar');
    if (!selectionMode) {
      bar?.remove();
      return;
    }
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'selection-bar';
      bar.className = 'selection-bar';
      bar.dataset.portal = '';
      bar.innerHTML = `
        <span class="selection-bar__count" id="selected-count"></span>
        <button type="button" id="select-cancel" class="btn btn--ghost btn--sm">Cancelar</button>
        <button type="button" id="delete-selected-btn" class="btn btn--danger btn--sm">${icon('trash', { size: 16 })}Excluir</button>
      `;
      document.body.appendChild(bar);
      bar.querySelector('#select-cancel').addEventListener('click', () => {
        selectionMode = false;
        selectedRecipeIds.clear();
        reloadInPlace();
      });
      bar.querySelector('#delete-selected-btn').addEventListener('click', deleteSelected);
    }
    const count = selectedRecipeIds.size;
    bar.querySelector('#selected-count').textContent =
      count === 0 ? 'Toque nas suas receitas' : `${count} ${count === 1 ? 'selecionada' : 'selecionadas'}`;
    bar.querySelector('#delete-selected-btn').disabled = count === 0;
    requestAnimationFrame(() => bar.classList.add('is-visible'));
  }

  async function deleteSelected(event) {
    const ids = Array.from(selectedRecipeIds);
    if (ids.length === 0) return;
    const confirmed = await confirmDialog({
      title: `Excluir ${ids.length} ${ids.length === 1 ? 'receita' : 'receitas'}?`,
      message: 'Essa ação não pode ser desfeita.',
      confirmLabel: 'Excluir',
      danger: true,
    });
    if (!confirmed) return;

    await withBusy(event.currentTarget, async () => {
      try {
        const result = await api.deleteRecipes(ids);
        const deleted = result?.deletedIds?.length ?? ids.length;
        toast(`${deleted} ${deleted === 1 ? 'receita excluída' : 'receitas excluídas'}.`, 'success');
        selectionMode = false;
        selectedRecipeIds.clear();
        reloadInPlace();
      } catch (error) {
        toast(messageFromError(error), 'error');
      }
    });
  }
}

// ---------- detalhe da receita ----------

async function renderRecipeDetail(id, navId = currentNavId) {
  app.innerHTML = `
    <div class="skeleton skeleton-hero"></div>
    <div class="stats">${'<div class="skeleton skeleton-stat"></div>'.repeat(3)}</div>
  `;

  const [recipe, plan] = await Promise.all([api.getRecipe(id), fetchPlan()]);
  if (isStaleNav(navId)) return;
  const image = imageSrc(recipe);
  const n = recipe.nutritionalInfo;
  const loggedIn = isLoggedIn();
  // Lista de compras: Premium ou quem está na lista compartilhada de alguém Premium.
  const canShop = isPremium(plan) || (loggedIn && (await fetchShoppingAccess(plan)).canUse);
  if (isStaleNav(navId)) return;
  const baseServings = Number(recipe.servings) || 0;
  const scalable = baseServings > 0 && recipe.ingredients.some((ingredient) => isScalable(ingredient.description));
  let servings = baseServings;
  const factor = () => (baseServings ? servings / baseServings : 1);
  const servingsLabel = (value) => `${value} ${value === 1 ? 'porção' : 'porções'}`;

  app.classList.add('recipe-detail');
  app.innerHTML = `
    <a class="back-link" href="#/recipes">${icon('arrowLeft', { size: 18 })}Voltar para receitas</a>

    <section class="recipe-hero ${image ? '' : 'recipe-hero--no-image'}">
      <div class="recipe-hero__media">
        ${image
          ? `<img src="${escapeHtml(image)}" alt="${escapeHtml(recipe.title)}" />`
          : `<div class="placeholder-art">${icon('chef', { size: 180 })}</div>`}
      </div>
      <button id="share-btn" type="button" class="recipe-hero__share" aria-label="Compartilhar receita" title="Compartilhar receita">${icon('share', { size: 20 })}</button>
      <div class="recipe-hero__content">
        ${recipe.official ? `<span class="official-recipe">${icon('chef', { size: 16 })}Receita Exclusiva Sim, Chef!</span>` : ''}
        ${badgesHtml(recipe.badges)}
        <h1>${escapeHtml(recipe.title)}</h1>
        ${recipe.subtitle ? `<p>${escapeHtml(recipe.subtitle)}</p>` : ''}
        <div id="recipe-author" class="recipe-author"></div>
        <div class="recipe-hero__actions">
          <button id="step-mode-btn" type="button" class="btn btn--primary recipe-hero__cta">${icon('play', { size: 18 })}Modo Passo a Passo</button>
          ${loggedIn
            ? `<button id="shopping-btn" type="button" class="btn recipe-hero__cta recipe-hero__cta--secondary">${icon('cart', { size: 18 })}Lista de compras${canShop ? '' : `<span class="plan-badge plan-badge--premium plan-badge--xs">${icon('star', { size: 11 })}Premium</span>`}</button>`
            : ''}
        </div>
      </div>
    </section>

    <div class="stats">
      <div class="stat">
        <span class="stat__icon">${icon('clock')}</span>
        <div><div class="stat__label">Preparo</div><div class="stat__value">${Number(recipe.prepTimeMinutes)} min</div></div>
      </div>
      <div class="stat">
        <span class="stat__icon">${icon('users')}</span>
        <div>
          <div class="stat__label">Rende</div>
          <div class="stat__value" id="servings-stat">${servingsLabel(Number(recipe.servings))}</div>
        </div>
      </div>
      <div class="stat stat--wide">
        <span class="stat__icon">${icon('folder')}</span>
        <div>
          <div class="stat__label">${(recipe.categories || []).length === 1 ? 'Categoria' : 'Categorias'}</div>
          ${(recipe.categories || []).length
            ? `<div class="category-links">${recipe.categories
                .map((category) => `<button type="button" class="category-link" data-category-label="${escapeHtml(category)}" title="Ver mais receitas de ${escapeHtml(category)}">${escapeHtml(category)}</button>`)
                .join('')}</div>`
            : '<div class="stat__value">Sem categoria</div>'}
        </div>
      </div>
    </div>

    <div class="detail-actions">
      <button id="favorite-btn" class="btn btn--sm fav-toggle" type="button" data-fav="${escapeHtml(id)}" aria-pressed="false">${icon('heart', { size: 16 })}<span data-fav-label>Favoritar</span></button>
      ${loggedIn ? `<button id="folder-btn" class="btn btn--sm" type="button">${icon('folder', { size: 16 })}Salvar em pasta</button>` : ''}
      <span id="owner-actions" class="owner-actions" hidden>
        <a class="btn btn--sm" href="#/recipes/${escapeHtml(id)}/edit">${icon('edit', { size: 16 })}Editar</a>
        <button id="collab-btn" class="btn btn--sm" type="button">${icon('users', { size: 16 })}Parceiros</button>
        <button id="delete-btn" class="btn btn--sm btn--danger-ghost" type="button">${icon('trash', { size: 16 })}Excluir</button>
      </span>
      ${loggedIn ? `<button id="report-btn" class="btn btn--sm btn--ghost detail-actions__report" type="button" hidden>${icon('flag', { size: 16 })}Denunciar</button>` : ''}
    </div>

    <div id="moderation-notice"></div>

    ${videoSectionHtml(recipe)}

    <div class="detail-layout">
      <aside class="detail-layout__aside">
        <div class="section-card">
          <div class="detail-section">
            <h2>${icon('list', { size: 22 })}Ingredientes</h2>
            ${recipe.portionReference ? `<p class="section-note">Porção: ${escapeHtml(recipe.portionReference)}</p>` : ''}
            ${scalable
              ? `<div class="portion-picker" role="group" aria-label="Ajustar porções">
                  <span class="portion-picker__label">${icon('users', { size: 16 })}Porções</span>
                  <div class="stepper stepper--sm">
                    <button type="button" class="stepper__btn" data-portion-step="-1" aria-label="Menos porções">${icon('minus', { size: 16 })}</button>
                    <output id="portion-value" class="stepper__value" aria-live="polite">${baseServings}</output>
                    <button type="button" class="stepper__btn" data-portion-step="1" aria-label="Mais porções">${icon('plus', { size: 16 })}</button>
                  </div>
                  <button type="button" id="portion-reset" class="link-btn" hidden>Voltar para ${baseServings}</button>
                </div>
                <p class="portion-note" id="portion-note" hidden></p>`
              : ''}
            <ul class="ingredient-list">
              ${recipe.ingredients
                .map(
                  (ingredient, index) => `
                    <li>
                      <label class="ingredient">
                        <input type="checkbox" data-ingredient="${index}" />
                        <span data-ingredient-text="${index}">${escapeHtml(ingredient.description)}</span>
                      </label>
                    </li>
                  `,
                )
                .join('')}
            </ul>
            <p class="ingredient-progress" id="ingredient-progress">Marque o que já separou.</p>
          </div>
        </div>

        ${n ? `
          <div class="section-card">
            <div class="detail-section">
              <h2>${icon('flame', { size: 22 })}Nutrição</h2>
              <p class="section-note">Valores por porção</p>
              <div class="nutrition-grid">
                <div class="nutrient nutrient--highlight">
                  <span class="nutrient__label">Calorias</span>
                  <span class="nutrient__value">${Number(n.caloriesKcal)} kcal</span>
                </div>
                ${[
                  ['Proteínas', n.proteinsGrams, 'g'],
                  ['Carboidratos', n.carbohydratesGrams, 'g'],
                  ['Gorduras', n.fatsGrams, 'g'],
                  ['Fibras', n.fibersGrams, 'g'],
                  ['Sódio', n.sodiumMg, 'mg'],
                ]
                  // Valor ausente (ex.: sódio que a fonte não informa) não aparece, em vez de virar "0".
                  .filter(([, value]) => value !== null && value !== undefined)
                  .map(
                    ([label, value, unit]) => `
                      <div class="nutrient">
                        <div class="nutrient__label">${label}</div>
                        <div class="nutrient__value">${Number(value)} ${unit}</div>
                      </div>
                    `,
                  )
                  .join('')}
              </div>
            </div>
          </div>
        ` : ''}
      </aside>

      <div>
        <section class="detail-section">
          <h2>${icon('chef', { size: 22 })}Modo de preparo</h2>
          <ol class="steps">
            ${recipe.instructions.map((i) => `<li class="step"><p>${escapeHtml(i.description)}</p></li>`).join('')}
          </ol>
        </section>

        ${recipe.visualSteps && recipe.visualSteps.length ? `
          <section class="detail-section">
            <h2>${icon('sparkles', { size: 22 })}Passo a passo resumido</h2>
            <ol class="steps steps--soft">
              ${recipe.visualSteps
                .slice()
                .sort((a, b) => a.stepNumber - b.stepNumber)
                .map((s) => `<li class="step"><p>${escapeHtml(s.description)}</p></li>`)
                .join('')}
            </ol>
          </section>
        ` : ''}

        ${recipeProductsSectionHtml(recipe.products)}

        ${recipe.chefTips && recipe.chefTips.length ? `
          <section class="detail-section">
            <h2>${icon('lightbulb', { size: 22 })}Dicas do chef</h2>
            <div class="tips">
              ${recipe.chefTips.map((t) => `<div class="tip">${icon('lightbulb', { size: 18 })}<span>${escapeHtml(t.tip)}</span></div>`).join('')}
            </div>
          </section>
        ` : ''}

        <div id="recipe-feedback"></div>
      </div>
    </div>
  `;

  const checkboxes = app.querySelectorAll('[data-ingredient]');
  const progress = document.getElementById('ingredient-progress');
  checkboxes.forEach((checkbox) =>
    checkbox.addEventListener('change', () => {
      // Mudou o que tem em casa depois de adicionar: o botão volta a adicionar (sem duplicar).
      const shoppingButton = document.getElementById('shopping-btn');
      if (shoppingButton?.dataset.added === 'true') {
        delete shoppingButton.dataset.added;
        shoppingButton.innerHTML = `${icon('cart', { size: 18 })}Lista de compras`;
      }
      const done = app.querySelectorAll('[data-ingredient]:checked').length;
      progress.textContent =
        done === 0
          ? 'Marque o que já separou.'
          : done === checkboxes.length
            ? 'Tudo separado. Bom preparo!'
            : `${done} de ${checkboxes.length} separados`;
    }),
  );

  // Porções: recalcula as quantidades na tela (o texto original fica intacto na receita).
  const scaledIngredients = () =>
    recipe.ingredients.map((ingredient) => ({ ...ingredient, description: scaleIngredient(ingredient.description, factor()) }));
  function renderServings() {
    const scaled = scaledIngredients();
    app.querySelectorAll('[data-ingredient-text]').forEach((span) => {
      const item = scaled[Number(span.dataset.ingredientText)];
      span.textContent = item.description;
      span.classList.toggle('is-scaled', servings !== baseServings && item.description !== recipe.ingredients[Number(span.dataset.ingredientText)].description);
    });
    document.getElementById('portion-value').textContent = String(servings);
    document.getElementById('servings-stat').textContent = servingsLabel(servings);
    document.getElementById('portion-reset').hidden = servings === baseServings;
    app.querySelector('[data-portion-step="-1"]').disabled = servings <= SERVINGS_LIMITS.MIN;
    app.querySelector('[data-portion-step="1"]').disabled = servings >= SERVINGS_LIMITS.MAX;
    const note = document.getElementById('portion-note');
    note.hidden = servings === baseServings;
    note.textContent = `Quantidades para ${servingsLabel(servings)} (a receita rende ${baseServings}). O que é “a gosto” não muda; tempo e nutrição por porção também não.`;
    // As porções mudaram depois de adicionar: o botão volta a adicionar.
    const shoppingButton = document.getElementById('shopping-btn');
    if (shoppingButton?.dataset.added === 'true') {
      delete shoppingButton.dataset.added;
      shoppingButton.innerHTML = `${icon('cart', { size: 18 })}Lista de compras`;
    }
  }
  if (scalable) {
    app.querySelectorAll('[data-portion-step]').forEach((button) =>
      button.addEventListener('click', () => {
        servings = Math.min(SERVINGS_LIMITS.MAX, Math.max(SERVINGS_LIMITS.MIN, servings + Number(button.dataset.portionStep)));
        renderServings();
      }),
    );
    document.getElementById('portion-reset').addEventListener('click', () => {
      servings = baseServings;
      renderServings();
    });
    renderServings();
  }

  document.getElementById('delete-btn')?.addEventListener('click', async (event) => {
    if (!requireAuthOrRedirect()) return;
    const confirmed = await confirmDialog({
      title: 'Excluir esta receita?',
      message: `“${recipe.title}” será removida para sempre.`,
      confirmLabel: 'Excluir',
      danger: true,
    });
    if (!confirmed) return;

    await withBusy(event.currentTarget, async () => {
      try {
        await api.deleteRecipe(id);
        toast('Receita excluída.', 'success');
        navigate('/recipes');
      } catch (error) {
        toast(messageFromError(error), 'error');
      }
    });
  });

  // Modo Passo a Passo: aberto para todos (sem login, sem Premium), sempre com confirmação.
  document.getElementById('step-mode-btn').addEventListener('click', async () => {
    const confirmed = await confirmDialog({
      title: 'Abrir modo Passo a Passo?',
      message:
        'Primeiro os ingredientes, depois um passo por tela, com letra grande. Você pode sair a qualquer momento.',
      confirmLabel: 'Abrir',
      cancelLabel: 'Agora não',
      iconName: 'play',
    });
    if (!confirmed || isStaleNav(navId)) return;

    // Os ingredientes marcados na página e no modo ficam sempre iguais.
    const pageCheckboxes = () => app.querySelectorAll('[data-ingredient]');
    const checked = new Set(
      [...pageCheckboxes()].filter((input) => input.checked).map((input) => Number(input.dataset.ingredient)),
    );
    // O modo mostra as quantidades das porções escolhidas.
    openStepMode({ ...recipe, ingredients: scaledIngredients() }, {
      checked,
      onClose: (marked) => {
        if (isStaleNav(navId)) return;
        pageCheckboxes().forEach((input) => {
          input.checked = marked.has(Number(input.dataset.ingredient));
        });
        pageCheckboxes()[0]?.dispatchEvent(new Event('change'));
      },
    });
  });

  // Categoria: abre a home filtrada por ela (os outros filtros saem para não esconder nada).
  app.querySelectorAll('[data-category-label]').forEach((button) =>
    button.addEventListener('click', async () => {
      try {
        const { items } = await loadCategories();
        const match = items.find((item) => item.label === button.dataset.categoryLabel);
        if (!match) return;
        lastSearch.q = '';
        lastSearch.ingredients = [];
        lastSearch.categories = [match.key];
        navigate('/recipes');
      } catch (error) {
        toast(messageFromError(error), 'error');
      }
    }),
  );

  // Coração: começa desmarcado e é ajustado quando a API responde.
  const favoriteState = new Set();
  bindFavoriteButtons(app.querySelector('.detail-actions'), favoriteState);
  fetchFavoriteIds([id]).then((favorites) => {
    if (isStaleNav(navId) || !favorites.has(id)) return;
    favoriteState.add(id);
    setFavoriteButtonState(document.getElementById('favorite-btn'), true);
  });

  // Pastas: salvar numa pasta também favorita (o coração acompanha).
  document.getElementById('folder-btn')?.addEventListener('click', () =>
    openFolderPicker(id, () => {
      favoriteState.add(id);
      setFavoriteButtonState(document.getElementById('favorite-btn'), true);
    }),
  );

  // Compartilhar: no celular abre a folha de compartilhamento do sistema; no computador
  // (ou sem suporte), copia o link. A página da receita é pública, então o link abre sem login.
  document.getElementById('share-btn').addEventListener('click', async () => {
    const url = recipeShareUrl(id);
    const touch = window.matchMedia('(pointer: coarse)').matches;
    if (touch && navigator.share) {
      try {
        await navigator.share({ title: recipe.title, text: `${recipe.title} no Sim, Chef!`, url });
        return;
      } catch (error) {
        if (error?.name === 'AbortError') return; // a pessoa fechou a folha de compartilhar
        // Outro erro (ex.: sem permissão): cai para copiar.
      }
    }
    if (await copyText(url)) {
      toast('Link da receita copiado.', 'success');
    } else {
      // Sem acesso à área de transferência (ex.: http fora do localhost): mostra o link para copiar à mão.
      await promptDialog({
        title: 'Copie o link da receita',
        label: 'Link da receita',
        value: url,
        confirmLabel: 'Fechar',
        maxLength: 2000,
        iconName: 'share',
      });
    }
  });

  // Lista de compras: Premium adiciona (com confirmação); Básico vê o que o Premium traz.
  document.getElementById('shopping-btn')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    if (button.dataset.added === 'true') {
      navigate('/profile/shopping');
      return;
    }
    if (!canShop) {
      const trial = await availableTrial();
      const go = await confirmDialog({
        title: 'Mandar receitas para a lista é do Premium',
        message: `Com o Premium, os ingredientes das receitas vão para a sua lista de compras com um toque, separados por receita. Na Minha lista, que é de todos os planos, você escreve os itens à mão.${trial ? ` Dá para testar ${trial.days} dias grátis do Premium, sem cadastrar cartão de crédito.` : ''}`,
        confirmLabel: 'Conhecer o Premium',
        cancelLabel: 'Agora não',
        iconName: 'star',
      });
      if (go) navigate('/profile');
      return;
    }
    // Marcado na receita = a pessoa já tem: não vai para a lista.
    const ownedIds = [...app.querySelectorAll('[data-ingredient]:checked')]
      .map((input) => recipe.ingredients[Number(input.dataset.ingredient)]?.id)
      .filter(Boolean);
    const count = recipe.ingredients.length - ownedIds.length;
    if (count === 0) {
      toast('Você marcou todos os ingredientes: não falta nada para comprar.', 'info');
      return;
    }
    const ownedNote = ownedIds.length
      ? ` ${ownedIds.length === 1 ? 'O que você marcou fica' : `Os ${ownedIds.length} que você marcou ficam`} de fora.`
      : '';
    const portionsNote = servings !== baseServings ? `, nas quantidades para ${servingsLabel(servings)},` : '';
    const confirmed = await confirmDialog({
      title: 'Adicionar à lista de compras?',
      message: `${count === 1 ? 'O ingrediente' : `Os ${count} ingredientes`} de “${recipe.title}”${portionsNote} ${count === 1 ? 'vai' : 'vão'} para a sua lista de compras, no seu perfil.${ownedNote}`,
      confirmLabel: 'Adicionar',
      iconName: 'cart',
    });
    if (!confirmed || isStaleNav(navId)) return;
    await withBusy(button, async () => {
      try {
        const result = await api.addRecipeToShoppingList(id, ownedIds, servings !== baseServings ? servings : null);
        toast(
          shoppingResultMessage(result),
          'success',
        );
        button.dataset.added = 'true';
        button.innerHTML = `${icon('check', { size: 18 })}Ver lista de compras`;
      } catch (error) {
        toast(messageFromError(error), 'error');
      }
    });
  });

  bindVideoSection(app);

  // Editar/Excluir/Parceiros só aparecem para quem criou a receita; Denunciar, para os outros.
  fetchOwnedIds([id]).then(async (owned) => {
    if (isStaleNav(navId)) return;
    if (!owned.has(id)) {
      // Receita da conta oficial não é denunciável (a API também recusa).
      const report = document.getElementById('report-btn');
      if (report && !recipe.official) report.hidden = false;
      return;
    }
    document.getElementById('owner-actions').hidden = false;
    // Receita fora da descoberta por denúncias: o autor fica sabendo e pode corrigir.
    try {
      const { limited, takenDown, canContest } = await api.moderationStatus(id);
      if (isStaleNav(navId)) return;
      if (takenDown) {
        const notice = document.getElementById('moderation-notice');
        notice.innerHTML = `
          <div class="notice notice--warn moderation-notice">${icon('flag', { size: 18 })}
            <span><strong>Esta receita está fora do ar: ela foi denunciada como nudez, conteúdo íntimo ou pornográfico.</strong>
            Só você consegue vê-la. A foto e o vídeo foram apagados.
            ${canContest
              ? 'Se foi engano, você pode contestar uma vez: a receita volta ao ar sem a foto e o vídeo apagados (depois dá para colocar outros). Se ela for denunciada de novo por esse motivo, será removida de vez.'
              : 'Ela já foi contestada uma vez.'}</span>
            ${canContest ? '<button type="button" class="btn btn--sm" id="contest-btn">Contestar</button>' : ''}
          </div>`;
        document.getElementById('contest-btn')?.addEventListener('click', async (event) => {
          const ok = await confirmDialog({
            title: 'Contestar a retirada?',
            message: 'Confirme que a receita não tem nudez, conteúdo íntimo ou pornográfico. Ela volta ao ar sem a foto e o vídeo, e só dá para contestar uma vez: se for denunciada de novo por esse motivo, será removida de vez. Publicar esse tipo de conteúdo viola os Termos de Uso e pode levar à exclusão da conta.',
            confirmLabel: 'Contestar e voltar ao ar',
            cancelLabel: 'Voltar',
            iconName: 'flag',
          });
          if (!ok) return;
          await withBusy(event.currentTarget, async () => {
            try {
              await api.contestTakedown(id);
              toast('Pronto! A receita voltou ao ar.', 'success');
              router();
            } catch (error) {
              toast(messageFromError(error), 'error');
            }
          });
        });
        return;
      }
      if (!limited) return;
      document.getElementById('moderation-notice').innerHTML = `
        <div class="notice notice--warn moderation-notice">${icon('alert', { size: 18 })}
          <span><strong>Esta receita recebeu denúncias e saiu da busca e do feed por enquanto.</strong> Ela continua no seu perfil e no link. Revise o conteúdo e edite: se estiver tudo certo, ela volta.</span>
        </div>`;
    } catch {
      // sem aviso: não atrapalha a página
    }
  });

  document.getElementById('collab-btn')?.addEventListener('click', () =>
    openCollabManager(recipe, { onChange: () => renderRecipeAuthor(id, navId) }),
  );

  document.getElementById('report-btn')?.addEventListener('click', async () => {
    if (!requireAuthOrRedirect()) return;
    if (await openReportDialog(recipe)) {
      const button = document.getElementById('report-btn');
      if (button) {
        button.disabled = true;
        button.innerHTML = `${icon('check', { size: 16 })}Denunciada`;
      }
    }
  });

  renderRecipeFeedback(id, navId);
  renderRecipeAuthor(id, navId);
}

/**
 * 👍/👎 na receita, para todos: sem login vê a contagem e o convite para entrar; na
 * própria receita, só a contagem (o servidor também recusa o voto). O que o voto faz em
 * cada plano fica nos Termos de Uso (o servidor decide ao ler os votos).
 */
async function renderRecipeFeedback(recipeId, navId) {
  const container = document.getElementById('recipe-feedback');
  if (!container) return;
  const loggedIn = isLoggedIn();

  let votes;
  try {
    votes = await api.getRecipeVotes(recipeId);
  } catch {
    return; // sem a contagem, a receita continua normal
  }
  if (isStaleNav(navId)) return;

  let busy = false;

  const hintHtml = () => {
    if (!loggedIn) return `<a href="#/login">Entre na sua conta</a> para dar o seu voto.`;
    if (votes.own) return 'Esta receita é sua: o voto fica com quem cozinhar.';
    return '';
  };

  const voteButton = (value, iconName, label) => {
    const count = value === 'LIKE' ? votes.likes : votes.dislikes;
    const active = votes.mine === value;
    const disabled = !loggedIn || votes.own;
    return `
      <button type="button" data-value="${value}" class="vote-btn ${active ? 'is-active' : ''}" aria-pressed="${active}" ${disabled ? 'disabled' : ''}
        aria-label="${label}: ${count} ${count === 1 ? 'voto' : 'votos'}${active ? ' (seu voto)' : ''}">
        ${icon(iconName, { size: 18 })}${label}<span class="vote-btn__count">${count}</span>
      </button>`;
  };

  const render = () => {
    container.innerHTML = `
      <div class="feedback-card">
        <div class="feedback-card__head">
          <h2>O que achou desta receita?</h2>
        </div>
        <div class="vote-group">
          ${voteButton('LIKE', 'thumbsUp', 'Gostei')}
          ${voteButton('DISLIKE', 'thumbsDown', 'Não curti')}
        </div>
        ${hintHtml() ? `<p class="feedback-card__hint">${hintHtml()}</p>` : ''}
      </div>
    `;

    container.querySelectorAll('button[data-value]').forEach((button) => {
      button.addEventListener('click', async () => {
        if (busy) return;
        busy = true;
        const value = button.dataset.value;
        const removing = votes.mine === value;
        try {
          if (removing) await api.removeRecipeFeedback(recipeId);
          else await api.setRecipeFeedback(recipeId, value);
          if (isStaleNav(navId)) return;
          // Recarrega a contagem do servidor (outras pessoas podem ter votado também).
          votes = await api.getRecipeVotes(recipeId).catch(() => ({ ...votes, mine: removing ? null : value }));
          if (isStaleNav(navId)) return;
          if (!removing) toast('Obrigado pelo voto!', 'success');
          render();
          container.querySelector(`button[data-value="${value}"]`)?.focus();
        } catch (error) {
          toast(messageFromError(error), 'error');
        } finally {
          busy = false;
        }
      });
    });
  };

  render();
}

// ---------- formulário de receita (criar/editar) ----------

const dragHandleHtml = `<span class="drag-handle" data-drag-handle title="Arraste para reordenar" aria-hidden="true">${icon('grip', { size: 18 })}</span>`;

function createRowsEditor(container, items, { placeholder, multiline = false, emptyText, field = 'value' }) {
  items.forEach((item) => {
    if (!item._uid) item._uid = nextUid();
  });

  function render() {
    if (items.length === 0) {
      container.innerHTML = `<div class="list-empty">${escapeHtml(emptyText)}</div>`;
      return;
    }
    container.innerHTML = items
      .map(
        (item, index) => `
          <div class="list-row" data-uid="${item._uid}">
            ${dragHandleHtml}
            <span class="row-index">${index + 1}</span>
            ${multiline
              ? `<textarea rows="2" placeholder="${escapeHtml(placeholder)}" aria-label="Item ${index + 1}">${escapeHtml(item[field] || '')}</textarea>`
              : `<input type="text" placeholder="${escapeHtml(placeholder)}" value="${escapeHtml(item[field] || '')}" aria-label="Item ${index + 1}" />`}
            <button type="button" class="remove-btn" aria-label="Remover item ${index + 1}">${icon('trash', { size: 18 })}</button>
          </div>
        `,
      )
      .join('');

    container.querySelectorAll('.list-row').forEach((row) => {
      const uid = row.dataset.uid;
      const item = items.find((it) => it._uid === uid);
      const input = row.querySelector('input, textarea');
      input.addEventListener('input', () => {
        item[field] = input.value;
      });
      row.querySelector('.remove-btn').addEventListener('click', () => {
        items.splice(items.findIndex((it) => it._uid === uid), 1);
        render();
      });
    });
  }

  render();
  attachDragReorder(container, items, (item) => item._uid);
  // Depois de arrastar, renumera as linhas.
  container.addEventListener('pointerup', () => setTimeout(renumber));
  function renumber() {
    container.querySelectorAll('.row-index').forEach((el, index) => {
      el.textContent = String(index + 1);
    });
  }

  return {
    add() {
      items.push({ id: undefined, _uid: nextUid(), [field]: '' });
      render();
      const inputs = container.querySelectorAll('input, textarea');
      inputs[inputs.length - 1]?.focus();
    },
    values() {
      return items
        .map((item) => ({ id: item.id, value: (item[field] || '').trim() }))
        .filter((item) => item.value.length > 0);
    },
  };
}

function sectionHead(iconName, title, text) {
  return `
    <div class="section-card__head">
      <span class="section-card__icon">${icon(iconName)}</span>
      <div><h2>${title}</h2>${text ? `<p>${text}</p>` : ''}</div>
    </div>
  `;
}

/**
 * Diálogo "Salvar em pasta": marca e desmarca na hora (sem botão salvar) e cria pasta
 * nova ali mesmo. `onFavorited` avisa a página que a receita virou favorita.
 */
async function openFolderPicker(recipeId, onFavorited) {
  const dialog = document.createElement('dialog');
  dialog.className = 'dialog folder-dialog';
  dialog.setAttribute('aria-labelledby', 'folder-dialog-title');
  dialog.innerHTML = `
    <div class="dialog__body">
      <div class="dialog__icon">${icon('folder', { size: 22 })}</div>
      <h2 class="dialog__title" id="folder-dialog-title">Salvar em pasta</h2>
      <p class="dialog__text">A receita também fica nas suas Favoritas.</p>
      <div id="folder-options" class="folder-options" aria-live="polite"><div class="skeleton legal-skeleton"></div><div class="skeleton legal-skeleton"></div></div>
      <div class="dialog__actions">
        <button type="button" class="btn btn--primary" data-close>Pronto</button>
      </div>
    </div>
  `;
  document.body.appendChild(dialog);
  dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener('close', () => dialog.remove());
  dialog.showModal();

  const box = dialog.querySelector('#folder-options');
  let folders;
  let inFolders;
  try {
    [folders, { folderIds: inFolders }] = await Promise.all([api.listFolders(), api.foldersOfRecipe(recipeId)]);
  } catch (error) {
    box.innerHTML = `<p class="field__error">${escapeHtml(messageFromError(error))}</p>`;
    return;
  }
  const saved = new Set(inFolders);

  function render() {
    const { limit } = folders;
    const max = limit.recipesPerFolder ?? 10;
    box.innerHTML = `
      ${folders.items.length
        ? `<ul class="folder-options__list">${folders.items
            .map((folder) => {
              // Pasta cheia: não recebe esta receita (mas dá para tirar, se ela já estiver lá).
              const full = !saved.has(folder.id) && folder.count >= max;
              return `
                <li>
                  <label class="check folder-options__item ${full ? 'is-full' : ''}">
                    <input type="checkbox" data-folder="${escapeHtml(folder.id)}" ${saved.has(folder.id) ? 'checked' : ''} ${full ? 'disabled aria-describedby="folder-full-hint"' : ''} />
                    <span>${icon('folder', { size: 16 })}${escapeHtml(folder.name)}</span>
                    <span class="folder-options__count">${full ? 'cheia · ' : ''}${folder.count}/${max}</span>
                  </label>
                </li>`;
            })
            .join('')}</ul>
          ${folders.items.some((folder) => !saved.has(folder.id) && folder.count >= max)
            ? `<p class="folder-options__limit" id="folder-full-hint">${icon('info', { size: 14 })}Cada pasta guarda até ${max} receitas. Tire uma receita de uma pasta cheia para salvar outra.</p>`
            : ''}`
        : '<p class="folder-options__empty">Você ainda não tem pastas. Crie a primeira:</p>'}
      ${limit.canCreate
        ? `<button type="button" class="btn btn--soft btn--sm" data-new-folder>${icon('folderPlus', { size: 16 })}Nova pasta</button>`
        : `<p class="folder-options__limit">${icon('info', { size: 14 })}Você chegou ao limite de ${limit.max} pastas.</p>`}
    `;
    box.querySelectorAll('[data-folder]').forEach((input) =>
      input.addEventListener('change', async () => {
        const folderId = input.dataset.folder;
        const folder = folders.items.find((item) => item.id === folderId);
        const add = input.checked;
        input.disabled = true;
        try {
          if (add) {
            await api.addToFolder(folderId, recipeId);
            saved.add(folderId);
            if (folder) folder.count += 1;
            onFavorited?.();
          } else {
            await api.removeFromFolder(folderId, recipeId);
            saved.delete(folderId);
            if (folder) folder.count = Math.max(0, folder.count - 1);
          }
          render();
        } catch (error) {
          input.checked = !add;
          input.disabled = false;
          toast(messageFromError(error), 'error');
        }
      }),
    );
    box.querySelector('[data-new-folder]')?.addEventListener('click', async () => {
      const name = await promptDialog({
        title: 'Nova pasta',
        label: 'Nome da pasta',
        placeholder: 'Ex.: Doces de domingo',
        confirmLabel: 'Criar e salvar',
        iconName: 'folderPlus',
        validate: (text) =>
          folders.items.some((folder) => folder.name.toLowerCase() === text.toLowerCase()) ? 'Você já tem uma pasta com esse nome.' : '',
      });
      if (!name || !dialog.isConnected) return;
      try {
        const folder = await api.createFolder(name);
        await api.addToFolder(folder.id, recipeId);
        folders.items.push({ ...folder, count: 1 });
        folders.limit.used += 1;
        folders.limit.canCreate = folders.limit.used < folders.limit.max;
        saved.add(folder.id);
        onFavorited?.();
        toast(`Salva em “${folder.name}”.`, 'success');
        render();
      } catch (error) {
        toast(messageFromError(error), 'error');
      }
    });
  }
  render();
}

/**
 * Campo de categorias com autocomplete (combobox acessível): digita, filtra sem acento,
 * escolhe com clique, Enter ou setas; Backspace no campo vazio tira a última.
 */
function createCategoryPicker(initial) {
  const MAX = 5;
  const input = document.getElementById('category-input');
  const tagsEl = document.getElementById('category-tags');
  const listEl = document.getElementById('category-options');
  const picker = document.getElementById('category-picker');
  let options = null; // null = carregando
  let failed = false;
  let selected = [...initial];
  let visible = [];
  let active = 0;

  function renderTags() {
    tagsEl.innerHTML = selected
      .map(
        (label, index) =>
          `<span class="tag">${escapeHtml(label)}<button type="button" class="tag__remove" data-remove-category="${index}" aria-label="Remover ${escapeHtml(label)}">${icon('x', { size: 12 })}</button></span>`,
      )
      .join('');
    input.placeholder =
      selected.length >= MAX ? 'Máximo de 5 categorias' : selected.length ? 'Mais uma…' : 'Digite: almoço, massas, doces…';
  }

  function highlight(label, query) {
    if (!query) return escapeHtml(label);
    const start = foldText(label).indexOf(query);
    if (start < 0) return escapeHtml(label);
    return `${escapeHtml(label.slice(0, start))}<mark>${escapeHtml(label.slice(start, start + query.length))}</mark>${escapeHtml(label.slice(start + query.length))}`;
  }

  function openList() {
    const query = foldText(input.value.trim());
    visible =
      options && selected.length < MAX
        ? options.filter((label) => !selected.includes(label) && foldText(label).includes(query))
        : [];
    if (active >= visible.length) active = Math.max(0, visible.length - 1);
    const empty = failed
      ? 'Não deu para carregar as categorias. Tente de novo mais tarde.'
      : options === null
        ? 'Carregando categorias…'
        : selected.length >= MAX
          ? 'Você já escolheu 5 categorias. Tire uma para trocar.'
          : 'Nenhuma categoria com esse nome.';
    listEl.innerHTML = visible.length
      ? visible
          .map(
            (label, index) =>
              `<li role="option" id="category-option-${index}" class="category-options__item ${index === active ? 'is-active' : ''}" aria-selected="${index === active}" data-option="${escapeHtml(label)}"><span class="category-options__label">${highlight(label, query)}</span>${MEAL_CATEGORIES.includes(label) ? '<span class="category-options__note">marmitas</span>' : ''}</li>`,
          )
          .join('')
      : `<li class="category-options__empty" role="presentation">${empty}</li>`;
    listEl.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    if (visible.length) {
      input.setAttribute('aria-activedescendant', `category-option-${active}`);
      listEl.querySelector('.is-active')?.scrollIntoView({ block: 'nearest' });
    } else {
      input.removeAttribute('aria-activedescendant');
    }
  }

  function closeList() {
    listEl.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  }

  function choose(label) {
    if (!label || selected.length >= MAX || selected.includes(label)) return;
    selected.push(label);
    input.value = '';
    active = 0;
    renderTags();
    openList();
  }

  input.addEventListener('focus', openList);
  // Clicar de novo no campo (já focado, lista fechada com Esc) reabre a lista.
  input.addEventListener('click', () => {
    if (listEl.hidden) openList();
  });
  input.addEventListener('input', () => {
    active = 0;
    openList();
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (listEl.hidden) return openList();
      if (!visible.length) return;
      active = (active + (event.key === 'ArrowDown' ? 1 : -1) + visible.length) % visible.length;
      openList();
    } else if (event.key === 'Enter') {
      // Enter escolhe a categoria em vez de enviar o formulário.
      event.preventDefault();
      if (!listEl.hidden && visible[active]) choose(visible[active]);
    } else if (event.key === 'Escape') {
      if (!listEl.hidden) {
        event.preventDefault();
        closeList();
      }
    } else if (event.key === 'Backspace' && !input.value && selected.length) {
      selected.pop();
      renderTags();
      openList();
    } else if (event.key === 'Tab') {
      closeList();
    }
  });
  // mousedown: escolhe sem tirar o foco do campo.
  listEl.addEventListener('mousedown', (event) => {
    event.preventDefault();
    const option = event.target.closest('[data-option]');
    if (option) choose(option.dataset.option);
  });
  picker.addEventListener('click', (event) => {
    const remove = event.target.closest('[data-remove-category]');
    if (remove) {
      selected.splice(Number(remove.dataset.removeCategory), 1);
      renderTags();
    }
    input.focus();
  });
  input.addEventListener('blur', () => setTimeout(closeList, 120));

  loadCategories()
    .then((data) => {
      options = data.items.map((item) => item.label);
      if (!listEl.hidden) openList();
    })
    .catch(() => {
      failed = true;
      if (!listEl.hidden) openList();
    });

  renderTags();
  return { values: () => [...selected] };
}

async function renderRecipeForm(id, navId = currentNavId) {
  if (!requireAuthOrRedirect()) return;

  const isEditing = Boolean(id);
  let recipe = null;

  if (isEditing) {
    const [loaded, owned] = await Promise.all([api.getRecipe(id), fetchOwnedIds([id])]);
    if (isStaleNav(navId)) return;
    if (!owned.has(id)) {
      app.innerHTML = emptyStateHtml({
        iconName: 'lock',
        title: 'Esta receita não é sua',
        text: 'Só quem criou a receita pode editá-la.',
        action: `<a class="btn btn--primary" href="#/recipes/${escapeHtml(id)}">Ver a receita</a>`,
      });
      return;
    }
    recipe = loaded;
  }

  const newItem = (value) => ({ id: undefined, _uid: nextUid(), value });
  const ingredientItems = recipe ? recipe.ingredients.map((i) => ({ id: i.id, value: i.description })) : [newItem('')];
  const instructionItems = recipe ? recipe.instructions.map((i) => ({ id: i.id, value: i.description })) : [newItem('')];
  const chefTipItems = recipe ? recipe.chefTips.map((t) => ({ id: t.id, value: t.tip })) : [];
  const visualStepItems = recipe
    ? recipe.visualSteps
        .slice()
        .sort((a, b) => a.stepNumber - b.stepNumber)
        .map((s) => ({ id: s.id, value: s.description }))
    : [];
  const n = recipe?.nutritionalInfo;
  const numberValue = (value) => (value === undefined || value === null ? '' : escapeHtml(value));

  app.classList.add('page--narrow');
  app.innerHTML = `
    <a class="back-link" href="${isEditing ? `#/recipes/${escapeHtml(id)}` : '#/recipes'}">${icon('arrowLeft', { size: 18 })}${isEditing ? 'Voltar para a receita' : 'Voltar'}</a>
    <div class="page-header">
      <div class="page-header__text">
        <h1>${isEditing ? 'Editar receita' : 'Nova receita'}</h1>
        <p>${isEditing ? 'Ajuste o que precisar e salve.' : 'Preencha o básico; o resto é opcional.'}</p>
      </div>
    </div>

    <form id="recipe-form" class="editor-layout" novalidate>
      <section class="section-card">
        ${sectionHead('book', 'Informações básicas')}
        <div class="form">
          <div class="field">
            <label for="title">Título <span class="req">*</span></label>
            <input id="title" type="text" required maxlength="255" placeholder="Ex.: Frango cremoso com legumes" value="${escapeHtml(recipe?.title || '')}" />
          </div>
          <div class="field">
            <label for="subtitle">Subtítulo</label>
            <input id="subtitle" type="text" maxlength="255" placeholder="Uma frase que dá água na boca" value="${escapeHtml(recipe?.subtitle || '')}" />
          </div>
          <div class="field category-picker-field">
            <label for="category-input" id="category-label">Categorias <span class="label-note">(até 5)</span></label>
            <div class="category-picker-wrap">
              <div class="tag-input category-picker" id="category-picker">
                <span id="category-tags" class="category-picker__tags"></span>
                <input id="category-input" type="text" autocomplete="off" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="category-options" aria-describedby="category-hint" placeholder="Digite: almoço, massas, doces…" />
              </div>
              <ul id="category-options" class="category-options" role="listbox" aria-labelledby="category-label" hidden></ul>
            </div>
            <span class="hint" id="category-hint">Café da manhã, Almoço e Jantar também colocam a receita no plano de marmitas.</span>
          </div>
          <div class="grid-2">
            <div class="field">
              <label for="portionReference">Porção de referência</label>
              <input id="portionReference" type="text" maxlength="120" placeholder="Ex.: 1 prato (350 g)" value="${escapeHtml(recipe?.portionReference || '')}" />
            </div>
          </div>
          <div class="grid-2">
            <div class="field">
              <label for="prepTimeMinutes">Tempo de preparo (min) <span class="req">*</span></label>
              <input id="prepTimeMinutes" type="number" min="1" inputmode="numeric" required value="${numberValue(recipe?.prepTimeMinutes)}" />
            </div>
            <div class="field">
              <label for="servings">Porções <span class="req">*</span></label>
              <input id="servings" type="number" min="1" inputmode="numeric" required value="${numberValue(recipe?.servings)}" />
            </div>
          </div>
        </div>
      </section>

      <section class="section-card">
        ${sectionHead('image', 'Foto da receita', 'JPEG, PNG ou WEBP, até 5 MB.')}
        <div class="dropzone">
          <div class="dropzone__preview" id="image-preview">
            ${recipe?.mainImageUrl
              ? `<img src="${escapeHtml(imageSrc(recipe))}" alt="Foto atual da receita" />`
              : `<div class="placeholder-art">${icon('image', { size: 40 })}</div>`}
          </div>
          <label class="dropzone__target" id="dropzone">
            ${icon('upload', { size: 28 })}
            <strong>${recipe?.mainImageUrl ? 'Trocar foto' : isEditing ? 'Enviar foto' : 'Escolher foto'}</strong>
            <span>${isEditing ? 'Clique ou arraste a imagem aqui: ela é enviada na hora' : 'Clique ou arraste a imagem aqui: ela vai junto quando você criar a receita'}</span>
            <input id="image-input" type="file" accept="image/jpeg,image/png,image/webp" />
          </label>
        </div>
      </section>

      <section class="section-card">
        ${sectionHead('play', 'Vídeo', 'Mostre o preparo: aparece na página da receita, e só carrega quando alguém toca para assistir.')}
        ${videoFieldHtml(recipe)}
      </section>

      <section class="section-card">
        ${sectionHead('appliance', 'Equipamentos que usei', 'Marque análises que você escreveu (ex.: a panificadora do pão). Elas aparecem na receita como cartões, com a sua nota.')}
        ${recipeProductPickerHtml()}
      </section>

      ${isEditing ? `
        <section class="section-card">
          ${sectionHead('users', 'Parceiros', 'Cozinhou junto com alguém? Convide pelo @. A pessoa precisa aceitar para aparecer na receita.')}
          <button type="button" id="form-collab-btn" class="btn btn--soft btn--sm">${icon('userPlus', { size: 16 })}Convidar parceiros</button>
        </section>
      ` : ''}

      <section class="section-card">
        ${sectionHead('star', 'Selos', 'Ajudam a encontrar e a recomendar a receita. MARMITA = aguenta bem pronta e reaquecida.')}
        <div class="chip-picker">
          ${RECIPE_BADGES.map(
            (badge) => `
              <label class="chip-toggle">
                <input type="checkbox" value="${escapeHtml(badge)}" ${recipe?.badges?.includes(badge) ? 'checked' : ''} />
                <span>${icon('check', { size: 14 })}${escapeHtml(badge)}</span>
              </label>
            `,
          ).join('')}
        </div>
        <p class="chip-picker__label">Alimentação <span>(aparece no filtro da busca)</span></p>
        <div class="chip-picker">
          ${[{ badge: '', label: 'Não informar' }, ...DIETS.map((diet) => ({ badge: diet.badge, label: diet.badge }))]
            .map(
              (option) => `
                <label class="chip-toggle">
                  <input type="radio" name="diet-badge" value="${escapeHtml(option.badge)}" ${
                    option.badge
                      ? recipe?.badges?.includes(option.badge) ? 'checked' : ''
                      : DIET_BADGES.some((badge) => recipe?.badges?.includes(badge)) ? '' : 'checked'
                  } />
                  <span>${icon('check', { size: 14 })}${escapeHtml(option.label)}</span>
                </label>
              `,
            )
            .join('')}
        </div>
      </section>

      <section class="section-card">
        <label class="switch">
          <span class="switch__text">
            <strong>Informação nutricional</strong>
            <span>Valores por porção.</span>
          </span>
          <input type="checkbox" id="has-nutrition" ${n ? 'checked' : ''} />
        </label>
        <div id="nutrition-fields" class="grid-3 nutrition-fields" ${n ? '' : 'hidden'}>
          ${[
            ['caloriesKcal', 'Calorias (kcal)'],
            ['proteinsGrams', 'Proteínas (g)'],
            ['carbohydratesGrams', 'Carboidratos (g)'],
            ['fatsGrams', 'Gorduras (g)'],
            ['fibersGrams', 'Fibras (g)'],
            ['sodiumMg', 'Sódio (mg)'],
          ]
            .map(
              ([key, label]) => `
                <div class="field">
                  <label for="${key}">${label}</label>
                  <input id="${key}" type="number" min="0" step="any" inputmode="decimal" value="${numberValue(n?.[key])}" />
                </div>
              `,
            )
            .join('')}
        </div>
      </section>

      <section class="section-card">
        ${sectionHead('list', 'Ingredientes <span class="req">*</span>', 'Um por linha. Arraste pelo ícone para reordenar.')}
        <div id="ingredients-list" class="list-editor"></div>
        <button type="button" id="add-ingredient" class="btn btn--soft btn--sm add-row-btn">${icon('plus', { size: 16 })}Adicionar ingrediente</button>
      </section>

      <section class="section-card">
        ${sectionHead('chef', 'Modo de preparo <span class="req">*</span>', 'Descreva cada etapa.')}
        <div id="instructions-list" class="list-editor"></div>
        <button type="button" id="add-instruction" class="btn btn--soft btn--sm add-row-btn">${icon('plus', { size: 16 })}Adicionar etapa</button>
      </section>

      <section class="section-card">
        ${sectionHead('sparkles', 'Passo a passo resumido', 'Opcional. Versão curta para quem tem pressa.')}
        <div id="visual-steps-list" class="list-editor"></div>
        <button type="button" id="add-visual-step" class="btn btn--soft btn--sm add-row-btn">${icon('plus', { size: 16 })}Adicionar passo</button>
      </section>

      <section class="section-card">
        ${sectionHead('lightbulb', 'Dicas do chef', 'Opcional. Substituições, conservação, truques.')}
        <div id="chef-tips-list" class="list-editor"></div>
        <button type="button" id="add-chef-tip" class="btn btn--soft btn--sm add-row-btn">${icon('plus', { size: 16 })}Adicionar dica</button>
      </section>

      <div class="save-bar">
        <span class="save-bar__text">${isEditing ? 'Alterações ainda não salvas aparecem só aqui.' : 'Campos com * são obrigatórios.'}</span>
        <div class="actions">
          <a class="btn btn--ghost" href="${isEditing ? `#/recipes/${escapeHtml(id)}` : '#/recipes'}">Cancelar</a>
          <button type="submit" id="save-btn" class="btn btn--primary">${icon('check', { size: 18 })}${isEditing ? 'Salvar alterações' : 'Criar receita'}</button>
        </div>
      </div>
    </form>
  `;

  const categoryPicker = createCategoryPicker(recipe?.categories || []);
  const videoField = bindVideoField();
  const gearPicker = bindRecipeProductPicker(recipe?.products || []);
  const imageUpload = bindImageUpload(isEditing ? id : null);
  document.getElementById('form-collab-btn')?.addEventListener('click', () => openCollabManager(recipe));

  const ingredientsEditor = createRowsEditor(document.getElementById('ingredients-list'), ingredientItems, {
    placeholder: 'Ex.: 500 g de peito de frango em cubos',
    emptyText: 'Nenhum ingrediente ainda.',
  });
  const instructionsEditor = createRowsEditor(document.getElementById('instructions-list'), instructionItems, {
    placeholder: 'Ex.: Tempere o frango com sal e pimenta.',
    multiline: true,
    emptyText: 'Nenhuma etapa ainda.',
  });
  const visualStepsEditor = createRowsEditor(document.getElementById('visual-steps-list'), visualStepItems, {
    placeholder: 'Ex.: Doure o frango',
    emptyText: 'Sem passo a passo resumido.',
  });
  const chefTipsEditor = createRowsEditor(document.getElementById('chef-tips-list'), chefTipItems, {
    placeholder: 'Ex.: Pode ser congelado por até 3 meses.',
    multiline: true,
    emptyText: 'Sem dicas por enquanto.',
  });

  document.getElementById('add-ingredient').addEventListener('click', () => ingredientsEditor.add());
  document.getElementById('add-instruction').addEventListener('click', () => instructionsEditor.add());
  document.getElementById('add-visual-step').addEventListener('click', () => visualStepsEditor.add());
  document.getElementById('add-chef-tip').addEventListener('click', () => chefTipsEditor.add());

  document.getElementById('has-nutrition').addEventListener('change', (event) => {
    document.getElementById('nutrition-fields').hidden = !event.target.checked;
  });

  document.getElementById('recipe-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const value = (fieldId) => document.getElementById(fieldId).value.trim();

    const payload = {
      id: isEditing ? id : undefined,
      title: value('title'),
      subtitle: value('subtitle') || undefined,
      categories: categoryPicker.values(),
      prepTimeMinutes: Number(value('prepTimeMinutes')),
      servings: Number(value('servings')),
      portionReference: value('portionReference') || undefined,
      // '' tira o vídeo; a API confere no YouTube se o vídeo existe e pode ser mostrado.
      videoUrl: videoField.value(),
      // undefined (análises não carregaram) = a API mantém as marcações atuais.
      productIds: gearPicker.value(),
      badges: Array.from(app.querySelectorAll('.chip-picker input:checked')).map((el) => el.value).filter(Boolean),
      ingredients: ingredientsEditor.values().map((item) => ({ id: item.id, description: item.value })),
      instructions: instructionsEditor.values().map((item) => ({ id: item.id, description: item.value })),
      chefTips: chefTipsEditor.values().map((item) => ({ id: item.id, tip: item.value })),
      visualSteps: visualStepsEditor.values().map((item, index) => ({
        id: item.id,
        stepNumber: index + 1,
        description: item.value,
      })),
    };

    if (document.getElementById('has-nutrition').checked) {
      const num = (fieldId) => Number(value(fieldId)) || 0;
      payload.nutritionalInfo = {
        caloriesKcal: num('caloriesKcal'),
        proteinsGrams: num('proteinsGrams'),
        carbohydratesGrams: num('carbohydratesGrams'),
        fatsGrams: num('fatsGrams'),
        fibersGrams: num('fibersGrams'),
        sodiumMg: num('sodiumMg'),
      };
    }

    const problems = [];
    if (!payload.title) problems.push('o título');
    if (!(payload.prepTimeMinutes >= 1)) problems.push('o tempo de preparo');
    if (!(payload.servings >= 1)) problems.push('as porções');
    if (payload.ingredients.length === 0) problems.push('pelo menos um ingrediente');
    if (payload.instructions.length === 0) problems.push('pelo menos uma etapa de preparo');
    if (problems.length) {
      toast(`Falta preencher ${problems.join(', ')}.`, 'error');
      return;
    }
    if (!videoField.validate()) {
      toast('Confira o link do vídeo: ele precisa ser do YouTube.', 'error');
      videoField.focus();
      return;
    }

    await withBusy(document.getElementById('save-btn'), async () => {
      let saved;
      try {
        saved = await api.upsertRecipe(payload);
      } catch (error) {
        toast(messageFromError(error), 'error');
        return;
      }
      loadCategories({ refresh: true }).catch(() => {});
      // Foto escolhida antes de criar: vai agora. Se falhar, a receita já está salva e a
      // pessoa cai na edição para tentar de novo.
      const pendingImage = imageUpload.pending();
      if (pendingImage) {
        try {
          await api.uploadRecipeImage(saved.id, pendingImage);
          imageVersions.set(saved.id, Date.now());
        } catch (error) {
          toast(`Receita criada, mas a foto não foi: ${messageFromError(error)} Tente de novo aqui.`, 'error');
          navigate(`/recipes/${saved.id}/edit`);
          return;
        }
      }
      toast(isEditing ? 'Receita atualizada!' : 'Receita criada!', 'success');
      navigate(`/recipes/${saved.id}`);
    });
  });

}

/**
 * Foto da receita. Editando (`recipeId`), envia na hora. Criando (`recipeId` null), só
 * guarda o arquivo e mostra a prévia: `pending()` devolve o que enviar depois de criar.
 */
function bindImageUpload(recipeId) {
  const input = document.getElementById('image-input');
  const dropzone = document.getElementById('dropzone');
  const preview = document.getElementById('image-preview');
  let pendingFile = null;
  let previewUrl = null;

  async function upload(file) {
    if (!file) return;
    // Conferência rápida para dar feedback na hora; quem decide de verdade é o servidor.
    if (!IMAGE_TYPES.includes(file.type)) {
      toast('Use uma imagem JPEG, PNG ou WEBP.', 'error');
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      toast('A imagem passa de 5 MB. Escolha uma menor.', 'error');
      return;
    }

    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = URL.createObjectURL(file);
    preview.innerHTML = `<img src="${escapeHtml(previewUrl)}" alt="Prévia da nova foto" />`;
    if (!recipeId) {
      pendingFile = file;
      dropzone.querySelector('strong').textContent = 'Trocar foto';
      input.value = '';
      return;
    }
    dropzone.classList.add('is-over');
    dropzone.querySelector('strong').textContent = 'Enviando…';

    try {
      await api.uploadRecipeImage(recipeId, file);
      imageVersions.set(recipeId, Date.now());
      dropzone.querySelector('strong').textContent = 'Trocar foto';
      toast('Foto atualizada!', 'success');
    } catch (error) {
      dropzone.querySelector('strong').textContent = 'Tentar de novo';
      toast(messageFromError(error), 'error');
    } finally {
      dropzone.classList.remove('is-over');
      input.value = '';
    }
  }

  input.addEventListener('change', () => upload(input.files[0]));
  ['dragenter', 'dragover'].forEach((type) =>
    dropzone.addEventListener(type, (event) => {
      event.preventDefault();
      dropzone.classList.add('is-over');
    }),
  );
  ['dragleave', 'drop'].forEach((type) =>
    dropzone.addEventListener(type, () => dropzone.classList.remove('is-over')),
  );
  dropzone.addEventListener('drop', (event) => {
    event.preventDefault();
    upload(event.dataTransfer.files[0]);
  });
  return { pending: () => pendingFile };
}

// ---------- autenticação ----------

function authShell({ title, subtitle, body, art = {} }) {
  const perks = art.perks || [
    ['book', 'Receitas com tempo, porções e nutrição'],
    ['edit', 'Crie e organize as suas receitas'],
    ['lunchbox', 'Premium: marmitas da semana, lista de compras e a receita do dia no seu e-mail'],
    ['star', `Premium grátis por ${TRIAL_DAYS} dias, sem cadastrar cartão`],
  ];
  app.className = 'page auth';
  app.innerHTML = `
    <div class="auth__shell">
      <aside class="auth__art">
        <div>
          <span class="brand__mark">${icon('chef', { size: 20 })}</span>
          <h2>${art.title || 'Cozinhar bem começa com uma boa receita.'}</h2>
          <p>${art.text || 'Tudo o que você precisa para planejar, preparar e repetir os pratos que dão certo.'}</p>
        </div>
        <ul class="auth__perks">
          ${perks.map(([name, text]) => `<li>${icon(name, { size: 20 })}${text}</li>`).join('')}
        </ul>
      </aside>
      <div class="auth__form">
        <h1>${title}</h1>
        ${subtitle ? `<p>${subtitle}</p>` : ''}
        ${body}
      </div>
    </div>
  `;
  bindPasswordToggles(app);
}

function renderLogin() {
  authShell({
    title: 'Bom te ver de novo',
    subtitle: 'Entre para criar receitas e acessar o seu plano.',
    body: `
      <form id="login-form" class="form">
        <div class="field">
          <label for="email">E-mail</label>
          <input id="email" type="email" required autocomplete="email" placeholder="voce@exemplo.com" />
        </div>
        ${passwordFieldHtml({ id: 'password', label: 'Senha', autocomplete: 'current-password', minlength: false })}
        <div class="form-row-between">
          <span></span>
          <a href="#/forgot">Esqueci minha senha</a>
        </div>
        <button type="submit" class="btn btn--primary btn--block">Entrar</button>
      </form>
      <p class="auth__footer">Ainda não tem conta? <a href="#/signup">Criar conta</a></p>
    `,
  });

  document.getElementById('login-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const email = document.getElementById('email').value.trim();
    const password = document.getElementById('password').value;

    await withBusy(event.submitter, async () => {
      try {
        setSession(await api.login(email, password));
        planCache = undefined;
        shoppingAccessCache = undefined;
        await Promise.all([ensureCurrentUser(), fetchPlan()]);
        refreshTermsStatus();
        toast(`Bem-vindo${currentUser?.name ? `, ${firstName(currentUser.name)}` : ''}!`, 'success');
        navigate(takePendingInvitePath() || '/recipes');
      } catch (error) {
        toast(messageFromError(error), 'error');
      }
    });
  });
}

// ---------- link de parceiro ----------

const PARTNER_LINK_KEY = 'simchef.partnerLink';
const PARTNER_LINK_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const PARTNER_CODE_PATTERN = /^[a-z0-9][a-z0-9-]{2,31}$/;

/** Código do link guardado por até 7 dias (não é segredo: só diz por onde a pessoa chegou). */
function storedPartnerLink() {
  try {
    const saved = JSON.parse(localStorage.getItem(PARTNER_LINK_KEY) || 'null');
    if (!saved || !PARTNER_CODE_PATTERN.test(saved.code || '') || Date.now() - Number(saved.savedAt) > PARTNER_LINK_TTL_MS) {
      localStorage.removeItem(PARTNER_LINK_KEY);
      return null;
    }
    return saved;
  } catch {
    return null;
  }
}

function forgetPartnerLink() {
  try {
    localStorage.removeItem(PARTNER_LINK_KEY);
  } catch {
    // sem armazenamento: nada a apagar
  }
}

function partnerSignupNoticeHtml() {
  const partner = storedPartnerLink();
  if (!partner || partner.state !== 'offer' || !partner.premiumDays) return '';
  return `<div class="notice partner-notice">${icon('star', { size: 18 })}<span>Você veio por um convite: confirme o seu e-mail e ganhe <strong>${Number(partner.premiumDays)} dias de Premium</strong>, enquanto durar a promoção.</span></div>`;
}

async function renderPartnerLink(rawCode, navId) {
  const code = String(rawCode || '').toLowerCase();
  // Quem já tem conta não participa: segue para o app sem mensagem.
  if (!PARTNER_CODE_PATTERN.test(code) || isLoggedIn()) {
    location.replace('#/recipes');
    return;
  }

  app.innerHTML = '<div class="skeleton skeleton-plan"></div>';
  let view;
  try {
    view = await api.getPartnerLink(code);
  } catch {
    view = { state: 'none' };
  }
  if (isStaleNav(navId)) return;

  try {
    localStorage.setItem(
      PARTNER_LINK_KEY,
      JSON.stringify({ code, state: view.state, premiumDays: view.premiumDays || 0, savedAt: Date.now() }),
    );
  } catch {
    // sem armazenamento: a conta é criada sem o link
  }

  if (view.state === 'offer') {
    const days = Number(view.premiumDays);
    app.innerHTML = `
      <section class="invite-card section-card partner-card">
        <span class="invite-card__icon">${icon('star', { size: 30 })}</span>
        <h1>Você ganhou ${days} dias de Premium</h1>
        <p>Crie a sua conta e, quando confirmar o e-mail, o Premium já começa: marmitas da semana, lista de compras, a receita do dia no seu e-mail e mais. Sem cartão.</p>
        <p class="muted">Vale para contas novas, enquanto durar a promoção. Os ${days} dias ficam no lugar do teste grátis de ${TRIAL_DAYS} dias.</p>
        <div class="invite-card__actions">
          <a class="btn btn--primary" href="#/signup">${icon('check', { size: 18 })}Criar minha conta</a>
          <a class="btn btn--ghost" href="#/recipes">Ver receitas primeiro</a>
        </div>
      </section>`;
    return;
  }

  if (view.state === 'expired') {
    app.innerHTML = `
      <section class="invite-card section-card partner-card">
        <span class="invite-card__icon">${icon('alert', { size: 30 })}</span>
        <h1>Este link expirou</h1>
        <p>A promoção deste link já acabou. Mas você ainda pode criar a sua conta e testar o Premium grátis por ${TRIAL_DAYS} dias.</p>
        <div class="invite-card__actions">
          <a class="btn btn--primary" href="#/signup">Criar minha conta</a>
          <a class="btn btn--ghost" href="#/recipes">Ver receitas</a>
        </div>
      </section>`;
    return;
  }

  // Sem oferta (sem vagas, sem Premium, desligado ou desconhecido): sem mensagem.
  location.replace('#/recipes');
}

function renderPartnerPremiumWelcome({ days, until }) {
  authShell({
    title: 'E-mail confirmado!',
    subtitle: 'A sua conta está pronta.',
    art: {
      title: 'Presente liberado.',
      text: 'Aproveite o Premium para planejar a semana sem esforço.',
    },
    body: `
      <div class="notice partner-notice">${icon('star', { size: 18 })}<span>Você ganhou <strong>${Number(days)} dias de Premium</strong> pelo link de parceiro. Vale até ${escapeHtml(formatDate(until))}.</span></div>
      <a class="btn btn--primary btn--block" href="#/login">Entrar</a>
    `,
  });
}

// ---------- cadastro ----------

// Mesmas regras da API (CreateUserDto): conferidas aqui só para avisar na hora.
const NAME_MIN = 2;
const NAME_MAX = 100;
const MIN_AGE = 18;
const VALID_DDDS = new Set([
  11, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 24, 27, 28, 31, 32, 33, 34, 35, 37, 38, 41, 42,
  43, 44, 45, 46, 47, 48, 49, 51, 53, 54, 55, 61, 62, 63, 64, 65, 66, 67, 68, 69, 71, 73, 74,
  75, 77, 79, 81, 82, 83, 84, 85, 86, 87, 88, 89, 91, 92, 93, 94, 95, 96, 97, 98, 99,
]);
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const COMMON_PASSWORDS = /^(12345678|123456789|1234567890|password|senha123|senha1234|qwertyui|abcdefgh|abc12345|00000000|11111111|iloveyou|brasil123)$/i;

/** Mesma regra da API (isReservedName): ninguém se passa pela conta oficial. */
function isReservedName(name) {
  const normalized = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/1/g, 'i')
    .replace(/0/g, 'o')
    .replace(/3/g, 'e')
    .replace(/[^a-z]/g, '');
  return normalized.includes('simchef');
}

/** (11) 99999-9999 enquanto digita. */
function formatPhone(value) {
  const digits = value.replace(/\D/g, '').slice(0, 11);
  if (digits.length <= 2) return digits ? `(${digits}` : '';
  if (digits.length <= 7) return `(${digits.slice(0, 2)}) ${digits.slice(2)}`;
  return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
}

/** Data (AAAA-MM-DD) de quem faz `years` anos hoje. */
function isoDateYearsAgo(years) {
  const date = new Date();
  date.setFullYear(date.getFullYear() - years);
  return date.toISOString().slice(0, 10);
}

function ageFromIso(isoDate) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const birth = new Date(year, month - 1, day);
  if (birth.getFullYear() !== year || birth.getMonth() !== month - 1 || birth.getDate() !== day) return null;
  const today = new Date();
  let age = today.getFullYear() - year;
  if (today.getMonth() < month - 1 || (today.getMonth() === month - 1 && today.getDate() < day)) age--;
  return age;
}

/**
 * Força da senha (0 a 4), só para orientar: a regra da API é 8 a 128 caracteres, sem
 * exigir símbolo ou maiúscula (NIST 800-63B). Comprimento pesa mais que variedade, e
 * senha comum ou com o próprio nome/e-mail é sempre "fraca".
 */
function passwordStrength(password, { name = '', email = '' } = {}) {
  if (!password) return { level: 0, label: '' };
  if (password.length < 8) return { level: 1, label: 'Curta demais' };

  const lower = password.toLowerCase();
  const personal = [email.split('@')[0], ...name.split(/\s+/)]
    .map((part) => part.toLowerCase())
    .filter((part) => part.length >= 4);
  if (
    COMMON_PASSWORDS.test(password) ||
    /^(.)\1+$/.test(password) ||
    /^(0123|1234|abcd|qwer|asdf)/i.test(password) ||
    personal.some((part) => lower.includes(part))
  ) {
    return { level: 1, label: 'Fraca: fácil de adivinhar' };
  }

  const variety = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9\s]/, /\s/].filter((re) => re.test(password)).length;
  let level = 1;
  if (password.length >= 10 || variety >= 3) level++;
  if (password.length >= 14 || (password.length >= 10 && variety >= 3)) level++;
  if (password.length >= 18 || (password.length >= 12 && variety >= 3)) level++;
  return { level, label: ['', 'Fraca', 'Razoável', 'Boa', 'Forte'][level] };
}

function setFieldError(input, message) {
  const error = document.getElementById(`${input.id}-error`);
  input.setAttribute('aria-invalid', message ? 'true' : 'false');
  input.closest('.field')?.classList.toggle('field--invalid', Boolean(message));
  if (error) error.textContent = message || '';
  return !message;
}

function renderSignup() {
  const minBirth = isoDateYearsAgo(120);
  const maxBirth = isoDateYearsAgo(MIN_AGE);

  authShell({
    title: 'Criar conta',
    subtitle: 'Leva menos de um minuto. Todos os campos são obrigatórios.',
    art: {
      title: 'Bora pra cozinha?',
      text: 'Crie receitas, siga quem cozinha bem e monte as marmitas da semana.',
      perks: [
        ['book', 'Busca por ingredientes que você já tem'],
        ['users', 'Siga criadores e veja as novidades no feed'],
        ['shield', 'Seus dados de contato nunca aparecem para ninguém'],
        ['star', `Premium grátis por ${TRIAL_DAYS} dias, sem cadastrar cartão: marmitas da semana, lista de compras e mais`],
      ],
    },
    body: `
      ${partnerSignupNoticeHtml()}
      <form id="signup-form" class="form" novalidate>
        <div class="field">
          <label for="name">Nome</label>
          <input id="name" type="text" required minlength="${NAME_MIN}" maxlength="${NAME_MAX}" autocomplete="name" aria-describedby="name-hint name-error" />
          <span class="hint" id="name-hint">Aparece no seu perfil público, junto com o @.</span>
          <span class="field__error" id="name-error" aria-live="polite"></span>
        </div>
        <div class="field">
          <label for="username">Nome de usuário</label>
          <div class="input-prefix">
            <span class="input-prefix__symbol" aria-hidden="true">@</span>
            <input id="username" type="text" required minlength="3" maxlength="30" autocomplete="username" autocapitalize="none" spellcheck="false" inputmode="text" placeholder="ana.cozinha" aria-describedby="username-hint username-status" />
          </div>
          <span class="hint" id="username-hint">É como as pessoas acham você para seguir e convidar para parcerias. Dá para trocar depois.</span>
          <span class="username-status" id="username-status" aria-live="polite"></span>
        </div>
        <div class="field">
          <label for="email">E-mail</label>
          <input id="email" type="email" required maxlength="254" autocomplete="email" inputmode="email" placeholder="voce@exemplo.com" aria-describedby="email-hint email-error" />
          <span class="hint" id="email-hint">Enviamos um código para confirmar.</span>
          <span class="field__error" id="email-error" aria-live="polite"></span>
        </div>
        ${passwordFieldHtml({
          id: 'password',
          label: 'Senha',
          autocomplete: 'new-password',
          hint: 'Mínimo de 8 caracteres. Uma frase longa é mais forte que símbolos.',
          extra: `
            <div class="strength" id="password-strength" data-level="0" aria-live="polite">
              <div class="strength__bars" aria-hidden="true"><span></span><span></span><span></span><span></span></div>
              <span class="strength__label"></span>
            </div>
          `,
        })}
        ${passwordFieldHtml({ id: 'confirmPassword', label: 'Confirmar senha', autocomplete: 'new-password' })}
        <div class="grid-2">
          <div class="field">
            <label for="birthdate">Data de nascimento</label>
            <input id="birthdate" type="date" required min="${minBirth}" max="${maxBirth}" autocomplete="bday" aria-describedby="birthdate-hint birthdate-error" />
            <span class="hint" id="birthdate-hint">Só para maiores de ${MIN_AGE} anos.</span>
            <span class="field__error" id="birthdate-error" aria-live="polite"></span>
          </div>
          <div class="field">
            <label for="phoneNumber">Celular (com DDD)</label>
            <input id="phoneNumber" type="tel" required inputmode="numeric" maxlength="15" autocomplete="tel-national" placeholder="(11) 99999-9999" aria-describedby="phoneNumber-error" />
            <span class="field__error" id="phoneNumber-error" aria-live="polite"></span>
          </div>
        </div>

        <div class="terms-consent" id="terms-consent">
          <div class="terms-consent__head">
            <span class="terms-consent__icon">${icon('shield', { size: 20 })}</span>
            <div>
              <strong>Termos de Uso e Política de Privacidade</strong>
              <p id="terms-consent-status">Leia os dois documentos até o fim para liberar o aceite.</p>
            </div>
          </div>
          <button type="button" class="btn btn--soft btn--block" id="read-terms-btn">${icon('book', { size: 18 })}<span>Ler os termos</span></button>
          <label class="check terms-consent__check" id="terms-check-label">
            <input type="checkbox" id="isTermsAccepted" disabled aria-describedby="terms-consent-status isTermsAccepted-error" />
            <span>Li e aceito os <a href="#/terms" data-legal="terms">Termos de Uso</a> e a <a href="#/privacy" data-legal="privacy">Política de Privacidade</a>.</span>
          </label>
          <span class="field__error" id="isTermsAccepted-error" aria-live="polite"></span>
        </div>

        <button type="submit" class="btn btn--primary btn--block">Criar conta</button>
      </form>
      <p class="auth__footer">Já tem conta? <a href="#/login">Entrar</a></p>
    `,
  });

  const form = document.getElementById('signup-form');
  const fields = {
    name: document.getElementById('name'),
    email: document.getElementById('email'),
    password: document.getElementById('password'),
    confirmPassword: document.getElementById('confirmPassword'),
    birthdate: document.getElementById('birthdate'),
    phoneNumber: document.getElementById('phoneNumber'),
  };
  const usernameInput = document.getElementById('username');
  const usernameField = bindUsernameField(usernameInput, { status: document.getElementById('username-status') });
  // Sugere o @ a partir do nome até a pessoa mexer no campo.
  let usernameTouched = false;
  usernameInput.addEventListener('input', () => {
    usernameTouched = true;
  });
  fields.name.addEventListener('blur', () => {
    if (usernameTouched || usernameInput.value) return;
    const suggestion = usernameFromName(fields.name.value);
    if (suggestion.length >= 3) {
      usernameInput.value = suggestion;
      usernameField.check();
    }
  });
  const termsCheckbox = document.getElementById('isTermsAccepted');
  const termsStatus = document.getElementById('terms-consent-status');
  const readTermsButton = document.getElementById('read-terms-btn');
  const strength = document.getElementById('password-strength');

  // Estado do aceite: só vale para a versão que a pessoa leu de verdade.
  const consent = { read: new Set(), version: null };

  const validators = {
    name: () => {
      const value = fields.name.value.trim();
      if (!value) return 'Informe o seu nome.';
      if (value.length < NAME_MIN) return `O nome precisa ter pelo menos ${NAME_MIN} letras.`;
      if (value.length > NAME_MAX) return `Use no máximo ${NAME_MAX} caracteres.`;
      if (isReservedName(value)) return 'Esse nome é reservado à conta oficial do Sim, Chef!. Use o seu nome.';
      return '';
    },
    email: () => {
      const value = fields.email.value.trim();
      if (!value) return 'Informe o seu e-mail.';
      if (!EMAIL_PATTERN.test(value) || value.length > 254) return 'Esse e-mail não parece válido.';
      return '';
    },
    password: () => {
      const value = fields.password.value;
      if (!value) return 'Crie uma senha.';
      if (value.length < 8) return `Faltam ${8 - value.length} caractere(s) para o mínimo de 8.`;
      if (value.length > 128) return 'Use no máximo 128 caracteres.';
      if (!value.trim()) return 'A senha não pode ser só espaços.';
      return '';
    },
    confirmPassword: () => {
      if (!fields.confirmPassword.value) return 'Repita a senha.';
      return fields.confirmPassword.value === fields.password.value ? '' : 'As senhas não conferem.';
    },
    birthdate: () => {
      const value = fields.birthdate.value;
      if (!value) return 'Informe a data de nascimento.';
      const age = ageFromIso(value);
      if (age === null || age > 120 || age < 0) return 'Data inválida.';
      if (age < MIN_AGE) return `O Sim, Chef! é para maiores de ${MIN_AGE} anos.`;
      return '';
    },
    phoneNumber: () => {
      const digits = fields.phoneNumber.value.replace(/\D/g, '');
      if (!digits) return 'Informe o seu celular.';
      if (digits.length !== 11) return 'Use DDD + 9 dígitos, ex.: (11) 99999-9999.';
      if (!VALID_DDDS.has(Number(digits.slice(0, 2)))) return 'Esse DDD não existe.';
      if (digits[2] !== '9') return 'Celular começa com 9 depois do DDD.';
      return '';
    },
  };

  const validate = (key) => setFieldError(fields[key], validators[key]());

  // Valida ao sair do campo; depois do primeiro erro, corrige enquanto digita.
  Object.keys(fields).forEach((key) => {
    const input = fields[key];
    input.addEventListener('blur', () => {
      if (input.value) validate(key);
    });
    input.addEventListener('input', () => {
      if (input.getAttribute('aria-invalid') === 'true') validate(key);
    });
  });

  fields.phoneNumber.addEventListener('input', () => {
    fields.phoneNumber.value = formatPhone(fields.phoneNumber.value);
  });

  const updateStrength = () => {
    const result = passwordStrength(fields.password.value, {
      name: fields.name.value,
      email: fields.email.value,
    });
    strength.dataset.level = String(result.level);
    strength.querySelector('.strength__label').textContent = result.label;
  };
  fields.password.addEventListener('input', () => {
    updateStrength();
    if (fields.confirmPassword.value) validate('confirmPassword');
  });
  fields.name.addEventListener('input', updateStrength);
  fields.email.addEventListener('input', () => {
    updateStrength();
    // E-mail que já tinha conta: o aviso some ao trocar o endereço.
    document.getElementById('email-exists')?.remove();
  });

  function renderConsent() {
    const accepted = termsCheckbox.checked;
    const readBoth = consent.read.size === 2 && consent.version;
    termsCheckbox.disabled = !readBoth;
    document.getElementById('terms-consent').classList.toggle('is-accepted', accepted);
    readTermsButton.querySelector('span').textContent = readBoth ? 'Ler de novo' : consent.read.size ? 'Continuar a leitura' : 'Ler os termos';
    if (accepted) {
      termsStatus.textContent = `Aceitos: versão de ${formatLegalVersion(consent.version)}.`;
    } else if (readBoth) {
      termsStatus.textContent = 'Você leu os dois documentos. Marque a caixa para aceitar.';
    } else if (consent.read.size === 1) {
      termsStatus.textContent = 'Falta terminar a leitura de um dos documentos.';
    } else {
      termsStatus.textContent = 'Leia os dois documentos até o fim para liberar o aceite.';
    }
    if (accepted) setFieldError(termsCheckbox, '');
  }

  async function openReader(initial) {
    const result = await openLegalReader({
      initial,
      title: 'Antes de criar a conta',
      intro: 'Leia com calma: o aceite libera quando você chegar ao fim dos dois documentos.',
      alreadyRead: consent.read,
    });
    consent.read = result.read;
    if (result.version) consent.version = result.version;
    if (result.accepted) termsCheckbox.checked = true;
    renderConsent();
    (result.accepted ? form.querySelector('button[type="submit"]') : readTermsButton).focus();
  }

  readTermsButton.addEventListener('click', () => openReader('terms'));
  // Links dentro do texto do aceite abrem o leitor (sair da página perderia o formulário).
  document.querySelectorAll('#terms-check-label [data-legal]').forEach((link) =>
    link.addEventListener('click', (event) => {
      event.preventDefault();
      openReader(link.dataset.legal);
    }),
  );
  // Caixa ainda bloqueada: tocar no texto leva para a leitura em vez de não fazer nada.
  document.getElementById('terms-check-label').addEventListener('click', (event) => {
    if (termsCheckbox.disabled && !event.target.closest('[data-legal]')) {
      event.preventDefault();
      openReader(consent.read.has('terms') ? 'privacy' : 'terms');
    }
  });
  termsCheckbox.addEventListener('change', renderConsent);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const submitter = event.submitter || form.querySelector('button[type="submit"]');

    const invalid = Object.keys(fields).filter((key) => !validate(key));
    const termsOk = termsCheckbox.checked && consent.read.size === 2 && consent.version;
    if (!termsOk) {
      setFieldError(
        termsCheckbox,
        consent.read.size === 2 ? 'Marque a caixa para aceitar.' : 'Leia e aceite os termos para criar a conta.',
      );
    }
    if (invalid.length) {
      fields[invalid[0]].focus();
      return;
    }
    if (!(await usernameField.check())) {
      usernameInput.focus();
      return;
    }
    if (!termsOk) {
      (termsCheckbox.disabled ? readTermsButton : termsCheckbox).focus();
      return;
    }

    const payload = {
      name: fields.name.value.trim(),
      username: usernameField.value(),
      email: fields.email.value.trim(),
      password: fields.password.value,
      confirmPassword: fields.confirmPassword.value,
      birthdate: dateInputToBrDate(fields.birthdate.value),
      phoneNumber: fields.phoneNumber.value.trim(),
      isTermsAccepted: true,
      termsVersion: consent.version,
    };
    // Veio por um link de parceiro? A API decide se dá algo (só contas novas, com vaga).
    const partner = storedPartnerLink();
    if (partner) payload.partnerCode = partner.code;

    await withBusy(submitter, async () => {
      try {
        const created = await api.createUser(payload);
        pendingVerificationUserId = created.id;
        sessionStorage.setItem('pendingVerificationUserId', created.id);
        // O cadastro não dispara o código sozinho: pedimos o envio aqui.
        try {
          await api.resendVerificationOtp(created.id);
          toast('Conta criada! Enviamos um código para o seu e-mail.', 'success');
        } catch (sendError) {
          // 503: o código não saiu e a API já desfez o cadastro, liberando o e-mail.
          if (sendError.status === 503) {
            forgetPendingVerification();
            setFieldError(fields.email, sendError.message);
            fields.email.focus();
            return;
          }
          toast('Conta criada! Toque em "Reenviar código" para receber o código.', 'info');
        }
        navigate('/verify');
      } catch (error) {
        if (error.status === 409 && /nome de usuário/i.test(error.message || '')) {
          usernameField.markTaken(error.message);
          usernameInput.focus();
          return;
        }
        if (error.status === 400 && /nome de usuário/i.test(error.message || '')) {
          usernameField.markTaken(error.message);
          usernameInput.focus();
          return;
        }
        if (error.status === 409) {
          setFieldError(fields.email, 'Já existe uma conta com este e-mail.');
          if (!document.getElementById('email-exists')) {
            document.getElementById('email-error').insertAdjacentHTML(
              'afterend',
              '<span class="field__links" id="email-exists"><a href="#/login">Entrar</a> · <a href="#/forgot">Esqueci minha senha</a></span>',
            );
          }
          fields.email.focus();
          return;
        }
        if (/Termos de Uso foram atualizados/.test(error.message || '')) {
          // O texto mudou enquanto a pessoa preenchia: precisa ler a versão nova.
          consent.read = new Set();
          consent.version = null;
          termsCheckbox.checked = false;
          await loadLegal({ refresh: true }).catch(() => {});
          renderConsent();
          setFieldError(termsCheckbox, error.message);
          readTermsButton.focus();
          return;
        }
        toast(messageFromError(error), 'error');
      }
    });
  });

  renderConsent();
  // Adianta o download dos termos (falha aqui não atrapalha: o leitor tenta de novo).
  loadLegal().catch(() => {});
}

// ---------- termos de uso e privacidade ----------

async function renderLegalPage(docId, navId) {
  app.className = 'page legal-page';
  app.innerHTML = `<div class="legal-page__inner"><div class="skeleton legal-skeleton"></div><div class="skeleton legal-skeleton"></div></div>`;
  const legal = await loadLegal();
  if (isStaleNav(navId)) return;

  const doc = legal[docId];
  const other = docId === 'terms' ? { id: 'privacy', label: 'Política de Privacidade' } : { id: 'terms', label: 'Termos de Uso' };
  const needsAccept = isLoggedIn() && termsOutdated;

  app.innerHTML = `
    <div class="legal-page__inner">
      <a class="back-link" href="#/recipes">${icon('arrowLeft', { size: 18 })}Voltar</a>
      <header class="legal-page__head">
        <h1>${escapeHtml(doc.title)}</h1>
        <nav class="legal-page__switch" aria-label="Documentos legais">
          <a class="legal-switch__link ${docId === 'terms' ? 'is-active' : ''}" href="#/terms" ${docId === 'terms' ? 'aria-current="page"' : ''}>Termos de Uso</a>
          <a class="legal-switch__link ${docId === 'privacy' ? 'is-active' : ''}" href="#/privacy" ${docId === 'privacy' ? 'aria-current="page"' : ''}>Política de Privacidade</a>
        </nav>
      </header>
      ${needsAccept ? `<div class="legal-callout">${icon('shield', { size: 18 })}<span>Esta versão ainda não foi aceita pela sua conta.</span><button type="button" class="btn btn--primary btn--sm" id="legal-accept-btn">Ler e aceitar</button></div>` : ''}
      ${legalDocumentHtml(doc)}
      <p class="legal-page__other">Veja também: <a href="#/${other.id}">${other.label}</a></p>
    </div>
  `;
  document.getElementById('legal-accept-btn')?.addEventListener('click', async () => {
    if (await reacceptTerms(docId)) router();
  });
}

/** Aba Conta: qual versão foi aceita e atalhos para ler (e aceitar, se mudou). */
async function renderTermsSection(navId) {
  const section = document.getElementById('terms-section');
  if (!section) return;
  let legal = null;
  try {
    legal = await loadLegal();
  } catch {
    // sem a versão vigente, mostra só os links
  }
  if (isStaleNav(navId)) return;

  const acceptedVersion = currentUser?.termsVersion;
  const acceptedAt = currentUser?.termsAcceptedAt ? new Date(currentUser.termsAcceptedAt) : null;
  const upToDate = Boolean(legal && acceptedVersion === legal.version);
  const status = upToDate
    ? `Você aceitou a versão de ${formatLegalVersion(acceptedVersion)}${acceptedAt ? ` em ${acceptedAt.toLocaleDateString('pt-BR')}` : ''}.`
    : legal
      ? 'Há uma versão nova que a sua conta ainda não aceitou.'
      : 'Não foi possível conferir a versão agora.';

  section.innerHTML = `
    ${sectionHead('shield', 'Termos e privacidade', 'Para pedir acesso, correção ou exclusão dos seus dados, veja a seção 9 da Política de Privacidade.')}
    <p class="terms-status ${upToDate ? 'terms-status--ok' : 'terms-status--warn'}">${icon(upToDate ? 'check' : 'alert', { size: 18 })}<span>${escapeHtml(status)}</span></p>
    <div class="actions">
      ${legal && !upToDate ? '<button type="button" class="btn btn--primary" id="terms-reaccept-btn">Ler e aceitar</button>' : ''}
      <a class="btn btn--soft" href="#/terms">Termos de Uso</a>
      <a class="btn btn--soft" href="#/privacy">Política de Privacidade</a>
    </div>
  `;
  document.getElementById('terms-reaccept-btn')?.addEventListener('click', async () => {
    if (await reacceptTerms()) renderTermsSection(navId);
  });
}

function renderVerify() {
  const knownUser = Boolean(pendingVerificationUserId);
  authShell({
    title: 'Confirme seu e-mail',
    subtitle: 'Digite o código que enviamos para o seu e-mail.',
    art: {
      title: 'Falta pouco.',
      text: 'Confirmar o e-mail protege a sua conta e garante que você recebe a receita do dia.',
    },
    body: `
      <form id="verify-form" class="form">
        <div class="field" ${knownUser ? 'hidden' : ''}>
          <label for="userId">ID do usuário</label>
          <input id="userId" type="text" required value="${escapeHtml(pendingVerificationUserId || '')}" />
          <span class="hint">Aparece na resposta do cadastro.</span>
        </div>
        <div class="field">
          <label for="otp">Código</label>
          <input id="otp" class="otp-input" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="10" required />
        </div>
        <button type="submit" class="btn btn--primary btn--block">Confirmar</button>
        <button type="button" id="resend-btn" class="btn btn--ghost btn--block">Reenviar código</button>
      </form>
    `,
  });

  document.getElementById('verify-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const userId = document.getElementById('userId').value.trim();
    const otp = document.getElementById('otp').value.trim();

    await withBusy(event.submitter, async () => {
      try {
        const result = await api.verifyEmail(userId, otp);
        if (result.status === 'sucess') {
          sessionStorage.removeItem('pendingVerificationUserId');
          pendingVerificationUserId = null;
          // A conta já existe: o código do parceiro não serve mais para nada.
          forgetPartnerLink();
          if (result.partnerPremium) {
            renderPartnerPremiumWelcome(result.partnerPremium);
            return;
          }
          toast('E-mail confirmado! Agora é só entrar.', 'success');
          navigate('/login');
        } else {
          toast('Código inválido.', 'error');
        }
      } catch (error) {
        toast(messageFromError(error), 'error');
      }
    });
  });

  document.getElementById('resend-btn').addEventListener('click', async (event) => {
    const userId = document.getElementById('userId').value.trim();
    if (!userId) {
      toast('Informe o ID do usuário primeiro.', 'error');
      return;
    }
    await withBusy(event.currentTarget, async () => {
      try {
        await api.resendVerificationOtp(userId);
        toast('Código reenviado.', 'success');
      } catch (error) {
        if (error.status === 503) {
          // O cadastro foi desfeito pela API: volta para criar a conta de novo.
          forgetPendingVerification();
          toast(error.message, 'error');
          navigate('/signup');
          return;
        }
        toast(messageFromError(error), 'error');
      }
    });
  });
}

function renderForgot() {
  authShell({
    title: 'Esqueceu a senha?',
    subtitle: 'Enviamos um link para você criar uma nova. Ele vale por 30 minutos e funciona uma vez só.',
    art: {
      title: 'Acontece com todo mundo.',
      text: 'Em instantes você volta para a cozinha.',
    },
    body: `
      <form id="request-form" class="form">
        <div class="field">
          <label for="request-email">E-mail da conta</label>
          <input id="request-email" type="email" required autocomplete="email" placeholder="voce@exemplo.com" />
        </div>
        <button type="submit" class="btn btn--primary btn--block">Enviar link</button>
      </form>
      <p class="auth__footer"><a href="#/login">Voltar para o login</a></p>
    `,
  });

  document.getElementById('request-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const email = document.getElementById('request-email').value.trim();
    await withBusy(event.submitter, async () => {
      try {
        await api.requestForgetPassword(email);
        app.querySelector('.auth__form').innerHTML = `
          <div class="message-card__icon message-card__icon--success message-card__icon--start">${icon('mail', { size: 32 })}</div>
          <h1>Confira seu e-mail</h1>
          <p class="auth__lead">Se houver uma conta com esse endereço, o link chega em instantes. Não esqueça de olhar o spam.</p>
          <p class="auth__footer"><a href="#/login">Voltar para o login</a></p>
        `;
      } catch (error) {
        toast(messageFromError(error), 'error');
      }
    });
  });
}

function renderResetPassword(query) {
  const token = takeEmailToken(query, '/reset-password');

  authShell({
    title: 'Criar nova senha',
    subtitle: 'Uma frase longa é mais segura que uma senha curta cheia de símbolos.',
    art: { title: 'Senha nova, conta segura.', text: 'Depois de salvar, todas as sessões abertas são encerradas.' },
    body: `
      <form id="reset-form" class="form">
        ${passwordFieldHtml({ id: 'new-password', label: 'Nova senha', autocomplete: 'new-password', hint: 'Mínimo de 8 caracteres.' })}
        ${passwordFieldHtml({ id: 'confirm-password', label: 'Confirmar nova senha', autocomplete: 'new-password' })}
        <button type="submit" class="btn btn--primary btn--block">Salvar nova senha</button>
      </form>
    `,
  });

  document.getElementById('reset-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const password = document.getElementById('new-password').value;
    const confirmPassword = document.getElementById('confirm-password').value;
    if (password !== confirmPassword) {
      toast('As senhas não conferem.', 'error');
      return;
    }

    await withBusy(event.submitter, async () => {
      try {
        await api.resetPassword(token, password, confirmPassword);
        clearSession();
        toast('Senha redefinida! Entre com a nova senha.', 'success');
        navigate('/login');
      } catch (error) {
        toast(messageFromError(error), 'error');
      }
    });
  });
}

// ---------- social: seguir, perfis e feed ----------

const SOCIAL_TABS = [
  { key: 'feed', label: 'Feed', iconName: 'rss', href: '#/social' },
  { key: 'people', label: 'Pessoas', iconName: 'search', href: '#/social/people' },
  { key: 'following', label: 'Seguindo', iconName: 'userCheck', href: '#/social/following' },
  { key: 'followers', label: 'Seguidores', iconName: 'users', href: '#/social/followers' },
];

const lastPeopleSearch = { q: '' };

function relativeTime(value) {
  const seconds = (new Date(value).getTime() - Date.now()) / 1000;
  const rtf = new Intl.RelativeTimeFormat('pt-BR', { numeric: 'auto' });
  const units = [['year', 31536000], ['month', 2592000], ['week', 604800], ['day', 86400], ['hour', 3600], ['minute', 60]];
  for (const [unit, size] of units) {
    if (Math.abs(seconds) >= size) return rtf.format(Math.round(seconds / size), unit);
  }
  return 'agora há pouco';
}

function countText(value, one, many) {
  const n = Number(value) || 0;
  return `${n} ${n === 1 ? one : many}`;
}

function followButtonHtml(person, { small = false } = {}) {
  if (person.isMe) return '';
  if (!person.isFollowing && person.canFollow === false) return '';
  const following = Boolean(person.isFollowing);
  return `<button type="button" class="btn ${small ? 'btn--sm' : ''} ${following ? 'btn--soft' : 'btn--primary'} follow-btn" data-follow="${escapeHtml(person.id)}" data-following="${following}" aria-pressed="${following}">${icon(following ? 'userCheck' : 'userPlus', { size: 16 })}<span>${following ? 'Seguindo' : 'Seguir'}</span></button>`;
}

function setFollowButtonState(button, following) {
  button.dataset.following = String(following);
  button.setAttribute('aria-pressed', String(following));
  button.classList.toggle('btn--soft', following);
  button.classList.toggle('btn--primary', !following);
  button.innerHTML = `${icon(following ? 'userCheck' : 'userPlus', { size: 16 })}<span>${following ? 'Seguindo' : 'Seguir'}</span>`;
}

/** Liga os botões Seguir/Seguindo de um trecho da página. `onChange(id, following, result)`. */
function bindFollowButtons(root, onChange) {
  root.querySelectorAll('[data-follow]').forEach((button) =>
    button.addEventListener('click', async (event) => {
      event.preventDefault();
      event.stopPropagation();
      const id = button.dataset.follow;
      const following = button.dataset.following === 'true';
      button.disabled = true;
      try {
        const result = following ? await api.unfollow(id) : await api.follow(id);
        root.querySelectorAll(`[data-follow="${CSS.escape(id)}"]`).forEach((other) => setFollowButtonState(other, !following));
        toast(following ? 'Você deixou de seguir.' : 'Pronto! As receitas novas aparecem no seu feed.', following ? 'info' : 'success');
        onChange?.(id, !following, result);
      } catch (error) {
        toast(messageFromError(error), 'error');
      } finally {
        button.disabled = false;
      }
    }),
  );
}

/** Avatar: iniciais, ou o chapéu da marca na conta oficial. */
function avatarContent(entity) {
  return entity?.official === true ? icon('chef', { size: 18 }) : escapeHtml(initials(entity?.name || ''));
}

/** Marca da conta oficial (a API só manda `official: true` para ela). */
function officialMarkHtml(entity) {
  return entity?.official === true
    ? `<span class="official-mark" title="Conta oficial do Sim, Chef!">${icon('check', { size: 11 })}<span class="sr-only">Conta oficial</span></span>`
    : '';
}

function personRowHtml(person, { removable = false } = {}) {
  const visible = person.profileVisible !== false;
  const name = `<strong class="person__name">${escapeHtml(person.name)}</strong>${officialMarkHtml(person)}`;
  return `
    <li class="person" data-person="${escapeHtml(person.id)}">
      <span class="avatar avatar--sm" aria-hidden="true">${avatarContent(person)}</span>
      <div class="person__body">
        ${visible ? `<a class="person__link" href="#/social/users/${escapeHtml(person.id)}">${name}</a>` : `${name}<span class="person__private">${icon('lock', { size: 12 })}perfil privado</span>`}
        <span class="person__meta">${person.username ? `${handleHtml(person.username)} · ` : ''}${countText(person.counts?.recipes, 'receita', 'receitas')} · ${countText(person.counts?.followers, 'seguidor', 'seguidores')}${person.followsYou ? ' · <span class="person__badge">segue você</span>' : ''}</span>
      </div>
      <div class="person__actions">
        ${followButtonHtml({ ...person, canFollow: person.canFollow ?? visible }, { small: true })}
        ${removable ? `<button type="button" class="btn btn--ghost btn--sm" data-remove-follower="${escapeHtml(person.id)}" aria-label="Remover ${escapeHtml(person.name)} dos seus seguidores">Remover</button>` : ''}
      </div>
    </li>
  `;
}

function peopleListHtml(items, options) {
  return `<ul class="people">${items.map((person) => personRowHtml(person, options)).join('')}</ul>`;
}

// ---------- rolagem infinita e "voltar ao topo" (aba Social) ----------

/** Quão antes do fim da lista a próxima página começa a carregar. */
const INFINITE_PRELOAD_PX = 600;

/**
 * Acrescenta itens a `list`: `renderBatch(items)` devolve `{ html, bind }`, e `bind(node)`
 * liga os botões de cada elemento novo (sem religar os que já estavam na tela).
 */
async function appendBatch(list, items, renderBatch) {
  const { html, bind } = await renderBatch(items);
  const template = document.createElement('template');
  template.innerHTML = html.trim();
  const nodes = [...template.content.children];
  list.append(...nodes);
  if (bind) nodes.forEach((node) => bind(node));
  return nodes;
}

/**
 * Rolagem infinita: quando o fim da lista chega perto da tela, busca a próxima página.
 * - Itens repetidos são ignorados (o feed pode mudar enquanto a pessoa rola).
 * - Erro não fica tentando sozinho: mostra "Tentar de novo".
 * - Para ao trocar de página (navId) ou quando a lista sai da tela.
 */
function infiniteScroll({ navId, list, firstPage, loadPage, renderBatch, endText = 'Você chegou ao fim.', onLoaded }) {
  const seen = new Set(firstPage.items.map((item) => item.id));
  const limit = firstPage.limit;
  let page = firstPage.page;
  let loaded = firstPage.items.length;
  let total = firstPage.total;
  let loading = false;
  let paused = false;
  let done = false;

  list.insertAdjacentHTML(
    'afterend',
    `<div class="infinite" aria-live="polite"><div class="infinite__sentinel"></div><div class="infinite__status"></div></div>`,
  );
  const wrap = list.nextElementSibling;
  const sentinel = wrap.querySelector('.infinite__sentinel');
  const status = wrap.querySelector('.infinite__status');
  const stale = () => isStaleNav(navId) || !list.isConnected;
  const nearEnd = () => sentinel.getBoundingClientRect().top < window.innerHeight + INFINITE_PRELOAD_PX;

  const observer = new IntersectionObserver(
    (entries) => {
      if (entries.some((entry) => entry.isIntersecting)) next();
    },
    { rootMargin: `0px 0px ${INFINITE_PRELOAD_PX}px 0px` },
  );

  function finish() {
    done = true;
    observer.disconnect();
    status.innerHTML = page > 1 ? `<p class="infinite__end">${escapeHtml(endText)}</p>` : '';
  }

  async function next() {
    if (loading || paused || done) return;
    if (stale()) {
      observer.disconnect();
      return;
    }
    loading = true;
    status.innerHTML = '<p class="infinite__loading"><span class="infinite__spinner" aria-hidden="true"></span>Carregando mais…</p>';
    try {
      const result = await loadPage(page + 1);
      if (stale()) {
        observer.disconnect();
        return;
      }
      page = result.page;
      total = result.total;
      // Até onde a lista do servidor já foi lida (pelo número da página, não pelo que veio:
      // depois de um forget() a mesma página volta, e os repetidos são filtrados abaixo).
      loaded = Math.min(total, result.page * limit);
      const fresh = result.items.filter((item) => !seen.has(item.id));
      fresh.forEach((item) => seen.add(item.id));
      if (fresh.length) await appendBatch(list, fresh, renderBatch);
      if (stale()) return;
      onLoaded?.(seen.size);
      status.innerHTML = '';
      if (result.items.length < limit || loaded >= total) finish();
    } catch (error) {
      if (stale()) return;
      paused = true;
      status.innerHTML = `
        <p class="infinite__error">${escapeHtml(error.status === 429 ? 'Muitas requisições em pouco tempo. Espere um pouco.' : 'Não deu para carregar mais.')}</p>
        <button type="button" class="btn btn--soft btn--sm" data-infinite-retry>Tentar de novo</button>
      `;
      status.querySelector('[data-infinite-retry]').addEventListener('click', () => {
        paused = false;
        next();
      });
    } finally {
      loading = false;
    }
    // A página nova pode não ter enchido a tela: continua sem esperar outra rolagem.
    if (!done && !paused && !stale() && nearEnd()) next();
  }

  if (firstPage.items.length < limit || loaded >= total) finish();
  else observer.observe(sentinel);

  return {
    /** Item tirado da lista na tela (ex.: deixou de seguir): ajusta a conta do offset. */
    forget(count = 1) {
      loaded = Math.max(0, loaded - count);
      total = Math.max(0, total - count);
      // Volta para a página que agora contém o próximo item: o que estava logo depois do
      // removido subiu uma posição e, sem isso, ficava de fora.
      page = Math.floor(loaded / limit);
    },
  };
}

/** Botão flutuante "voltar ao topo": aparece depois de rolar um pouco. Some ao navegar. */
function mountBackToTop() {
  document.querySelector('.back-to-top')?.remove();
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'back-to-top';
  button.dataset.portal = '';
  button.setAttribute('aria-label', 'Voltar ao topo');
  button.title = 'Voltar ao topo';
  button.innerHTML = icon('arrowUp', { size: 20 });
  document.body.appendChild(button);

  const update = () => {
    if (!button.isConnected) {
      window.removeEventListener('scroll', update);
      return;
    }
    button.classList.toggle('is-visible', window.scrollY > window.innerHeight * 0.8);
  };
  window.addEventListener('scroll', update, { passive: true });
  update();

  button.addEventListener('click', () => {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' });
    // Leva o foco junto (teclado e leitor de tela voltam para o começo da página).
    app.focus({ preventScroll: true });
  });
}

async function renderSocial(navId = currentNavId, tab = 'feed') {
  if (!requireAuthOrRedirect()) return;
  if (!SOCIAL_TABS.some((item) => item.key === tab)) tab = 'feed';
  await ensureCurrentUser();
  if (isStaleNav(navId)) return;
  renderChrome();

  app.innerHTML = `
    <div class="page-header">
      <div class="page-header__text">
        <h1>Social</h1>
        <p>Siga quem cozinha e acompanhe as receitas novas no seu feed.</p>
      </div>
    </div>
    <nav class="tabs" aria-label="Seções do social">
      ${SOCIAL_TABS.map((item) => `<a class="tabs__item ${item.key === tab ? 'is-active' : ''}" href="${item.href}" ${item.key === tab ? 'aria-current="page"' : ''}>${icon(item.iconName, { size: 17 })}${item.label}</a>`).join('')}
    </nav>
    <div id="social-content">${skeletonGridHtml(3)}</div>
  `;
  mountBackToTop();

  if (tab === 'feed') return renderSocialFeed(navId);
  if (tab === 'people') return renderSocialPeople(navId);
  return renderSocialConnections(tab, navId);
}

async function suggestionsHtml(navId) {
  const { items } = await api.socialSuggestions();
  if (isStaleNav(navId) || items.length === 0) return '';
  return `
    <section class="section-card social-suggestions">
      ${sectionHead('userPlus', 'Criadores para seguir', 'Quem mais publica receitas por aqui.')}
      ${peopleListHtml(items)}
    </section>
  `;
}

function feedItemHtml(recipe, owned) {
  return `
    <article class="feed-item">
      <header class="feed-item__head">
        <span class="avatar avatar--sm" aria-hidden="true">${avatarContent(recipe.author)}</span>
        <span class="feed-item__text">
          <a href="#/social/users/${escapeHtml(recipe.author.id)}"><strong>${escapeHtml(recipe.author.name)}</strong>${officialMarkHtml(recipe.author)}</a>
          ${recipe.activity === 'UPDATED' ? 'atualizou uma receita' : 'publicou uma receita'}
          <time datetime="${escapeHtml(new Date(recipe.activityAt).toISOString())}">${escapeHtml(relativeTime(recipe.activityAt))}</time>
        </span>
      </header>
      ${recipeCardHtml(recipe, owned, { showOwnBadge: false })}
    </article>`;
}

/** Cartões de receita com favoritas e "é minha" buscadas só para o lote novo. */
function recipeBatchRenderer(itemHtml) {
  return async (items) => {
    const ids = items.map((recipe) => recipe.id);
    const [owned, favorites] = await Promise.all([fetchOwnedIds(ids), fetchFavoriteIds(ids)]);
    return {
      html: items.map((recipe) => itemHtml(recipe, owned)).join(''),
      bind: (node) => bindFavoriteButtons(node, favorites),
    };
  };
}

async function renderSocialFeed(navId) {
  const container = document.getElementById('social-content');
  const firstPage = await api.socialFeed(1, 12);
  if (isStaleNav(navId)) return;

  if (firstPage.items.length === 0) {
    container.innerHTML = `
      ${emptyStateHtml({ iconName: 'rss', title: 'Seu feed está vazio', text: 'Siga criadores de receitas: o que eles publicarem ou atualizarem aparece aqui.', action: '<a class="btn btn--primary" href="#/social/people">Encontrar pessoas</a>' })}
      ${await suggestionsHtml(navId)}
    `;
    if (isStaleNav(navId)) return;
    bindFollowButtons(container);
    return;
  }

  const renderBatch = recipeBatchRenderer(feedItemHtml);
  container.innerHTML = '<div class="recipe-grid feed" id="feed-list"></div>';
  const list = document.getElementById('feed-list');
  await appendBatch(list, firstPage.items, renderBatch);
  if (isStaleNav(navId)) return;
  infiniteScroll({
    navId,
    list,
    firstPage,
    loadPage: (page) => api.socialFeed(page, 12),
    renderBatch,
    endText: 'Você viu todas as novidades de quem você segue.',
  });
}

async function renderSocialPeople(navId) {
  const container = document.getElementById('social-content');
  container.innerHTML = `
    <form id="people-search" class="people-search" role="search">
      <div class="search__field">
        ${icon('search', { size: 18 })}
        <input id="people-q" type="search" minlength="2" maxlength="50" autocapitalize="none" placeholder="Buscar pelo nome ou @" aria-label="Buscar pessoas pelo nome ou pelo @" value="${escapeHtml(lastPeopleSearch.q)}" />
      </div>
      <button type="submit" class="btn btn--primary">Buscar</button>
    </form>
    <p class="hint people-search__hint">Só aparecem perfis públicos, com nome e @: e-mail e telefone nunca são mostrados. Comece com @ para buscar só pelo nome de usuário.</p>
    <div id="people-results"></div>
  `;
  const results = document.getElementById('people-results');

  const renderPeople = async (items) => ({
    html: items.map((person) => personRowHtml(person)).join(''),
    bind: (node) => bindFollowButtons(node),
  });

  async function search() {
    const q = lastPeopleSearch.q;
    if (q.length < 2) {
      results.innerHTML = await suggestionsHtml(navId);
      bindFollowButtons(results);
      return;
    }
    results.innerHTML = '<div class="skeleton skeleton-plan"></div>';
    try {
      const result = await api.searchPeople(q, 1);
      // Outra busca começou enquanto esta carregava: descarta esta.
      if (isStaleNav(navId) || q !== lastPeopleSearch.q) return;
      if (!result.items.length) {
        results.innerHTML = emptyStateHtml({ iconName: 'users', title: 'Ninguém encontrado', text: 'Tente outra parte do nome ou o @. Perfis privados não aparecem na busca.' });
        return;
      }
      results.innerHTML = `<p class="toolbar__info"><strong>${result.total}</strong> ${result.total === 1 ? 'pessoa' : 'pessoas'}</p><ul class="people" id="people-list"></ul>`;
      const list = document.getElementById('people-list');
      await appendBatch(list, result.items, renderPeople);
      infiniteScroll({
        navId,
        list,
        firstPage: result,
        loadPage: (page) => api.searchPeople(q, page),
        renderBatch: renderPeople,
        endText: 'Essas são todas as pessoas encontradas.',
      });
    } catch (error) {
      results.innerHTML = emptyStateHtml({ iconName: 'alert', title: 'Não deu para buscar agora', text: error.status === 429 ? 'Muitas buscas em pouco tempo. Espere um minuto.' : messageFromError(error) });
    }
  }

  document.getElementById('people-search').addEventListener('submit', (event) => {
    event.preventDefault();
    const q = document.getElementById('people-q').value.trim();
    if (q.length === 1) {
      toast('Digite pelo menos 2 letras do nome ou do @.', 'error');
      return;
    }
    lastPeopleSearch.q = q;
    search();
  });
  await search();
}

function connectionsEmptyHtml(kind) {
  return kind === 'following'
    ? emptyStateHtml({ iconName: 'userCheck', title: 'Você ainda não segue ninguém', text: 'Encontre criadores pelo nome ou pelas sugestões.', action: '<a class="btn btn--primary" href="#/social/people">Encontrar pessoas</a>' })
    : emptyStateHtml({ iconName: 'users', title: 'Ninguém segue você ainda', text: 'Publique receitas: quem gostar pode seguir você e acompanhar as novidades.', action: '<a class="btn btn--primary" href="#/recipes/new">Publicar receita</a>' });
}

function connectionsCountText(kind, total) {
  return `<strong>${Number(total)}</strong> ${kind === 'following' ? (total === 1 ? 'pessoa seguida' : 'pessoas seguidas') : total === 1 ? 'seguidor' : 'seguidores'}`;
}

async function renderSocialConnections(kind, navId) {
  const container = document.getElementById('social-content');
  const firstPage = await api.socialConnections(kind, 1);
  if (isStaleNav(navId)) return;

  if (firstPage.items.length === 0) {
    container.innerHTML = connectionsEmptyHtml(kind);
    return;
  }

  let total = firstPage.total;
  let scroller = null;
  container.innerHTML = `
    <p class="toolbar__info" id="connections-count">${connectionsCountText(kind, total)}</p>
    <ul class="people" id="connections-list"></ul>
  `;
  const list = document.getElementById('connections-list');

  /** Tira a pessoa da lista na hora, sem recarregar (a rolagem continua de onde estava). */
  function dropRow(row) {
    row.remove();
    total = Math.max(0, total - 1);
    scroller?.forget();
    document.getElementById('connections-count').innerHTML = connectionsCountText(kind, total);
    if (!list.querySelector('.person')) container.innerHTML = connectionsEmptyHtml(kind);
  }

  const renderBatch = async (items) => ({
    html: items.map((person) => personRowHtml(person, { removable: kind === 'followers' })).join(''),
    bind: (node) => {
      bindFollowButtons(node, (id, following) => {
        if (kind === 'following' && !following) dropRow(node);
      });
      node.querySelector('[data-remove-follower]')?.addEventListener('click', async (event) => {
        const button = event.currentTarget;
        const name = node.querySelector('.person__name').textContent;
        const confirmed = await confirmDialog({
          title: `Remover ${name} dos seus seguidores?`,
          message: 'A pessoa não é avisada. Se o seu perfil for público, ela pode seguir você de novo.',
          confirmLabel: 'Remover',
          danger: true,
          iconName: 'users',
        });
        if (!confirmed) return;
        try {
          await api.removeFollower(button.dataset.removeFollower);
          toast('Seguidor removido.', 'success');
          dropRow(node);
        } catch (error) {
          toast(messageFromError(error), 'error');
        }
      });
    },
  });

  await appendBatch(list, firstPage.items, renderBatch);
  if (isStaleNav(navId)) return;
  scroller = infiniteScroll({
    navId,
    list,
    firstPage,
    loadPage: (page) => api.socialConnections(kind, page),
    renderBatch,
    endText: kind === 'following' ? 'Essas são todas as pessoas que você segue.' : 'Esses são todos os seus seguidores.',
  });
}

async function renderSocialProfile(userId, navId, initialTab = 'recipes') {
  let tab = initialTab;
  if (!requireAuthOrRedirect()) return;
  await ensureCurrentUser();
  if (isStaleNav(navId)) return;
  renderChrome();

  let profile;
  try {
    profile = await api.socialProfile(userId);
  } catch (error) {
    if (isStaleNav(navId)) return;
    app.innerHTML = emptyStateHtml({
      iconName: 'users',
      title: error.status === 404 ? 'Perfil não encontrado' : 'Não deu para abrir o perfil',
      text: error.status === 404 ? 'A pessoa pode ter deixado o perfil privado ou a conta não existe mais.' : messageFromError(error),
      action: '<a class="btn btn--primary" href="#/social/people">Buscar pessoas</a>',
    });
    return;
  }
  if (isStaleNav(navId)) return;

  const since = new Date(profile.memberSince).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
  app.innerHTML = `
    <section class="social-profile">
      <span class="avatar avatar--xl" aria-hidden="true">${avatarContent(profile)}</span>
      <div class="social-profile__info">
        <h1>${escapeHtml(profile.name)}${officialMarkHtml(profile)}</h1>
        ${profile.username ? `<p class="social-profile__handle">${handleHtml(profile.username)}</p>` : ''}
        ${profile.official ? '<p class="social-profile__official">Conta oficial. Receitas da curadoria do Sim, Chef!</p>' : ''}
        <p class="social-profile__since">No Sim, Chef! desde ${escapeHtml(since)}${profile.followsYou ? ' · <span class="person__badge">segue você</span>' : ''}</p>
        <ul class="social-profile__counts">
          <li><strong>${Number(profile.counts.recipes)}</strong>${profile.counts.recipes === 1 ? 'receita' : 'receitas'}</li>
          <li><strong id="followers-count">${Number(profile.counts.followers)}</strong>${profile.counts.followers === 1 ? 'seguidor' : 'seguidores'}</li>
          <li><strong>${Number(profile.counts.following)}</strong>seguindo</li>
        </ul>
      </div>
      <div class="social-profile__actions">
        ${profile.isMe
          ? `<span class="badge badge--neutral">${icon(profile.profilePublic ? 'globe' : 'lock', { size: 12 })}${profile.profilePublic ? 'Perfil público' : 'Perfil privado'}</span><a class="btn btn--soft btn--sm" href="#/profile">Privacidade</a>`
          : followButtonHtml(profile)}
      </div>
    </section>
    <div class="tabs product-tabs social-profile-tabs" role="tablist" aria-label="O que ver no perfil">
      ${[
        ['recipes', 'book', profile.isMe ? 'Suas receitas' : 'Receitas', profile.counts.recipes],
        ['products', 'appliance', profile.isMe ? 'Suas análises' : 'Análises', profile.counts.products],
      ]
        .map(
          ([key, iconName, label, count]) =>
            `<button type="button" role="tab" class="tabs__item ${tab === key ? 'is-active' : ''}" aria-selected="${tab === key}" aria-controls="social-profile-content" data-profile-tab="${key}">${icon(iconName, { size: 17 })}${label}${typeof count === 'number' ? ` <span class="social-profile-tabs__count">${count}</span>` : ''}</button>`,
        )
        .join('')}
    </div>
    <div id="social-profile-content" role="tabpanel">${skeletonGridHtml(3)}</div>
  `;
  mountBackToTop();
  bindFollowButtons(app, (id, following, result) => {
    if (typeof result?.followersCount === 'number') document.getElementById('followers-count').textContent = result.followersCount;
    else if (!following) {
      const el = document.getElementById('followers-count');
      el.textContent = Math.max(0, Number(el.textContent) - 1);
    }
  });

  // Trocar de aba redesenha só a lista; a carga anterior, se ainda estiver chegando, desiste.
  let tabRenderId = 0;
  const showTab = async (key) => {
    const renderId = ++tabRenderId;
    const stale = () => isStaleNav(navId) || renderId !== tabRenderId;
    app.querySelectorAll('[data-profile-tab]').forEach((button) => {
      const active = button.dataset.profileTab === key;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', String(active));
    });
    // O endereço guarda a aba (voltar e compartilhar caem nela), sem recarregar a página.
    const hash = `#/social/users/${encodeURIComponent(userId)}${key === 'products' ? '/analises' : ''}`;
    if (location.hash !== hash) history.replaceState(history.state, '', hash);

    const container = document.getElementById('social-profile-content');
    container.innerHTML = skeletonGridHtml(3);
    if (key === 'products') {
      await renderAuthorProducts(productCtx(), container, { userId, isMe: profile.isMe, name: profile.name, navId, isStale: stale });
    } else {
      await renderProfileRecipes(container, { userId, profile, navId, stale });
    }
  };
  app.querySelectorAll('[data-profile-tab]').forEach((button) =>
    button.addEventListener('click', () => {
      if (button.dataset.profileTab !== tab) {
        tab = button.dataset.profileTab;
        showTab(tab).catch(() => {});
      }
    }),
  );
  await showTab(tab);
}

/** Aba "Receitas" do perfil. */
async function renderProfileRecipes(container, { userId, profile, navId, stale }) {
  let firstPage;
  try {
    firstPage = await api.socialUserRecipes(userId, 1);
  } catch (error) {
    if (stale()) return;
    container.innerHTML = emptyStateHtml({ iconName: 'alert', title: 'Não deu para carregar', text: messageFromError(error) });
    return;
  }
  if (stale()) return;
  if (firstPage.items.length === 0) {
    container.innerHTML = emptyStateHtml({ iconName: 'book', title: 'Nenhuma receita publicada ainda', text: profile.isMe ? 'As receitas que você publicar aparecem aqui.' : 'Siga para ver quando sair a primeira.' });
    return;
  }
  const renderBatch = recipeBatchRenderer((recipe, owned) => recipeCardHtml(recipe, owned, { showOwnBadge: false }));
  container.innerHTML = '<div class="recipe-grid" id="profile-recipe-list"></div>';
  const list = document.getElementById('profile-recipe-list');
  await appendBatch(list, firstPage.items, renderBatch);
  if (stale()) return;
  infiniteScroll({
    navId,
    list,
    firstPage,
    loadPage: (page) => api.socialUserRecipes(userId, page),
    renderBatch,
    endText: profile.isMe ? 'Essas são todas as suas receitas.' : `Essas são todas as receitas de ${profile.name}.`,
  });
}

/**
 * "Por Fulano · Seguir" na página da receita (logado e perfil visível), com os parceiros
 * que aceitaram a collab. Quem é parceiro pode sair da parceria por aqui.
 */
async function renderRecipeAuthor(recipeId, navId) {
  if (!isLoggedIn()) return;
  let author;
  let collaborators;
  try {
    ({ author, collaborators = [] } = await api.recipeAuthor(recipeId));
  } catch {
    return;
  }
  const slot = document.getElementById('recipe-author');
  if (isStaleNav(navId) || !slot) return;
  const meCollaborator = collaborators.find((person) => person.isMe);
  slot.innerHTML = `
    ${author
      ? `<a class="recipe-author__link" href="#/social/users/${escapeHtml(author.id)}">
          <span class="avatar avatar--xs" aria-hidden="true">${avatarContent(author)}</span>
          <span>Por <strong>${escapeHtml(author.isMe ? 'você' : author.name)}</strong>${officialMarkHtml(author)}${author.isMe ? '' : ` ${handleHtml(author.username)}`}</span>
        </a>
        ${followButtonHtml(author, { small: true })}`
      : ''}
    ${collaboratorsHtml(collaborators)}
    ${meCollaborator ? `<button type="button" class="link-btn recipe-collab__leave" id="leave-collab-btn">Sair da parceria</button>` : ''}
  `;
  bindFollowButtons(slot);
  document.getElementById('leave-collab-btn')?.addEventListener('click', async (event) => {
    const ok = await confirmDialog({
      title: 'Sair da parceria?',
      message: 'Seu nome sai desta receita e ela sai do seu perfil. Quem criou recebe um aviso.',
      confirmLabel: 'Sair',
      cancelLabel: 'Voltar',
      iconName: 'users',
    });
    if (!ok) return;
    await withBusy(event.currentTarget, async () => {
      try {
        await api.removeCollaborator(recipeId, meCollaborator.id);
        toast('Você saiu da parceria.', 'info');
        renderRecipeAuthor(recipeId, navId);
      } catch (error) {
        toast(messageFromError(error), 'error');
      }
    });
  });
}

/** Na aba Conta: perfil público ou privado. */
async function renderSocialPrivacy(navId) {
  const container = document.getElementById('social-privacy');
  if (!container) return;
  let me;
  try {
    me = await api.socialMe();
  } catch {
    container.remove();
    return;
  }
  if (isStaleNav(navId)) return;
  container.innerHTML = `
    ${sectionHead('globe', 'Perfil social', 'O perfil mostra só seu nome, suas receitas e quantos seguem você. E-mail e telefone nunca aparecem.')}
    <label class="switch">
      <span class="switch__text">
        <strong>Perfil público</strong>
        <span id="privacy-text">${me.profilePublic ? 'Qualquer pessoa pode achar você na busca e seguir.' : 'Privado: você não aparece na busca e ninguém novo pode seguir. Quem já segue continua vendo.'}</span>
      </span>
      <input type="checkbox" id="profile-public" ${me.profilePublic ? 'checked' : ''} />
    </label>
    <p class="hint"><a href="#/social/users/${escapeHtml(me.id)}">Ver meu perfil social</a> · ${countText(me.counts.followers, 'seguidor', 'seguidores')} · seguindo ${Number(me.counts.following)}</p>
  `;
  document.getElementById('profile-public').addEventListener('change', async (event) => {
    const value = event.target.checked;
    event.target.disabled = true;
    try {
      await api.updateSocialSettings(value);
      document.getElementById('privacy-text').textContent = value
        ? 'Qualquer pessoa pode achar você na busca e seguir.'
        : 'Privado: você não aparece na busca e ninguém novo pode seguir. Quem já segue continua vendo.';
      toast(value ? 'Seu perfil agora é público.' : 'Seu perfil agora é privado.', 'success');
    } catch (error) {
      event.target.checked = !value;
      toast(messageFromError(error), 'error');
    } finally {
      event.target.disabled = false;
    }
  });
}

// ---------- perfil ----------

const PROFILE_TABS = [
  { key: 'account', label: 'Conta', iconName: 'user', href: '#/profile' },
  { key: 'recipes', label: 'Minhas receitas', shortLabel: 'Receitas', iconName: 'book', href: '#/profile/recipes' },
  { key: 'favorites', label: 'Favoritas', iconName: 'heart', href: '#/profile/favorites' },
  { key: 'armazem', label: 'Armazém', iconName: 'pantry', href: '#/profile/armazem' },
  { key: 'meal-prep', label: 'Marmitas', iconName: 'lunchbox', href: '#/profile/meal-prep' },
  { key: 'shopping', label: 'Lista de compras', shortLabel: 'Compras', iconName: 'cart', href: '#/profile/shopping' },
];

/** Faixa que rola para o lado: deixa o item ativo à vista sem mexer na rolagem da página. */
function revealActive(strip, selector = '.is-active') {
  const item = strip?.querySelector(selector);
  if (!strip || !item || strip.scrollWidth <= strip.clientWidth) return;
  strip.scrollLeft = item.offsetLeft - (strip.clientWidth - item.offsetWidth) / 2;
}

function profileTabsHtml(active) {
  return `
    <nav class="tabs" aria-label="Seções do perfil">
      ${PROFILE_TABS.map(
        (tab) => `<a class="tabs__item ${tab.key === active ? 'is-active' : ''}" href="${tab.href}" ${tab.key === active ? 'aria-current="page"' : ''}>${icon(tab.iconName, { size: 17 })}${
          tab.shortLabel
            ? `<span class="tabs__label">${tab.label}</span><span class="tabs__label--short" aria-hidden="true">${tab.shortLabel}</span>`
            : tab.label
        }</a>`,
      ).join('')}
    </nav>
  `;
}

/** "Minhas receitas" ou "Favoritas": grade paginada dentro do perfil. */
async function renderProfileCollection(kind, navId, page = 1) {
  const container = document.getElementById('profile-tab-content');
  container.innerHTML = skeletonGridHtml(3);

  const result = kind === 'recipes' ? await api.listMyRecipes(page, 12) : await api.listFavorites(page, 12);
  if (isStaleNav(navId)) return;

  const ids = result.items.map((recipe) => recipe.id);
  const favorites = kind === 'favorites' ? new Set(ids) : await fetchFavoriteIds(ids);
  if (isStaleNav(navId)) return;

  // Página ficou vazia (ex.: desfavoritou o último item dela): volta uma página.
  if (result.items.length === 0 && page > 1) return renderProfileCollection(kind, navId, page - 1);

  if (result.items.length === 0) {
    container.innerHTML =
      kind === 'recipes'
        ? emptyStateHtml({
            iconName: 'book',
            title: 'Você ainda não publicou receitas',
            text: 'As receitas que você criar aparecem aqui.',
            action: `<a class="btn btn--primary" href="#/recipes/new">${icon('plus', { size: 18 })}Criar receita</a>`,
          })
        : emptyStateHtml({
            iconName: 'heart',
            title: 'Nenhuma favorita ainda',
            text: 'Toque no coração de uma receita para guardá-la aqui e achar de novo depois.',
            action: `<a class="btn btn--primary" href="#/recipes">Ver receitas</a>`,
          });
    return;
  }

  const totalPages = Math.max(1, Math.ceil(result.total / result.limit));
  container.innerHTML = `
    <div class="toolbar">
      <span class="toolbar__info"><strong>${result.total}</strong> ${
        kind === 'recipes'
          ? result.total === 1 ? 'receita publicada' : 'receitas publicadas'
          : result.total === 1 ? 'favorita' : 'favoritas'
      }</span>
      ${kind === 'recipes' ? `<a class="btn btn--sm btn--soft" href="#/recipes/new">${icon('plus', { size: 16 })}Nova receita</a>` : ''}
    </div>
    <div class="recipe-grid">${result.items
      .map((recipe) => recipeCardHtml(recipe, new Set(), { showOwnBadge: false }))
      .join('')}</div>
    ${paginationHtml(result.page, totalPages)}
  `;

  // Nas favoritas, desfavoritar tira o cartão da lista.
  bindFavoriteButtons(container, favorites, (id, isFavorite) => {
    if (kind === 'favorites' && !isFavorite) renderProfileCollection(kind, navId, page);
  });
  container.querySelectorAll('.page-btn[data-page]').forEach((button) =>
    button.addEventListener('click', () => {
      renderProfileCollection(kind, navId, Number(button.dataset.page));
      container.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }),
  );
}

// ---------- favoritas e pastas ----------

function folderLimitText(limit) {
  return `${limit.used} de ${limit.max} pastas.`;
}

/** Aba Favoritas: "Favoritas" (todas) e as pastas da pessoa, com rolagem infinita. */
async function renderFavorites(navId, folderId = null) {
  const container = document.getElementById('profile-tab-content');
  container.innerHTML = skeletonGridHtml(3);

  let folders;
  try {
    folders = await api.listFolders();
  } catch (error) {
    if (isStaleNav(navId)) return;
    container.innerHTML = emptyStateHtml({ iconName: 'alert', title: 'Não deu para carregar as favoritas', text: messageFromError(error) });
    return;
  }
  if (isStaleNav(navId)) return;

  const current = folderId ? folders.items.find((folder) => folder.id === folderId) : null;
  // Pasta que não existe mais (ou de outra pessoa): volta para Favoritas.
  if (folderId && !current) {
    navigate('/profile/favorites');
    return;
  }
  const { limit } = folders;

  container.innerHTML = `
    <div class="folders">
      <nav class="folders__bar" aria-label="Pastas">
        <a class="folder-chip ${current ? '' : 'is-active'}" href="#/profile/favorites" ${current ? '' : 'aria-current="page"'}>${icon('heart', { size: 15 })}Favoritas<span class="folder-chip__count" data-count="favorites">${folders.favorites.count}</span></a>
        ${folders.items
          .map(
            (folder) => `<a class="folder-chip ${current?.id === folder.id ? 'is-active' : ''}" href="#/profile/favorites/${escapeHtml(folder.id)}" ${current?.id === folder.id ? 'aria-current="page"' : ''}>${icon('folder', { size: 15 })}${escapeHtml(folder.name)}<span class="folder-chip__count" data-count="${escapeHtml(folder.id)}">${folder.count}</span></a>`,
          )
          .join('')}
        <button type="button" class="folder-chip folder-chip--new" id="new-folder-btn" ${limit.canCreate ? '' : 'aria-disabled="true"'}>${icon('folderPlus', { size: 15 })}Nova pasta</button>
      </nav>
      <p class="folders__limit">${escapeHtml(folderLimitText(limit))}</p>
    </div>
    ${current
      ? `<div class="folder-head">
          <h2>${icon('folder')}<span>${escapeHtml(current.name)}</span></h2>
          <div class="actions">
            <button type="button" id="rename-folder-btn" class="btn btn--ghost btn--sm">${icon('edit', { size: 16 })}Renomear</button>
            <button type="button" id="delete-folder-btn" class="btn btn--danger-ghost btn--sm">${icon('trash', { size: 16 })}Apagar pasta</button>
          </div>
        </div>`
      : ''}
    <div id="favorites-results">${skeletonGridHtml(3)}</div>
  `;
  revealActive(container.querySelector('.folders__bar'));

  const nameTaken = (text, exceptId = null) =>
    folders.items.some((folder) => folder.id !== exceptId && folder.name.toLowerCase() === text.toLowerCase())
      ? 'Você já tem uma pasta com esse nome.'
      : '';

  document.getElementById('new-folder-btn').addEventListener('click', async () => {
    if (!limit.canCreate) {
      toast(`Você chegou ao limite de ${limit.max} pastas. Apague uma para criar outra.`, 'info');
      return;
    }
    const name = await promptDialog({
      title: 'Nova pasta',
      label: 'Nome da pasta',
      placeholder: 'Ex.: Doces de domingo',
      confirmLabel: 'Criar pasta',
      iconName: 'folderPlus',
      validate: (text) => nameTaken(text),
    });
    if (!name) return;
    try {
      const folder = await api.createFolder(name);
      toast(`Pasta “${folder.name}” criada. Salve receitas nela pela página da receita.`, 'success');
      navigate(`/profile/favorites/${folder.id}`);
    } catch (error) {
      toast(messageFromError(error), 'error');
    }
  });

  document.getElementById('rename-folder-btn')?.addEventListener('click', async () => {
    const name = await promptDialog({
      title: 'Renomear pasta',
      label: 'Nome da pasta',
      value: current.name,
      confirmLabel: 'Salvar',
      validate: (text) => nameTaken(text, current.id),
    });
    if (!name || name === current.name) return;
    try {
      await api.renameFolder(current.id, name);
      toast('Pasta renomeada.', 'success');
      renderFavorites(currentNavId, current.id);
    } catch (error) {
      toast(messageFromError(error), 'error');
    }
  });

  document.getElementById('delete-folder-btn')?.addEventListener('click', async () => {
    const confirmed = await confirmDialog({
      title: `Apagar a pasta “${current.name}”?`,
      message: 'As receitas continuam nas suas Favoritas. Só a pasta some.',
      confirmLabel: 'Apagar pasta',
      danger: true,
      iconName: 'folder',
    });
    if (!confirmed) return;
    try {
      await api.deleteFolder(current.id);
      toast('Pasta apagada.', 'success');
      navigate('/profile/favorites');
    } catch (error) {
      toast(messageFromError(error), 'error');
    }
  });

  const results = document.getElementById('favorites-results');
  const loadPage = (page) => (current ? api.folderRecipes(current.id, page, 12) : api.listFavorites(page, 12));
  let firstPage;
  try {
    firstPage = await loadPage(1);
  } catch (error) {
    if (isStaleNav(navId)) return;
    results.innerHTML = emptyStateHtml({ iconName: 'alert', title: 'Não deu para carregar as receitas', text: messageFromError(error) });
    return;
  }
  if (isStaleNav(navId)) return;

  if (firstPage.items.length === 0) {
    results.innerHTML = current
      ? emptyStateHtml({
          iconName: 'folder',
          title: 'Pasta vazia',
          text: 'Abra uma receita e toque em “Salvar em pasta” para guardar aqui.',
          action: `<a class="btn btn--primary" href="#/recipes">Ver receitas</a>`,
        })
      : emptyStateHtml({
          iconName: 'heart',
          title: 'Nenhuma favorita ainda',
          text: 'Toque no coração de uma receita para guardá-la aqui e achar de novo depois.',
          action: `<a class="btn btn--primary" href="#/recipes">Ver receitas</a>`,
        });
    return;
  }

  results.innerHTML = `
    <p class="toolbar__info" id="favorites-total"></p>
    <div class="recipe-grid" id="favorites-list"></div>
  `;
  let total = firstPage.total;
  const showTotal = () => {
    document.getElementById('favorites-total').innerHTML = current
      ? `<strong>${total}</strong> de ${limit.recipesPerFolder ?? 10} receitas nesta pasta`
      : `<strong>${total}</strong> ${total === 1 ? 'receita' : 'receitas'} favoritas`;
  };
  showTotal();

  // Tudo aqui é favorita; desfavoritar tira o cartão (e a receita de todas as pastas).
  const favoriteSet = new Set();
  let scroller = null;
  const renderBatch = async (items) => {
    items.forEach((recipe) => favoriteSet.add(recipe.id));
    return {
      html: items.map((recipe) => recipeCardHtml(recipe, new Set(), { showOwnBadge: false })).join(''),
      bind: (node) =>
        bindFavoriteButtons(node, favoriteSet, (id, isFavorite) => {
          if (isFavorite) return;
          node.remove();
          scroller?.forget();
          total = Math.max(0, total - 1);
          showTotal();
          const chip = container.querySelector(`[data-count="${current ? CSS.escape(current.id) : 'favorites'}"]`);
          if (chip) chip.textContent = String(total);
          if (!document.querySelector('#favorites-list .recipe-card-wrap')) renderFavorites(currentNavId, current?.id || null);
        }),
    };
  };
  const list = document.getElementById('favorites-list');
  await appendBatch(list, firstPage.items, renderBatch);
  if (isStaleNav(navId)) return;
  mountBackToTop();
  scroller = infiniteScroll({
    navId,
    list,
    firstPage,
    loadPage,
    renderBatch,
    endText: current ? 'Essas são todas as receitas da pasta.' : 'Essas são todas as suas favoritas.',
  });
}

// ---------- lista de compras (Premium) ----------

// ---------- lista compartilhada ----------

const SHOPPING_INVITE_KEY = 'pendingShoppingInvite';
const INVITE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

function formatDateTime(value) {
  return new Date(value).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

/** Link do convite: o token vai no fragmento (#), que o navegador não manda para servidor nenhum. */
function shoppingInviteUrl(token) {
  return `${location.origin}${location.pathname}#/lista/convite/${encodeURIComponent(token)}`;
}

/** Depois de entrar: volta para o convite que a pessoa abriu sem estar logada. */
function takePendingInvitePath() {
  try {
    const token = sessionStorage.getItem(SHOPPING_INVITE_KEY);
    sessionStorage.removeItem(SHOPPING_INVITE_KEY);
    return token && INVITE_TOKEN_PATTERN.test(token) ? `/lista/convite/${token}` : null;
  } catch {
    return null;
  }
}

function sharingPanelHtml(sharing) {
  if (!sharing) return '';
  if (sharing.role === 'MEMBER') {
    return `
      <section class="section-card sharing-panel sharing-panel--member">
        ${sectionHead('users', `Lista de ${escapeHtml(sharing.owner.firstName)}`, `Você está na lista de compras de ${escapeHtml(sharing.owner.firstName)}. O que você adicionar ou marcar aparece para quem está nela (${sharing.people} ${sharing.people === 1 ? 'pessoa' : 'pessoas'}).`)}
        <button type="button" class="btn btn--ghost btn--sm" data-leave-list>${icon('logout', { size: 16 })}Sair desta lista</button>
      </section>`;
  }
  const full = sharing.members.length >= sharing.maxMembers;
  return `
    <section class="section-card sharing-panel">
      ${sectionHead('users', 'Compartilhar com a casa', `Quem você convidar vê e edita esta lista, mesmo sem Premium. Até ${sharing.maxMembers} pessoas além de você.`)}
      ${sharing.members.length
        ? `<ul class="sharing-members">
            ${sharing.members
              .map(
                (member) => `
                  <li class="sharing-member">
                    <span class="avatar avatar--sm" aria-hidden="true">${escapeHtml(initials(member.firstName))}</span>
                    <span class="sharing-member__name">${escapeHtml(member.firstName)}<small>na lista desde ${escapeHtml(formatDate(member.joinedAt))}</small></span>
                    <button type="button" class="icon-btn" data-remove-member="${escapeHtml(member.userId)}" data-member-name="${escapeHtml(member.firstName)}" aria-label="Tirar ${escapeHtml(member.firstName)} da lista">${icon('x', { size: 16 })}</button>
                  </li>`,
              )
              .join('')}
          </ul>`
        : '<p class="sharing-panel__empty">Ainda só você usa esta lista.</p>'}
      ${sharing.pendingInvite
        ? `<p class="sharing-panel__invite">${icon('clock', { size: 16 })}<span>Tem um link de convite valendo até ${escapeHtml(formatDateTime(sharing.pendingInvite.expiresAt))}. <button type="button" class="link-btn" data-revoke-invite>Cancelar link</button></span></p>`
        : ''}
      <div class="sharing-panel__actions">
        <button type="button" class="btn btn--soft btn--sm" data-create-invite ${full ? 'disabled' : ''}>${icon('share', { size: 16 })}${sharing.pendingInvite ? 'Gerar link novo' : 'Convidar pessoa'}</button>
        <span class="hint">${full ? 'A lista está cheia: tire alguém para convidar outra pessoa.' : 'O link vale por 72 horas e só funciona uma vez. Mande só para quem mora com você.'}</span>
      </div>
    </section>`;
}

/** Liga os botões do painel. `refresh` redesenha a aba inteira. */
function bindSharingPanel(root, refresh) {
  root.querySelector('[data-create-invite]')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    let invite;
    try {
      invite = await withBusy(button, () => api.createShoppingInvite());
    } catch (error) {
      toast(messageFromError(error), 'error');
      return;
    }
    if (!invite) return;
    const url = shoppingInviteUrl(invite.token);
    const text = 'Entre na minha lista de compras do Sim, Chef!';
    const touch = window.matchMedia('(pointer: coarse)').matches;
    let done = false;
    if (touch && navigator.share) {
      try {
        await navigator.share({ title: 'Lista de compras', text, url });
        done = true;
      } catch (error) {
        done = error?.name === 'AbortError';
      }
    }
    if (!done && (await copyText(url))) {
      toast('Link de convite copiado. Vale por 72 horas e funciona uma vez.', 'success');
      done = true;
    }
    if (!done) {
      await promptDialog({
        title: 'Copie o link de convite',
        label: 'Link de convite',
        value: url,
        confirmLabel: 'Fechar',
        maxLength: 2000,
        iconName: 'share',
      });
    }
    refresh();
  });

  root.querySelector('[data-revoke-invite]')?.addEventListener('click', async () => {
    try {
      await api.revokeShoppingInvites();
      toast('Link de convite cancelado.', 'success');
      refresh();
    } catch (error) {
      toast(messageFromError(error), 'error');
    }
  });

  root.querySelectorAll('[data-remove-member]').forEach((button) =>
    button.addEventListener('click', async () => {
      const name = button.dataset.memberName;
      const confirmed = await confirmDialog({
        title: `Tirar ${name} da lista?`,
        message: `${name} deixa de ver e de editar esta lista na hora. O que já foi adicionado continua.`,
        confirmLabel: 'Tirar da lista',
        danger: true,
        iconName: 'users',
      });
      if (!confirmed) return;
      try {
        await api.removeShoppingMember(button.dataset.removeMember);
        toast(`${name} saiu da lista.`, 'success');
        refresh();
      } catch (error) {
        toast(messageFromError(error), 'error');
      }
    }),
  );

  root.querySelector('[data-leave-list]')?.addEventListener('click', async () => {
    const confirmed = await confirmDialog({
      title: 'Sair desta lista?',
      message: 'Você deixa de ver esta lista. A sua lista de compras volta a ser a sua. Para voltar, peça um convite novo.',
      confirmLabel: 'Sair da lista',
      danger: true,
      iconName: 'logout',
    });
    if (!confirmed) return;
    try {
      await api.leaveShoppingList();
      shoppingAccessCache = undefined;
      toast('Você saiu da lista.', 'success');
      refresh();
    } catch (error) {
      toast(messageFromError(error), 'error');
    }
  });
}

/** Página do link de convite (#/lista/convite/<token>). */
async function renderShoppingInvite(token, navId) {
  if (!INVITE_TOKEN_PATTERN.test(token || '')) {
    app.innerHTML = emptyStateHtml({ iconName: 'alert', title: 'Convite inválido', text: 'O link parece incompleto. Peça um link novo para quem te convidou.' });
    return;
  }
  if (!isLoggedIn()) {
    try {
      sessionStorage.setItem(SHOPPING_INVITE_KEY, token);
    } catch {
      // sem armazenamento: a pessoa abre o link de novo depois de entrar
    }
    app.innerHTML = emptyStateHtml({
      iconName: 'cart',
      title: 'Convite para uma lista de compras',
      text: 'Entre na sua conta (ou crie uma, é grátis) para ver quem te convidou e aceitar.',
      action: `<a class="btn btn--primary" href="#/login">Entrar</a> <a class="btn" href="#/signup">Criar conta</a>`,
    });
    return;
  }

  app.innerHTML = '<div class="skeleton skeleton-plan"></div>';
  let preview;
  try {
    preview = await api.previewShoppingInvite(token);
  } catch (error) {
    if (isStaleNav(navId)) return;
    app.innerHTML = emptyStateHtml({ iconName: 'alert', title: 'Não deu para abrir o convite', text: messageFromError(error), action: '<a class="btn btn--primary" href="#/recipes">Ver receitas</a>' });
    return;
  }
  if (isStaleNav(navId)) return;

  const name = escapeHtml(preview.owner.firstName);
  const blocked = preview.ownList
    ? 'Este convite é da sua própria lista. Mande o link para quem vai usar a lista com você.'
    : preview.alreadyMember
      ? `Você já está na lista de ${name}.`
      : preview.inOtherList
        ? 'Você já está na lista de outra pessoa. Saia dela (no seu perfil, em Lista de compras) para entrar nesta.'
        : null;

  app.innerHTML = `
    <section class="invite-card section-card">
      <span class="invite-card__icon">${icon('cart', { size: 30 })}</span>
      <h1>${name} te convidou para a lista de compras</h1>
      <p>Na lista compartilhada, vocês veem e editam os mesmos itens: o que um adiciona ou marca como comprado aparece para o outro. ${name} vai ver o seu primeiro nome. Você pode sair quando quiser.</p>
      ${blocked ? `<div class="notice notice--warn">${icon('alert', { size: 18 })}<span>${blocked}</span></div>` : ''}
      <div class="invite-card__actions">
        ${blocked
          ? `<a class="btn btn--primary" href="#/profile/shopping">Ver minha lista</a>`
          : `<button type="button" class="btn btn--primary" id="accept-invite">${icon('check', { size: 18 })}Entrar na lista de ${name}</button>
             <a class="btn btn--ghost" href="#/recipes">Agora não</a>`}
      </div>
      <p class="hint">Convite válido até ${escapeHtml(formatDateTime(preview.expiresAt))}.</p>
    </section>
  `;

  document.getElementById('accept-invite')?.addEventListener('click', (event) =>
    withBusy(event.currentTarget, async () => {
      try {
        const result = await api.acceptShoppingInvite(token);
        shoppingAccessCache = undefined;
        toast(`Pronto! Agora você está na lista de ${result.owner.firstName}.`, 'success');
        navigate('/profile/shopping');
      } catch (error) {
        toast(messageFromError(error), 'error');
      }
    }),
  );
}

/*
 * Lista compartilhada sem precisar recarregar: busca a lista de novo a cada minuto, mas
 * SÓ enquanto a pessoa está olhando para ela (aba de compras aberta e página visível).
 * O timer nem existe fora disso: some ao trocar de aba do navegador, minimizar, bloquear
 * a tela ou sair da tela de compras, e volta quando a lista aparece de novo (buscando na
 * hora se já passou um minuto). Só redesenha se algo mudou e nunca no meio de uma
 * digitação, de um diálogo aberto ou logo depois de uma ação da própria pessoa.
 */
const SHOPPING_POLL_MS = 60_000;
const SHOPPING_POLL_QUIET_MS = 5_000;
let shoppingPoll = null;

function stopShoppingPoll() {
  if (!shoppingPoll) return;
  clearInterval(shoppingPoll.timer);
  document.removeEventListener('visibilitychange', shoppingPoll.onVisibility);
  window.removeEventListener('pagehide', shoppingPoll.onHide);
  window.removeEventListener('pageshow', shoppingPoll.onVisibility);
  shoppingPoll = null;
}

/** O que, se mudar, vale redesenhar (ignora ordem de chaves e campos de exibição). */
function shoppingListSignature(list) {
  return JSON.stringify([
    Boolean(list.premium),
    Boolean(list.sharedPaused),
    list.role ?? null,
    list.lockedItems ?? 0,
    (list.groups || []).map((group) => [
      group.recipeId ?? null,
      group.recipeTitle ?? null,
      Boolean(group.default),
      group.items.map((item) => [item.id, item.description, Boolean(item.checked)]),
    ]),
  ]);
}

async function renderShoppingList(navId, plan) {
  stopShoppingPoll();
  const container = document.getElementById('profile-tab-content');
  container.innerHTML = '<div class="skeleton skeleton-plan"></div>';
  // Nesta aba, sempre a situação atual (alguém pode ter tirado a pessoa da lista).
  shoppingAccessCache = undefined;
  const access = await fetchShoppingAccess(plan);
  if (isStaleNav(navId)) return;
  const sharing = access.sharing;
  const refresh = () => {
    if (!isStaleNav(navId)) renderShoppingList(navId, plan);
  };

  let list;
  try {
    list = await api.getShoppingList();
  } catch (error) {
    if (isStaleNav(navId)) return;
    container.innerHTML = emptyStateHtml({ iconName: 'alert', title: 'Não deu para carregar a lista', text: messageFromError(error) });
    return;
  }
  if (isStaleNav(navId)) return;

  // Lista de outra pessoa pausada (o Premium dela acabou): a pessoa usa a própria
  // "Minha lista" e pode sair da compartilhada.
  const pausedPanel = list.sharedPaused && sharing?.role === 'MEMBER'
    ? `
      <section class="section-card sharing-panel sharing-panel--member">
        ${sectionHead('users', `Lista com ${escapeHtml(sharing.owner.firstName)}`, `A lista que você divide com ${escapeHtml(sharing.owner.firstName)} está pausada por enquanto. Nada se perdeu: os itens continuam guardados e voltam assim que ela for reativada. Enquanto isso, a sua Minha lista está aqui embaixo, pronta para usar.`)}
        <button type="button" class="btn btn--ghost btn--sm" data-leave-list>${icon('logout', { size: 16 })}Sair desta lista</button>
      </section>`
    : '';
  // Compartilhar é do Premium: no Básico o painel nem aparece.
  container.innerHTML = `${pausedPanel || (list.premium ? sharingPanelHtml(sharing) : '')}<div id="shopping-content"></div>${list.premium ? '' : await shoppingUpsellHtml(list.lockedItems)}`;
  if (isStaleNav(navId)) return;
  bindSharingPanel(container, refresh);
  const content = document.getElementById('shopping-content');
  const isMember = list.role === 'MEMBER';
  const premium = Boolean(list.premium);

  const allItems = () => list.groups.flatMap((group) => group.items);

  function updateSummary() {
    const items = allItems();
    const done = items.filter((item) => item.checked).length;
    const summary = document.getElementById('shopping-summary');
    if (!summary) return;
    summary.querySelector('[data-done]').textContent = `${done} de ${items.length}`;
    summary.querySelector('progress').value = done;
    summary.querySelector('progress').max = Math.max(1, items.length);
    summary.classList.toggle('is-complete', items.length > 0 && done === items.length);
    const count = document.querySelector('[data-default-count]');
    const defaultGroup = list.groups.find((group) => group.default);
    if (count && defaultGroup) count.textContent = defaultCountText(defaultGroup);
  }

  /** "3 de 5" (comprados de total) ao lado do título, para ver com a lista fechada. */
  function defaultCountText(group) {
    if (!group.items.length) return 'vazia';
    const done = group.items.filter((item) => item.checked).length;
    return `${done} de ${group.items.length}`;
  }

  const itemsHtml = (group) => `
    <ul class="shopping-items">
      ${group.items
        .map(
          (item) => `
            <li class="shopping-item ${item.checked ? 'is-checked' : ''}" data-item-row="${escapeHtml(item.id)}">
              <label class="check shopping-item__check">
                <input type="checkbox" data-item="${escapeHtml(item.id)}" ${item.checked ? 'checked' : ''} />
                <span>${escapeHtml(item.description)}</span>
              </label>
              ${item.productId ? `<a class="icon-btn" href="#/produtos/${escapeHtml(item.productId)}" aria-label="Ver a análise de ${escapeHtml(item.description)}" title="Ver a análise">${icon('eye', { size: 16 })}</a>` : ''}
              ${itemEditButtonHtml(item)}
              <button type="button" class="icon-btn shopping-item__remove" data-remove-item="${escapeHtml(item.id)}" aria-label="Tirar ${escapeHtml(item.description)} da lista">${icon('x', { size: 16 })}</button>
            </li>`,
        )
        .join('')}
    </ul>`;

  /** "Minha lista": sempre a primeira, abre e fecha pela setinha. Não tem como apagar. */
  const defaultGroupHtml = (group) => `
    <details class="section-card shopping-group shopping-group--default" data-default-group ${isDefaultSectionOpen() ? 'open' : ''}>
      <summary class="shopping-group__summary">
        <span class="shopping-group__title">${icon('cart', { size: 18 })}${escapeHtml(group.recipeTitle)}</span>
        <span class="shopping-group__count" data-default-count>${escapeHtml(defaultCountText(group))}</span>
        <span class="shopping-group__chevron" aria-hidden="true">${icon('chevronRight', { size: 18 })}</span>
      </summary>
      ${group.items.length ? itemsHtml(group) : '<p class="shopping-group__empty">Escreva abaixo o que precisa comprar. Um item por vez, ou cole uma lista com um item por linha.</p>'}
      ${defaultAddFormHtml()}
    </details>`;

  const groupHtml = (group) => `
    <section class="section-card shopping-group">
      <div class="shopping-group__head">
        <h3 class="shopping-group__title">${group.recipeId
          ? `<a href="#/recipes/${escapeHtml(group.recipeId)}">${escapeHtml(group.recipeTitle)}</a>`
          : group.products
            ? `${icon('appliance', { size: 18 })}${escapeHtml(group.recipeTitle)}`
            : `${icon('cart', { size: 18 })}${escapeHtml(group.recipeTitle)}`}</h3>
        ${sectionActionsHtml(group)}
      </div>
      ${itemsHtml(group)}
      ${sectionAddFormHtml(group)}
    </section>`;

  function render() {
    // A "Minha lista" fica mesmo vazia; as outras somem quando ficam sem itens.
    list.groups = list.groups.filter((group) => group.default || group.items.length > 0);
    const total = allItems().length;
    const actions = [
      premium ? `<button type="button" class="btn btn--soft btn--sm" data-new-section>${icon('plus', { size: 16 })}Nova lista</button>` : '',
      premium && !isMember && total ? `<button type="button" id="clear-shopping-btn" class="btn btn--danger-ghost btn--sm">${icon('trash', { size: 16 })}Apagar tudo</button>` : '',
    ].join('');
    content.innerHTML = `
      <div class="shopping-summary section-card" id="shopping-summary">
        <div class="shopping-summary__text">
          <span><strong data-done></strong> itens comprados</span>
          <progress max="1" value="0" aria-label="Itens comprados"></progress>
        </div>
        ${actions ? `<div class="shopping-summary__actions">${actions}</div>` : ''}
      </div>
      <div class="shopping-groups">
        ${list.groups.map((group) => (group.default ? defaultGroupHtml(group) : groupHtml(group))).join('')}
      </div>
      ${premium && list.groups.length === 1 && !total
        ? `<p class="shopping-tip">${icon('lightbulb', { size: 16 })}<span>Abra uma receita e toque em “Lista de compras” para trazer os ingredientes, ou crie uma lista à mão (feira, churrasco…).</span></p>`
        : ''}
    `;
    updateSummary();
    bindNewSection();
    bindSectionTools(content, {
      findItem: (id) => allItems().find((entry) => entry.id === id),
      reload,
    });

    content.querySelector('[data-default-group]')?.addEventListener('toggle', (event) => {
      rememberDefaultSectionOpen(event.currentTarget.open);
    });

    content.querySelectorAll('[data-item]').forEach((input) =>
      input.addEventListener('change', async () => {
        const item = allItems().find((entry) => entry.id === input.dataset.item);
        const checked = input.checked;
        // Otimista: risca na hora (no mercado não dá para esperar a rede).
        item.checked = checked;
        input.closest('.shopping-item').classList.toggle('is-checked', checked);
        updateSummary();
        try {
          await api.setShoppingItemChecked(item.id, checked);
        } catch (error) {
          item.checked = !checked;
          input.checked = !checked;
          input.closest('.shopping-item').classList.toggle('is-checked', !checked);
          updateSummary();
          toast(messageFromError(error), 'error');
        }
      }),
    );

    content.querySelectorAll('[data-remove-item]').forEach((button) =>
      button.addEventListener('click', async () => {
        const itemId = button.dataset.removeItem;
        await withBusy(button, async () => {
          try {
            await api.removeShoppingItem(itemId);
            list.groups.forEach((group) => {
              group.items = group.items.filter((item) => item.id !== itemId);
            });
            render();
          } catch (error) {
            toast(messageFromError(error), 'error');
          }
        });
      }),
    );

    document.getElementById('clear-shopping-btn')?.addEventListener('click', async () => {
      const count = allItems().length;
      const confirmed = await confirmDialog({
        title: 'Apagar tudo da lista de compras?',
        message: `${count === 1 ? 'O item sai' : `Os ${count} itens saem`} da lista, inclusive os da Minha lista (ela continua, vazia). Isso não pode ser desfeito.`,
        confirmLabel: 'Apagar tudo',
        danger: true,
        iconName: 'cart',
      });
      if (!confirmed) return;
      try {
        await api.clearShoppingList();
        list.groups.forEach((group) => {
          group.items = [];
        });
        toast('Lista de compras apagada.', 'success');
        render();
      } catch (error) {
        toast(messageFromError(error), 'error');
      }
    });
  }

  /** Busca de novo na API (a lista pode ser compartilhada) e redesenha. */
  async function reload() {
    try {
      const fresh = await api.getShoppingList();
      if (isStaleNav(navId)) return;
      list = fresh;
      render();
    } catch (error) {
      toast(messageFromError(error), 'error');
    }
  }

  function bindNewSection() {
    content.querySelectorAll('[data-new-section]').forEach((button) =>
      button.addEventListener('click', async () => {
        const created = await openNewSectionDialog();
        if (!created) return;
        try {
          const result = await api.addShoppingSectionItems(created.name, created.items);
          toast(`Lista “${result.name}” criada com ${result.added} ${result.added === 1 ? 'item' : 'itens'}.`, 'success');
          await reload();
        } catch (error) {
          toast(messageFromError(error), 'error');
        }
      }),
    );
  }

  render();
  startPolling();

  function startPolling() {
    let lastFetch = Date.now();
    let lastLocalAction = 0;
    let inFlight = false;
    // Qualquer toque da pessoa na lista adia a próxima checagem (e invalida uma que já
    // estava a caminho), para a resposta da rede não desfazer o que ela acabou de fazer.
    const markLocal = () => {
      lastLocalAction = Date.now();
    };
    ['click', 'change', 'submit', 'input'].forEach((type) => content.addEventListener(type, markLocal, true));

    const busy = () =>
      Date.now() - lastLocalAction < SHOPPING_POLL_QUIET_MS ||
      Boolean(document.querySelector('dialog[open]')) ||
      Boolean(container.contains(document.activeElement) && document.activeElement.matches('input:not([type="checkbox"]), textarea, select'));

    // A lista está na frente da pessoa? (tela de compras aberta e página visível)
    const onScreen = () => !isStaleNav(navId) && content.isConnected;
    const viewing = () => onScreen() && document.visibilityState === 'visible';

    async function tick() {
      if (!onScreen()) {
        stopShoppingPoll();
        return;
      }
      if (!viewing()) {
        pause();
        return;
      }
      if (inFlight || busy()) return;
      inFlight = true;
      const startedAt = Date.now();
      try {
        const fresh = await api.getShoppingList();
        lastFetch = Date.now();
        if (!viewing() || lastLocalAction >= startedAt || busy()) return;
        if (shoppingListSignature(fresh) === shoppingListSignature(list)) return;
        // Mudou o papel/plano (saiu da lista, Premium acabou ou voltou): tela inteira de novo.
        if (fresh.role !== list.role || Boolean(fresh.premium) !== premium || Boolean(fresh.sharedPaused) !== Boolean(list.sharedPaused)) {
          stopShoppingPoll();
          refresh();
          return;
        }
        const scrollY = window.scrollY;
        list = fresh;
        render();
        window.scrollTo(0, scrollY);
      } catch {
        // Sem rede ou API fora: tenta de novo no próximo minuto, sem incomodar a pessoa.
      } finally {
        inFlight = false;
      }
    }

    function pause() {
      clearInterval(shoppingPoll?.timer);
      if (shoppingPoll) shoppingPoll.timer = null;
    }

    function resume() {
      if (!shoppingPoll || shoppingPoll.timer) return;
      shoppingPoll.timer = setInterval(tick, SHOPPING_POLL_MS);
      // Ficou um minuto ou mais sem olhar: atualiza já, sem esperar o próximo ciclo.
      if (Date.now() - lastFetch >= SHOPPING_POLL_MS) tick();
    }

    const onVisibility = () => {
      if (!onScreen()) stopShoppingPoll();
      else if (viewing()) resume();
      else pause();
    };
    shoppingPoll = { timer: null, onVisibility, onHide: pause };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', pause);
    window.addEventListener('pageshow', onVisibility);
    if (viewing()) resume();
  }
}

/** Plano Básico: o que o Premium acrescenta à lista de compras (abaixo da Minha lista). */
async function shoppingUpsellHtml(lockedItems = 0) {
  return `
    <div class="basic-card shopping-upsell">
      <span class="plan-badge">${icon('star', { size: 14 })}Premium</span>
      <h2>Mais listas, direto das receitas</h2>
      ${lockedItems
        ? `<p class="shopping-upsell__locked">${icon('lock', { size: 16 })}<span>${lockedItems === 1 ? 'Tem 1 item guardado' : `Tem ${lockedItems} itens guardados`} nas suas outras listas. ${lockedItems === 1 ? 'Ele volta' : 'Eles voltam'} quando você tiver o Premium.</span></p>`
        : ''}
      <ul class="perk-list">
        <li>${icon('check', { size: 18 })}Ingredientes das receitas com um toque, separados por receita</li>
        <li>${icon('check', { size: 18 })}Quantas listas quiser (feira, churrasco…)</li>
        <li>${icon('check', { size: 18 })}Sem itens repetidos ao adicionar a mesma receita</li>
        <li>${icon('check', { size: 18 })}Compartilhe com quem mora com você, mesmo sem Premium</li>
      </ul>
      ${await trialHintHtml()}
      <a class="btn btn--primary basic-card__cta" href="#/profile">${icon('star', { size: 16 })}Conhecer o Premium</a>
    </div>
  `;
}

async function renderProfile(navId = currentNavId, tab = 'account', sub = null) {
  if (!requireAuthOrRedirect()) return;
  if (!PROFILE_TABS.some((item) => item.key === tab)) tab = 'account';

  const [profile, plan] = await Promise.all([ensureCurrentUser(), fetchPlan()]);
  if (isStaleNav(navId)) return;
  if (!profile) {
    navigate('/login');
    return;
  }
  renderChrome();
  const premium = isPremium(plan);

  app.innerHTML = `
    <div class="profile-head">
      <span class="avatar ${premium ? 'avatar--premium' : ''}" aria-hidden="true">${avatarContent(profile)}</span>
      <div>
        <h1>${escapeHtml(profile.name)}</h1>
        <p>${profile.username ? `<span class="handle" id="profile-handle">@${escapeHtml(profile.username)}</span> · ` : ''}${escapeHtml(profile.email)}</p>
      </div>
    </div>

    ${profileTabsHtml(tab)}
    <div id="profile-tab-content"></div>
  `;
  revealActive(app.querySelector('.tabs'));

  if (tab === 'meal-prep') {
    await renderMealPrep(navId, plan);
    return;
  }
  if (tab === 'shopping') {
    await renderShoppingList(navId, plan);
    return;
  }
  if (tab === 'favorites') {
    await renderFavorites(navId, sub);
    return;
  }
  if (tab === 'armazem') {
    await renderPantry(navId);
    return;
  }
  if (tab !== 'account') {
    await renderProfileCollection(tab, navId);
    return;
  }

  document.getElementById('profile-tab-content').innerHTML = `
    <div class="profile-layout">
      <section id="plan-section" class="profile-layout__full">
        <div class="skeleton skeleton-plan"></div>
      </section>

      <section class="section-card">
        ${sectionHead('user', 'Dados pessoais')}
        <form id="profile-form" class="form">
          <div class="field">
            <label for="profile-email">E-mail</label>
            <input id="profile-email" type="email" value="${escapeHtml(profile.email)}" disabled />
          </div>
          <div class="field">
            <label for="name">Nome</label>
            <input id="name" type="text" required autocomplete="name" value="${escapeHtml(profile.name)}" />
          </div>
          <div class="field">
            <label for="username">Nome de usuário</label>
            <div class="input-prefix">
              <span class="input-prefix__symbol" aria-hidden="true">@</span>
              <input id="username" type="text" minlength="3" maxlength="30" autocomplete="username" autocapitalize="none" spellcheck="false" value="${escapeHtml(profile.username || '')}" ${profile.usernameChangeAvailableAt ? 'disabled' : ''} aria-describedby="username-hint username-status" />
            </div>
            <span class="hint" id="username-hint">${profile.usernameChangeAvailableAt
              ? `Você trocou há pouco. Dá para trocar de novo a partir de ${escapeHtml(new Date(profile.usernameChangeAvailableAt).toLocaleDateString('pt-BR'))}.`
              : 'Público e único. Depois de trocar, só dá para trocar de novo em 7 dias.'}</span>
            <span class="username-status" id="username-status" aria-live="polite"></span>
          </div>
          <div class="field">
            <label for="phoneNumber">Telefone</label>
            <input id="phoneNumber" type="tel" autocomplete="tel" value="${escapeHtml(profile.phoneNumber || '')}" />
          </div>
          <div><button type="submit" class="btn btn--primary">Salvar dados</button></div>
        </form>
      </section>

      <section class="section-card profile-layout__full" id="social-privacy"></section>

      <section class="section-card" id="terms-section"></section>

      <section class="section-card">
        ${sectionHead('lock', 'Segurança', 'Ao trocar a senha, todas as sessões são encerradas.')}
        <form id="password-form" class="form">
          ${passwordFieldHtml({ id: 'currentPassword', label: 'Senha atual', autocomplete: 'current-password', minlength: false })}
          ${passwordFieldHtml({ id: 'password', label: 'Nova senha', autocomplete: 'new-password', hint: 'Mínimo de 8 caracteres.' })}
          ${passwordFieldHtml({ id: 'confirmPassword', label: 'Confirmar nova senha', autocomplete: 'new-password' })}
          <div><button type="submit" class="btn">Atualizar senha</button></div>
        </form>
      </section>
    </div>
  `;
  bindPasswordToggles(app);
  renderSocialPrivacy(navId);
  renderTermsSection(navId);

  renderPlanSection(plan, navId).catch((error) => {
    if (isStaleNav(navId)) return;
    document.getElementById('plan-section').innerHTML = emptyStateHtml({
      iconName: 'alert',
      title: 'Não deu para carregar o plano',
      text: messageFromError(error),
    });
  });

  const usernameInput = document.getElementById('username');
  const usernameField = bindUsernameField(usernameInput, {
    status: document.getElementById('username-status'),
    current: profile.username || '',
  });

  document.getElementById('profile-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const newUsername = usernameField.value();
    const changingUsername = !usernameInput.disabled && newUsername && newUsername !== profile.username;
    if (changingUsername) {
      if (!(await usernameField.check())) {
        usernameInput.focus();
        return;
      }
      const ok = await confirmDialog({
        title: `Trocar para @${newUsername}?`,
        message: `Seu @ atual (@${profile.username}) fica reservado para você por 30 dias (ninguém pode pegá-lo nesse tempo) e depois fica livre. Você só vai poder trocar de novo daqui a 7 dias.`,
        confirmLabel: 'Trocar',
        cancelLabel: 'Voltar',
        iconName: 'atSign',
      });
      if (!ok) return;
    }
    await withBusy(event.submitter, async () => {
      try {
        await api.updateUser({
          name: document.getElementById('name').value.trim(),
          phoneNumber: document.getElementById('phoneNumber').value.trim(),
          ...(changingUsername ? { username: newUsername } : {}),
        });
        if (changingUsername) {
          // Recarrega a aba para mostrar o @ novo e o prazo da próxima troca.
          currentUser = null;
          await ensureCurrentUser();
          toast(`Pronto! Agora você é @${newUsername}.`, 'success');
          renderProfile(navId, 'account');
          return;
        }
        currentUser = null;
        await ensureCurrentUser();
        renderChrome();
        app.querySelector('.profile-head h1').textContent = currentUser?.name || '';
        app.querySelector('.profile-head .avatar').textContent = initials(currentUser?.name);
        toast('Dados atualizados!', 'success');
      } catch (error) {
        if (/nome de usuário/i.test(error.message || '')) usernameField.markTaken(error.message);
        toast(messageFromError(error), 'error');
      }
    });
  });

  document.getElementById('password-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const currentPassword = document.getElementById('currentPassword').value;
    const password = document.getElementById('password').value;
    const confirmPassword = document.getElementById('confirmPassword').value;
    if (password !== confirmPassword) {
      toast('As senhas novas não conferem.', 'error');
      return;
    }
    await withBusy(event.submitter, async () => {
      try {
        await api.updatePassword(currentPassword, password, confirmPassword);
        clearSession();
        toast('Senha atualizada! Entre novamente com a nova senha.', 'success');
        navigate('/login');
      } catch (error) {
        toast(messageFromError(error), 'error');
      }
    });
  });
}

// ---------- preferências alimentares (Premium) ----------

/** Texto do que a pessoa vai receber com as alimentações marcadas. */
function foodPreferencesSummary(diets) {
  if (diets.length === 0) return 'Escolha pelo menos uma.';
  if (diets.length === DIETS.length) return 'Você recebe receitas de todo tipo.';
  const set = new Set(diets);
  // Vegetariana já inclui as veganas: "vegetariana + vegana" é só "vegetarianas (inclui veganas)".
  const parts = [];
  if (set.has('ONIVORO')) parts.push('onívoras');
  if (set.has('VEGETARIANO')) parts.push('vegetarianas (inclui as veganas)');
  else if (set.has('VEGANO')) parts.push('veganas');
  return `Você recebe só receitas ${parts.join(' e ')}.`;
}

function dietNamesHtml(diets) {
  if (!diets || diets.length === 0 || diets.length === DIETS.length) return 'todas';
  return DIETS.filter((diet) => diets.includes(diet.key)).map((diet) => diet.label).join(', ');
}

// ---------- marmitas da semana (Premium) ----------

const MEALS = [
  { key: 'CAFE_DA_MANHA', label: 'Café da manhã' },
  { key: 'ALMOCO', label: 'Almoço' },
  { key: 'JANTAR', label: 'Jantar' },
];
const MEAL_PREP_TIME_OPTIONS = [60, 90, 120, 180, 240, 300, 360];
const WEEKDAYS = ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado', 'Domingo'];
const HOUSEHOLD_DEFAULTS = { adults: 2, children: 0, weeklyMinutes: 180, meals: ['ALMOCO'], days: 7, usePantry: false };
// Mesmas regras da API (UpdateHouseholdDto); conferidas aqui só para avisar na hora.
const HOUSEHOLD_LIMITS = { adults: [1, 10], children: [0, 10], people: 12 };

/** 90 → "1h30"; 45 → "45 min". */
function formatMinutes(minutes) {
  const total = Math.round(Number(minutes) || 0);
  if (total < 60) return `${total} min`;
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  return rest ? `${hours}h${String(rest).padStart(2, '0')}` : `${hours}h`;
}

const formatNumber = (value) => Number(value).toLocaleString('pt-BR', { maximumFractionDigits: 1 });

function stepperHtml({ id, label, value, min, max, hint = '' }) {
  return `
    <div class="field">
      <label for="${id}">${label}</label>
      <div class="stepper">
        <button type="button" class="stepper__btn" data-step="-1" data-target="${id}" aria-label="Diminuir ${label.toLowerCase()}">${icon('minus', { size: 18 })}</button>
        <input id="${id}" type="number" inputmode="numeric" min="${min}" max="${max}" step="1" value="${Number(value)}" required />
        <button type="button" class="stepper__btn" data-step="1" data-target="${id}" aria-label="Aumentar ${label.toLowerCase()}">${icon('plus', { size: 18 })}</button>
      </div>
      ${hint ? `<span class="hint">${hint}</span>` : ''}
    </div>
  `;
}

function householdFormHtml(household) {
  const times = MEAL_PREP_TIME_OPTIONS.includes(household.weeklyMinutes)
    ? MEAL_PREP_TIME_OPTIONS
    : [...MEAL_PREP_TIME_OPTIONS, household.weeklyMinutes].sort((a, b) => a - b);
  const radio = (name, value, label, checked) => `
    <label class="chip-toggle">
      <input type="radio" name="${name}" value="${value}" ${checked ? 'checked' : ''} required />
      <span>${icon('check', { size: 14 })}${label}</span>
    </label>`;

  return `
    <form id="household-form" class="form" novalidate>
      <div class="household-grid">
        ${stepperHtml({ id: 'hh-adults', label: 'Adultos', value: household.adults, min: 1, max: 10 })}
        ${stepperHtml({ id: 'hh-children', label: 'Crianças', value: household.children, min: 0, max: 10, hint: 'Cada criança conta meia porção.' })}
      </div>
      <fieldset class="field">
        <legend>Tempo para cozinhar na semana</legend>
        <div class="chip-picker">${times.map((minutes) => radio('hh-time', minutes, formatMinutes(minutes), minutes === household.weeklyMinutes)).join('')}</div>
        <span class="hint">Pode passar um pouco ou sobrar tempo: o plano chega o mais perto possível.</span>
      </fieldset>
      <fieldset class="field">
        <legend>Marmitas de</legend>
        <div class="chip-picker">${MEALS.map(
          (meal) => `
            <label class="chip-toggle">
              <input type="checkbox" name="hh-meals" value="${meal.key}" ${household.meals.includes(meal.key) ? 'checked' : ''} />
              <span>${icon('check', { size: 14 })}${meal.label}</span>
            </label>`,
        ).join('')}</div>
      </fieldset>
      <fieldset class="field">
        <legend>Para quantos dias</legend>
        <div class="chip-picker">
          ${radio('hh-days', 5, 'Segunda a sexta', household.days === 5)}
          ${radio('hh-days', 7, 'Semana inteira', household.days === 7)}
        </div>
      </fieldset>
      <label class="switch">
        <span class="switch__text">
          <strong>Usar o meu armazém</strong>
          <span>Dá preferência às receitas que usam o que você já tem em casa. Não é obrigatório usar tudo. <a href="#/profile/armazem">Ver meu armazém</a></span>
        </span>
        <input type="checkbox" id="hh-pantry" ${household.usePantry ? 'checked' : ''} />
      </label>
      <button type="submit" class="btn btn--primary">${icon('sparkles', { size: 18 })}Salvar e montar o plano</button>
    </form>
  `;
}

function readHouseholdForm(form) {
  return {
    adults: Number(form.querySelector('#hh-adults').value),
    children: Number(form.querySelector('#hh-children').value),
    weeklyMinutes: Number(form.querySelector('input[name="hh-time"]:checked')?.value),
    meals: Array.from(form.querySelectorAll('input[name="hh-meals"]:checked')).map((el) => el.value),
    days: Number(form.querySelector('input[name="hh-days"]:checked')?.value),
    usePantry: Boolean(form.querySelector('#hh-pantry')?.checked),
  };
}

function householdError(household) {
  const { adults, children } = household;
  if (!Number.isInteger(adults) || adults < HOUSEHOLD_LIMITS.adults[0] || adults > HOUSEHOLD_LIMITS.adults[1]) {
    return 'Adultos: de 1 a 10.';
  }
  if (!Number.isInteger(children) || children < HOUSEHOLD_LIMITS.children[0] || children > HOUSEHOLD_LIMITS.children[1]) {
    return 'Crianças: de 0 a 10.';
  }
  if (adults + children > HOUSEHOLD_LIMITS.people) return 'A família pode ter no máximo 12 pessoas.';
  if (household.meals.length === 0) return 'Escolha pelo menos uma refeição.';
  if (!household.weeklyMinutes || !household.days) return 'Escolha o tempo e os dias.';
  return null;
}

function peopleText(household) {
  const parts = [`${household.adults} ${household.adults === 1 ? 'adulto' : 'adultos'}`];
  if (household.children) parts.push(`${household.children} ${household.children === 1 ? 'criança' : 'crianças'}`);
  return parts.join(' + ');
}

function mealPlanHtml(plan) {
  const recipes = new Map(plan.recipes.map((recipe) => [recipe.id, recipe]));
  const recipeLink = (id) => {
    const recipe = recipes.get(id);
    return recipe
      ? `<a href="#/recipes/${escapeHtml(id)}">${escapeHtml(recipe.title)}</a>`
      : '<span class="muted">Receita removida</span>';
  };
  const totalMeals = plan.cooking.reduce((sum, item) => sum + item.mealsCovered, 0);
  const diff = plan.estimatedMinutes - plan.targetMinutes;
  const budget =
    diff > 0
      ? { kind: 'over', text: `Passa ${formatMinutes(diff)} do tempo que você escolheu.` }
      : diff < -15
        ? { kind: 'under', text: `Cabe no seu tempo e ainda sobram ${formatMinutes(-diff)}.` }
        : { kind: 'ok', text: 'Cabe no seu tempo.' };
  const meals = MEALS.filter((meal) => plan.household.meals.includes(meal.key));
  const days = plan.household.days === 5 ? WEEKDAYS.slice(0, 5) : WEEKDAYS;
  const hasFreezer = plan.schedule.some((day) => Object.values(day.meals).some((meal) => meal.freeze));

  if (plan.cooking.length === 0) {
    return `
      ${plan.warnings.map((warning) => `<div class="notice notice--warn">${icon('alert', { size: 18 })}<span>${escapeHtml(warning)}</span></div>`).join('')}
      ${emptyStateHtml({ iconName: 'lunchbox', title: 'Não deu para montar um plano', text: 'Ainda não há receitas com os selos dessas refeições. Escolha outras refeições ou marque receitas com os selos CAFÉ DA MANHÃ, ALMOÇO ou JANTAR.' })}
    `;
  }

  return `
    ${plan.outdated ? `<div class="notice notice--warn">${icon('alert', { size: 18 })}<span>Alguma receita deste plano foi excluída. Gere outra sugestão para completar a semana.</span></div>` : ''}

    <div class="meal-plan__stats">
      <div class="stat"><span class="stat__icon">${icon('users', { size: 18 })}</span><div><div class="stat__caption">Por refeição</div><div class="stat__value">${formatNumber(plan.portionsPerMeal)} ${plan.portionsPerMeal === 1 ? 'porção' : 'porções'}</div><div class="stat__sub">${escapeHtml(peopleText(plan.household))}</div></div></div>
      <div class="stat stat--${budget.kind}"><span class="stat__icon">${icon('clock', { size: 18 })}</span><div><div class="stat__caption">Tempo estimado</div><div class="stat__value">${formatMinutes(plan.estimatedMinutes)}</div><div class="stat__sub">de ${formatMinutes(plan.targetMinutes)} desejadas</div></div></div>
      <div class="stat"><span class="stat__icon">${icon('lunchbox', { size: 18 })}</span><div><div class="stat__caption">Marmitas</div><div class="stat__value">${totalMeals}</div><div class="stat__sub">${plan.cooking.length} ${plan.cooking.length === 1 ? 'receita' : 'receitas'}</div></div></div>
    </div>
    <p class="meal-plan__budget meal-plan__budget--${budget.kind}">${icon(budget.kind === 'over' ? 'alert' : 'check', { size: 16 })}${budget.text}</p>
    ${plan.warnings.map((warning) => `<div class="notice notice--warn">${icon('alert', { size: 18 })}<span>${escapeHtml(warning)}</span></div>`).join('')}

    <h3 class="meal-plan__title">O que cozinhar</h3>
    <p class="meal-plan__lead">Faça tudo no mesmo dia (domingo, por exemplo) e divida em potes.</p>
    <ul class="prep-list">
      ${plan.cooking
        .map((item) => {
          const recipe = recipes.get(item.recipeId);
          const src = recipe ? imageSrc(recipe, { thumb: true }) : null;
          const leftover = recipe ? recipe.servings * item.batches - item.portions : 0;
          return `
            <li class="prep-item">
              <span class="prep-item__thumb">${src ? `<img src="${escapeHtml(src)}" alt="" loading="lazy" />` : icon('chef', { size: 26 })}</span>
              <div class="prep-item__body">
                <span class="prep-item__pool">${item.pool === 'BREAKFAST' ? 'Café da manhã' : meals.filter((meal) => meal.key !== 'CAFE_DA_MANHA').map((meal) => meal.label).join(' e ')}</span>
                <strong class="prep-item__title">${recipeLink(item.recipeId)}</strong>
                <span class="prep-item__meta">
                  ${item.batches === 1 ? 'Receita normal' : `Faça ${formatNumber(item.batches)}× a receita`} · ${formatNumber(item.portions)} ${item.portions === 1 ? 'porção' : 'porções'}${leftover >= 1 ? ` (sobra${leftover >= 2 ? 'm' : ''} ${formatNumber(leftover)})` : ''} · ~${formatMinutes(item.estimatedMinutes)}
                </span>
                <span class="prep-item__tags">
                  <span class="badge badge--neutral">${item.mealsCovered} ${item.mealsCovered === 1 ? 'marmita' : 'marmitas'}</span>
                  ${item.freezable ? `<span class="badge badge--cold">${icon('snowflake', { size: 12 })}Congelável</span>` : '<span class="badge badge--neutral">Só geladeira</span>'}
                </span>
                ${item.reason ? `<span class="prep-item__reason">${escapeHtml(item.reason)}</span>` : ''}
                <div class="prep-item__actions">
                  ${recipe
                    ? `<button type="button" class="btn btn--soft btn--sm" data-ingredients="${escapeHtml(item.recipeId)}" data-batches="${escapeHtml(String(item.batches))}">${icon('list', { size: 16 })}Ver ingredientes</button>
                      <button type="button" class="btn btn--ghost btn--sm" data-add-all="${escapeHtml(item.recipeId)}" data-servings="${escapeHtml(String(recipe.servings * item.batches))}" data-batches="${escapeHtml(String(item.batches))}">${icon('cart', { size: 16 })}Adicionar todos à lista</button>`
                    : ''}
                  <button type="button" class="btn btn--ghost btn--sm" data-swap-recipe="${escapeHtml(item.recipeId)}" data-pool="${escapeHtml(item.pool)}" data-covered="${escapeHtml(String(item.mealsCovered))}">${icon('refresh', { size: 16 })}Trocar receita</button>
                </div>
              </div>
            </li>`;
        })
        .join('')}
    </ul>

    ${nutritionSummaryHtml(plan.nutrition, meals)}

    <h3 class="meal-plan__title">Sua semana</h3>
    <p class="meal-plan__lead week__help">${icon('grip', { size: 14 })}Arraste uma marmita pelo ${icon('grip', { size: 14 })} para outro dia, ou toque no ${icon('grip', { size: 14 })} de uma e depois no de outra para trocar as duas de lugar. ${icon('refresh', { size: 14 })} troca a receita.</p>
    <p class="sr-only" id="meal-move-status" aria-live="polite"></p>
    <div class="week">
      ${plan.schedule
        .map((day) => {
          const dayName = days[day.day - 1] || `Dia ${day.day}`;
          return `
            <div class="week__day">
              <div class="week__name">${escapeHtml(dayName)}</div>
              <ul class="week__meals">
                ${meals
                  .filter((meal) => day.meals[meal.key])
                  .map((meal) => {
                    const slot = day.meals[meal.key];
                    const title = recipes.get(slot.recipeId)?.title || 'Receita removida';
                    const label = `${meal.label} de ${dayName.toLowerCase()}`;
                    return `
                      <li class="week__slot" data-day="${day.day}" data-meal="${escapeHtml(meal.key)}" data-pool="${meal.key === 'CAFE_DA_MANHA' ? 'BREAKFAST' : 'MAIN'}" data-title="${escapeHtml(title)}" data-label="${escapeHtml(label)}">
                        <div class="week__slot-head">
                          <span class="week__meal">${meal.label}</span>
                          <span class="week__tools">
                            <button type="button" class="icon-btn week__tool week__grip" data-move aria-pressed="false" aria-label="Mover: ${escapeHtml(label)}, ${escapeHtml(title)}" title="Arraste ou toque para mover">${icon('grip', { size: 16 })}</button>
                            <button type="button" class="icon-btn week__tool" data-swap-slot aria-label="Trocar a receita: ${escapeHtml(label)}" title="Trocar a receita">${icon('refresh', { size: 16 })}</button>
                          </span>
                        </div>
                        <span class="week__recipe">${recipeLink(slot.recipeId)}</span>
                        ${slot.freeze ? `<span class="week__freeze" title="Congelar no dia do preparo">${icon('snowflake', { size: 14 })}<span>congelar</span></span>` : ''}
                      </li>`;
                  })
                  .join('')}
              </ul>
            </div>`;
        })
        .join('')}
    </div>
    <div class="notice">${icon('info', { size: 18 })}<span>Comida pronta dura até 3 dias na geladeira.${hasFreezer ? ' As marmitas com o floco de neve vão para o congelador no dia do preparo; passe para a geladeira na noite anterior.' : ''}</span></div>
  `;
}


// ---------- metas nutricionais (marmitas) ----------

const NUTRIENT_FIELDS = [
  { key: 'caloriesKcal', label: 'Calorias', short: 'kcal', unit: 'kcal', min: 500, max: 6000, step: 50 },
  { key: 'proteinsGrams', label: 'Proteínas', short: 'proteína', unit: 'g', min: 10, max: 400, step: 5 },
  { key: 'carbohydratesGrams', label: 'Carboidratos', short: 'carbo', unit: 'g', min: 10, max: 900, step: 5 },
  { key: 'fatsGrams', label: 'Gorduras', short: 'gordura', unit: 'g', min: 10, max: 400, step: 5 },
];
const GOAL_MODES = [
  { key: 'NONE', label: 'Sem meta, só quero comer' },
  { key: 'SHARED', label: 'Uma meta para todos' },
  { key: 'PER_PERSON', label: 'Uma para cada pessoa' },
];

function goalFieldsHtml(prefix, goal) {
  return `
    <div class="goal-fields">
      ${NUTRIENT_FIELDS.map(
        (field) => `
          <div class="field field--compact">
            <label for="${prefix}-${field.key}">${field.label} <span class="muted">(${field.unit}/dia)</span></label>
            <input id="${prefix}-${field.key}" data-goal-field="${field.key}" type="number" inputmode="numeric"
              min="${field.min}" max="${field.max}" step="${field.step}" placeholder="—"
              value="${goal && goal[field.key] != null ? Number(goal[field.key]) : ''}" />
          </div>`,
      ).join('')}
    </div>`;
}

function goalsFormHtml(household) {
  const goals = household.nutritionGoals || { mode: 'NONE', shared: null, adults: [], children: [], consentAt: null };
  const people = [
    ...Array.from({ length: household.adults }, (_, index) => ({ id: `goal-a${index}`, kind: 'adults', index, label: `Adulto ${index + 1}`, goal: goals.adults?.[index] })),
    ...Array.from({ length: household.children }, (_, index) => ({ id: `goal-c${index}`, kind: 'children', index, label: `Criança ${index + 1}`, goal: goals.children?.[index] })),
  ];
  return `
    <form id="goals-form" class="form" novalidate>
      <fieldset class="field">
        <legend>Como você quer as metas</legend>
        <div class="chip-picker">
          ${GOAL_MODES.map(
            (mode) => `
              <label class="chip-toggle">
                <input type="radio" name="goal-mode" value="${mode.key}" ${goals.mode === mode.key ? 'checked' : ''} />
                <span>${icon('check', { size: 14 })}${mode.label}</span>
              </label>`,
          ).join('')}
        </div>
      </fieldset>
      <div data-goal-block="SHARED" ${goals.mode === 'SHARED' ? '' : 'hidden'}>
        <p class="hint">Vale para cada pessoa da casa. Deixe em branco o que não quiser acompanhar.</p>
        ${goalFieldsHtml('goal-shared', goals.shared)}
      </div>
      <div data-goal-block="PER_PERSON" ${goals.mode === 'PER_PERSON' ? '' : 'hidden'}>
        <p class="hint">Pessoa sem meta fica em branco. Não pedimos nome nem idade.</p>
        ${people
          .map(
            (person) => `
              <fieldset class="goal-person" data-goal-person="${person.kind}" data-index="${person.index}">
                <legend>${person.label}</legend>
                ${goalFieldsHtml(person.id, person.goal)}
              </fieldset>`,
          )
          .join('')}
      </div>
      <label class="check goal-consent" data-goal-consent ${goals.mode === 'NONE' ? 'hidden' : ''}>
        <input type="checkbox" id="goal-consent" ${goals.consentAt ? 'checked' : ''} />
        <span>Concordo em guardar essas metas na minha conta para calcular o resumo das marmitas. Posso apagar quando quiser escolhendo “Sem meta”.</span>
      </label>
      <button type="submit" class="btn btn--primary">${icon('check', { size: 18 })}Salvar metas</button>
    </form>`;
}

function readGoalFields(root) {
  const goal = {};
  root.querySelectorAll('[data-goal-field]').forEach((input) => {
    const raw = input.value.trim();
    goal[input.dataset.goalField] = raw === '' ? null : Number(raw);
  });
  return goal;
}

/** Mesmas regras da API, conferidas aqui só para avisar na hora. */
function goalProblem(goal) {
  for (const field of NUTRIENT_FIELDS) {
    const value = goal[field.key];
    if (value === null) continue;
    if (!Number.isInteger(value) || value < field.min || value > field.max) {
      return `${field.label}: use um número inteiro de ${field.min} a ${field.max} ${field.unit}.`;
    }
  }
  return null;
}

const hasAnyGoal = (goal) => NUTRIENT_FIELDS.some((field) => goal[field.key] !== null);

function readGoalsForm(form) {
  const mode = form.querySelector('input[name="goal-mode"]:checked')?.value || 'NONE';
  if (mode === 'NONE') return { payload: { mode } };
  const consent = form.querySelector('#goal-consent').checked;
  if (mode === 'SHARED') {
    const shared = readGoalFields(form.querySelector('[data-goal-block="SHARED"]'));
    const problem = goalProblem(shared) || (hasAnyGoal(shared) ? null : 'Preencha pelo menos um valor da meta (por exemplo, as calorias).');
    return { problem, payload: { mode, shared, consent } };
  }
  const adults = [];
  const children = [];
  let problem = null;
  form.querySelectorAll('[data-goal-person]').forEach((fieldset) => {
    const goal = readGoalFields(fieldset);
    problem ||= goalProblem(goal) && `${fieldset.querySelector('legend').textContent}: ${goalProblem(goal)}`;
    (fieldset.dataset.goalPerson === 'adults' ? adults : children).push(goal);
  });
  if (!problem && ![...adults, ...children].some(hasAnyGoal)) {
    problem = 'Preencha a meta de pelo menos uma pessoa, ou escolha “Sem meta”.';
  }
  return { problem, payload: { mode, adults, children, consent } };
}

const formatInt = (value) => Number(value).toLocaleString('pt-BR', { maximumFractionDigits: 0 });

function nutritionSummaryHtml(nutrition, meals) {
  if (!nutrition || !nutrition.totalMeals) return '';
  const avg = nutrition.averagePerPortion;
  const mealNames = meals.map((meal) => meal.label.toLowerCase()).join(' e ');
  const known = NUTRIENT_FIELDS.filter((field) => avg[field.key] !== null);
  if (!known.length) {
    return `
      <h3 class="meal-plan__title">Nutrição das marmitas</h3>
      <div class="notice">${icon('info', { size: 18 })}<span>As receitas deste plano não têm informação nutricional.</span></div>`;
  }
  const days = nutrition.days;
  const dayNames = days.length === 5 ? WEEKDAYS.slice(0, 5) : WEEKDAYS;

  const personHtml = (person) => {
    const bars = NUTRIENT_FIELDS.filter((field) => person.percent[field.key] !== null)
      .map((field) => {
        const pct = person.percent[field.key];
        return `
          <div class="nutri-bar">
            <div class="nutri-bar__text"><span>${field.label}</span><span><strong>${formatInt(person.intake[field.key])}</strong> de ${formatInt(person.goal[field.key])} ${field.unit} · ${pct}%</span></div>
            <progress max="100" value="${Math.min(100, pct)}" aria-label="${field.label}: ${pct}% da meta do dia"></progress>
          </div>`;
      })
      .join('');
    return `
      <li class="nutri-person">
        <div class="nutri-person__head"><strong>${escapeHtml(person.label)}</strong><span class="muted">${person.kind === 'CHILD' ? 'meia porção' : '1 porção'} por marmita</span></div>
        ${bars || `<p class="muted nutri-person__none">Sem meta. As marmitas dão ${formatInt(person.intake.caloriesKcal ?? 0)} kcal por dia.</p>`}
      </li>`;
  };

  return `
    <h3 class="meal-plan__title">Nutrição das marmitas</h3>
    <p class="meal-plan__lead">Média por dia, só do que está nas marmitas (${escapeHtml(mealNames)}). O resto do dia fica por sua conta. Valores por porção de adulto.</p>
    <div class="nutri-avg">
      ${known.map((field) => `<div class="nutri-avg__item"><strong>${formatInt(avg[field.key])}${field.unit === 'g' ? ' g' : ''}</strong><span>${field.unit === 'kcal' ? 'kcal' : field.short}</span></div>`).join('')}
    </div>
    ${nutrition.missingMeals
      ? `<div class="notice notice--warn">${icon('alert', { size: 18 })}<span>${nutrition.missingMeals} de ${nutrition.totalMeals} marmitas são de receitas sem informação nutricional e não entram na conta.</span></div>`
      : ''}
    ${nutrition.people.length
      ? `<ul class="nutri-people">${nutrition.people.map(personHtml).join('')}</ul>`
      : '<p class="hint">Quer comparar com uma meta? Defina em “Metas nutricionais”, ao lado do formulário da família.</p>'}
    <details class="nutri-days">
      <summary>Ver dia a dia</summary>
      <div class="table-scroll">
        <table>
          <thead><tr><th scope="col">Dia</th>${known.map((field) => `<th scope="col">${field.label} (${field.unit})</th>`).join('')}</tr></thead>
          <tbody>
            ${days
              .map(
                (day) => `<tr><th scope="row">${escapeHtml(dayNames[day.day - 1] || `Dia ${day.day}`)}${day.missing ? ' *' : ''}</th>${known
                  .map((field) => `<td>${day[field.key] === null ? '—' : formatInt(day[field.key])}</td>`)
                  .join('')}</tr>`,
              )
              .join('')}
          </tbody>
        </table>
      </div>
      ${days.some((day) => day.missing) ? '<p class="hint">* Dia com marmita sem informação nutricional.</p>' : ''}
    </details>`;
}

/** Baixa um arquivo gerado pela API (o link temporário é apagado logo depois). */
function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.hidden = true;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/** Marcações do painel de ingredientes das marmitas (por receita), enquanto o site está aberto. */
const mealPrepChecks = new Map();
/** Desliga os eventos do mover marmitas da grade anterior (ao redesenhar ou trocar de tela). */
let detachMealMove = null;

// ---------- armazém (gratuito) ----------

// Mesmas regras da API (AddPantryItemsDto / PANTRY_MAX_ITEMS): conferidas aqui só para avisar na hora.
const PANTRY_ADD_MAX = 20;

/**
 * Armazém: o que a pessoa tem em casa. Serve para buscar receitas na home ("Usar meu
 * armazém") e, no Premium, para as marmitas darem preferência ao que já tem.
 */
async function renderPantry(navId) {
  const container = document.getElementById('profile-tab-content');
  container.innerHTML = '<div class="skeleton skeleton-plan"></div>';
  let data;
  try {
    data = await api.getPantry();
  } catch (error) {
    if (isStaleNav(navId)) return;
    container.innerHTML = emptyStateHtml({ iconName: 'alert', title: 'Não deu para carregar o armazém', text: messageFromError(error) });
    return;
  }
  if (isStaleNav(navId)) return;

  container.innerHTML = `
    <section class="section-card pantry">
      ${sectionHead('pantry', 'Seu armazém', 'O que você tem na geladeira e no armário. Use para achar receitas e montar marmitas com o que já está em casa.')}
      <form id="pantry-form" class="pantry__form" novalidate>
        <div class="search__field">
          ${icon('plus', { size: 18 })}
          <input id="pantry-input" type="text" autocomplete="off" maxlength="300" placeholder="Ex.: arroz, feijão, ovo" aria-label="Itens para adicionar ao armazém, separados por vírgula" />
        </div>
        <button type="submit" class="btn btn--primary">Adicionar</button>
      </form>
      <p class="pantry__hint">Separe por vírgula para adicionar vários de uma vez.</p>
      <div id="pantry-body" aria-live="polite"></div>
    </section>
  `;

  const body = document.getElementById('pantry-body');
  const input = document.getElementById('pantry-input');

  function draw() {
    const { items, max } = data;
    body.innerHTML = items.length
      ? `
        <div class="pantry__head">
          <span class="pantry__count">${items.length} de ${max} itens</span>
          <button type="button" id="pantry-clear" class="btn btn--ghost btn--sm">${icon('trash', { size: 16 })}Esvaziar</button>
        </div>
        <ul class="pantry__list">
          ${items
            .map(
              (item) => `
                <li class="tag">${escapeHtml(item.name)}<button type="button" class="tag__remove" data-pantry-remove="${escapeHtml(item.id)}" aria-label="Tirar ${escapeHtml(item.name)} do armazém">${icon('x', { size: 12 })}</button></li>`,
            )
            .join('')}
        </ul>
        <div class="pantry__actions">
          <button type="button" id="pantry-search" class="btn btn--soft">${icon('search', { size: 18 })}Buscar receitas com o que tenho</button>
          <a class="btn btn--ghost" href="#/profile/meal-prep">${icon('lunchbox', { size: 18 })}Usar nas marmitas</a>
        </div>
        <p class="pantry__hint">As receitas não precisam usar tudo: aparecem primeiro as que usam mais do que você tem.</p>`
      : emptyStateHtml({ iconName: 'pantry', title: 'Seu armazém está vazio', text: 'Adicione o que você tem em casa, como "frango, tomate, arroz".' });

    document.getElementById('pantry-clear')?.addEventListener('click', async (event) => {
      const confirmed = await confirmDialog({
        title: 'Esvaziar o armazém?',
        message: 'Todos os itens saem do armazém.',
        confirmLabel: 'Esvaziar',
        danger: true,
      });
      if (!confirmed) return;
      await withBusy(event.currentTarget, async () => {
        try {
          data = await api.clearPantry();
          if (isStaleNav(navId)) return;
          draw();
          toast('Armazém esvaziado.', 'success');
        } catch (error) {
          toast(messageFromError(error), 'error');
        }
      });
    });

    document.getElementById('pantry-search')?.addEventListener('click', () => {
      lastSearch.pantry = true;
      lastSearch.page = 1;
      navigate('/recipes');
    });
  }

  body.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-pantry-remove]');
    if (!button) return;
    button.disabled = true;
    try {
      data = await api.removePantryItem(button.dataset.pantryRemove);
      if (isStaleNav(navId)) return;
      draw();
    } catch (error) {
      button.disabled = false;
      toast(messageFromError(error), 'error');
    }
  });

  document.getElementById('pantry-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const names = [...new Set(input.value.split(',').map((part) => part.trim().toLowerCase().replace(/\s+/g, ' ')).filter(Boolean))];
    if (!names.length) {
      input.focus();
      return;
    }
    const invalid = names.find((name) => name.length < 2 || name.length > 50 || !INGREDIENT_PATTERN.test(name));
    if (invalid) {
      toast(`"${invalid}" não parece um alimento: use só letras (ex.: pão de queijo).`, 'error');
      return;
    }
    if (names.length > PANTRY_ADD_MAX) {
      toast(`Adicione até ${PANTRY_ADD_MAX} itens por vez.`, 'error');
      return;
    }
    const submit = event.submitter || event.currentTarget.querySelector('[type="submit"]');
    await withBusy(submit, async () => {
      try {
        data = await api.addPantryItems(names);
        if (isStaleNav(navId)) return;
        input.value = '';
        draw();
        input.focus();
      } catch (error) {
        toast(messageFromError(error), 'error');
      }
    });
  });

  draw();
}

async function renderMealPrep(navId, plan) {
  const container = document.getElementById('profile-tab-content');

  if (!isPremium(plan)) {
    container.innerHTML = `
      <div class="basic-card">
        <span class="plan-badge">${icon('star', { size: 14 })}Premium</span>
        <h2>Marmitas da semana, planejadas para a sua família</h2>
        <p>Diga quantas pessoas comem, quanto tempo você quer passar na cozinha e quais refeições quer levar. O plano escolhe as receitas pelo seu gosto e diz quanto fazer de cada uma.</p>
        <ul class="perk-list">
          <li>${icon('check', { size: 18 })}Quantidades certas para adultos e crianças</li>
          <li>${icon('check', { size: 18 })}Receitas que cabem no tempo que você tem</li>
          <li>${icon('check', { size: 18 })}Café da manhã, almoço e jantar, da segunda ao domingo</li>
          <li>${icon('check', { size: 18 })}Avisa o que vai para o congelador</li>
        </ul>
        ${await trialHintHtml()}
        <a class="btn btn--primary basic-card__cta" href="#/profile">${icon('star', { size: 16 })}Conhecer o Premium</a>
      </div>
    `;
    return;
  }

  detachMealMove?.();
  detachMealMove = null;
  container.innerHTML = '<div class="skeleton skeleton-plan"></div>';
  let household;
  let current;
  let food;
  try {
    [household, { plan: current }, food] = await Promise.all([api.getHousehold(), api.getMealPrepPlan(), api.getFoodPreferences()]);
  } catch (error) {
    if (isStaleNav(navId)) return;
    container.innerHTML = emptyStateHtml({ iconName: 'alert', title: 'Não deu para carregar as marmitas', text: messageFromError(error) });
    return;
  }
  if (isStaleNav(navId)) return;

  const values = household.configured ? household : HOUSEHOLD_DEFAULTS;
  container.innerHTML = `
    <div class="meal-prep">
      <section class="section-card meal-prep__form">
        ${sectionHead('users', 'Sua família', 'Só quantidades: nada de nomes ou idades.')}
        ${householdFormHtml(values)}
        <p class="meal-prep__diets">${icon('chef', { size: 16 })}<span>Alimentação: <strong>${escapeHtml(dietNamesHtml(food.diets))}</strong> · <a href="#/profile">alterar no perfil</a></span></p>
      </section>
      ${household.configured
        ? `<section class="section-card meal-prep__goals" id="goals-card">
            ${sectionHead('flame', 'Metas nutricionais', 'Opcional. Por dia, para comparar com o que as marmitas dão.')}
            ${goalsFormHtml(household)}
          </section>`
        : ''}
      <section class="section-card meal-prep__plan" id="meal-plan" aria-live="polite">
        <div class="meal-plan__head">
          ${sectionHead('lunchbox', 'Plano da semana', current ? `Montado em ${escapeHtml(formatDate(current.generatedAt))}, pelo que você curte.` : 'Escolhido pelo que você curte.')}
          ${current
            ? `<div class="meal-plan__actions">
                ${current.cooking.length ? `<button type="button" id="download-plan-pdf" class="btn btn--ghost btn--sm">${icon('download', { size: 16 })}Baixar PDF</button>` : ''}
                ${current.cooking.length ? `<button type="button" id="download-plan-calendar" class="btn btn--ghost btn--sm">${icon('bell', { size: 16 })}Lembretes</button>` : ''}
                <button type="button" id="regenerate-plan" class="btn btn--soft btn--sm">${icon('refresh', { size: 16 })}Outra sugestão</button>
              </div>`
            : ''}
        </div>
        <div id="meal-plan-body">
          ${current
            ? mealPlanHtml(current)
            : emptyStateHtml({ iconName: 'lunchbox', title: 'Nenhum plano ainda', text: household.configured ? 'Toque em "Salvar e montar o plano" para ver a sugestão da semana.' : 'Preencha os dados da família e monte o seu primeiro plano.' })}
        </div>
      </section>
    </div>
  `;

  const form = document.getElementById('household-form');
  form.querySelectorAll('[data-step]').forEach((button) =>
    button.addEventListener('click', () => {
      const input = form.querySelector(`#${button.dataset.target}`);
      const next = Number(input.value || 0) + Number(button.dataset.step);
      input.value = String(Math.min(Number(input.max), Math.max(Number(input.min), next)));
    }),
  );

  const generate = async (button) =>
    withBusy(button, async () => {
      try {
        const { plan: generated } = await api.generateMealPrepPlan();
        if (isStaleNav(navId)) return;
        await renderMealPrep(navId, plan);
        if (isStaleNav(navId)) return;
        document.getElementById('meal-plan')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        toast(generated.cooking.length ? 'Plano da semana pronto!' : 'Não encontramos receitas para essas refeições.', generated.cooking.length ? 'success' : 'info');
      } catch (error) {
        toast(messageFromError(error), 'error');
      }
    });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = readHouseholdForm(form);
    const problem = householdError(data);
    if (problem) {
      toast(problem, 'error');
      return;
    }
    const submit = event.submitter || form.querySelector('[type="submit"]');
    try {
      await withBusy(submit, () => api.updateHousehold(data));
    } catch (error) {
      toast(messageFromError(error), 'error');
      return;
    }
    await generate(submit);
  });

  document.getElementById('regenerate-plan')?.addEventListener('click', (event) => generate(event.currentTarget));

  // PDF do plano: gerado pela API (com os ingredientes nas quantidades do plano).
  document.getElementById('download-plan-pdf')?.addEventListener('click', (event) =>
    withBusy(event.currentTarget, async () => {
      try {
        const blob = await api.getMealPrepPdf();
        const today = new Date();
        const stamp = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
        downloadBlob(blob, `marmitas-da-semana-${stamp}.pdf`);
        toast('PDF das marmitas baixado.', 'success');
      } catch (error) {
        toast(messageFromError(error), 'error');
      }
    }),
  );

  // Metas: mostra só o bloco do modo escolhido.
  const goalsForm = document.getElementById('goals-form');
  if (goalsForm) {
    const syncGoalMode = () => {
      const mode = goalsForm.querySelector('input[name="goal-mode"]:checked')?.value || 'NONE';
      goalsForm.querySelectorAll('[data-goal-block]').forEach((block) => {
        block.hidden = block.dataset.goalBlock !== mode;
      });
      goalsForm.querySelector('[data-goal-consent]').hidden = mode === 'NONE';
    };
    goalsForm.querySelectorAll('input[name="goal-mode"]').forEach((input) => input.addEventListener('change', syncGoalMode));
    goalsForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const { problem, payload } = readGoalsForm(goalsForm);
      if (problem) {
        toast(problem, 'error');
        return;
      }
      if (payload.mode !== 'NONE' && !payload.consent) {
        toast('Para guardar metas, marque que concorda em salvá-las na sua conta.', 'error');
        goalsForm.querySelector('#goal-consent').focus();
        return;
      }
      const submit = event.submitter || goalsForm.querySelector('[type="submit"]');
      try {
        await withBusy(submit, () => api.updateNutritionGoals(payload));
      } catch (error) {
        toast(messageFromError(error), 'error');
        return;
      }
      toast(payload.mode === 'NONE' ? 'Metas apagadas.' : 'Metas salvas!', 'success');
      if (isStaleNav(navId)) return;
      await renderMealPrep(navId, plan);
      document.getElementById(current ? 'meal-plan' : 'goals-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  // Lembretes no calendário (.ics): gerado pela API na hora, nada fica guardado.
  document.getElementById('download-plan-calendar')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    const hasFreezer = current.schedule.some((day) => Object.values(day.meals).some((meal) => meal.freeze));
    const done = await openCalendarDialog({
      hasFreezer,
      download: async (params) => {
        const blob = await api.getMealPrepCalendar(params);
        downloadBlob(blob, `lembretes-marmitas-${params.week}.ics`);
      },
    });
    if (done) toast('Lembretes baixados. Abra o arquivo para colocar no calendário.', 'success');
    button.focus({ preventScroll: true });
  });

  bindMealPlanBody();

  /** Redesenha só o plano (sem recarregar a página) e religa os botões. */
  function showPlan(next) {
    current = next;
    detachMealMove?.();
    detachMealMove = null;
    const planBody = document.getElementById('meal-plan-body');
    if (!planBody) return;
    planBody.innerHTML = mealPlanHtml(current);
    bindMealPlanBody();
  }

  /** Edição recusada porque o plano mudou em outra tela (409): recarrega tudo. */
  async function handleEditError(error) {
    toast(messageFromError(error), 'error');
    if (error?.status === 409 && !isStaleNav(navId)) await renderMealPrep(navId, plan);
  }

  function bindMealPlanBody() {
    const body = document.getElementById('meal-plan-body');
    if (!body || !current) return;

    // Ingredientes de cada marmita: painel por cima da tela, sem sair do plano.
    const recipeTitle = (id) => current?.recipes.find((recipe) => recipe.id === id)?.title || 'Receita';
    body.querySelectorAll('[data-ingredients]').forEach((button) =>
      button.addEventListener('click', async () => {
        const recipeId = button.dataset.ingredients;
        if (!mealPrepChecks.has(recipeId)) mealPrepChecks.set(recipeId, new Set());
        await openIngredientsSheet({
          recipeId,
          title: recipeTitle(recipeId),
          batches: Number(button.dataset.batches) || 1,
          checked: mealPrepChecks.get(recipeId),
        });
        if (!isStaleNav(navId)) button.focus({ preventScroll: true });
      }),
    );
    body.querySelectorAll('[data-add-all]').forEach((button) =>
      button.addEventListener('click', () =>
        withBusy(button, async () => {
          try {
            // Nas quantidades do plano (ex.: 2× a receita).
            const batches = Number(button.dataset.batches) || 1;
            const result = await api.addRecipeToShoppingList(
              button.dataset.addAll,
              [],
              batches !== 1 ? Number(button.dataset.servings) : null,
            );
            toast(shoppingResultMessage(result), 'success');
          } catch (error) {
            toast(messageFromError(error), 'error');
          }
        }),
      ),
    );

    // Trocar a receita: de uma marmita (grade) ou de todas as marmitas de uma receita.
    const replace = async (button, target, scopePayload, subtitle) => {
      const recipeId = await openRecipePicker({
        target,
        heading: 'Trocar receita',
        subtitle,
        imageUrl: imageSrc,
      });
      if (!recipeId || isStaleNav(navId)) return;
      await withBusy(button, async () => {
        try {
          const { plan: next } = await api.replaceMealPrepMeal({ revision: current.revision ?? 0, recipeId, ...scopePayload });
          if (isStaleNav(navId)) return;
          showPlan(next);
          toast('Receita trocada.', 'success');
        } catch (error) {
          await handleEditError(error);
        }
      });
    };
    body.querySelectorAll('[data-swap-recipe]').forEach((button) =>
      button.addEventListener('click', () => {
        const recipeId = button.dataset.swapRecipe;
        const covered = Number(button.dataset.covered) || 1;
        replace(
          button,
          { recipeId, pool: button.dataset.pool },
          { scope: 'RECIPE', currentRecipeId: recipeId, pool: button.dataset.pool },
          `No lugar de “${recipeTitle(recipeId)}” (${covered} ${covered === 1 ? 'marmita' : 'marmitas'})`,
        );
      }),
    );
    body.querySelectorAll('[data-swap-slot]').forEach((button) =>
      button.addEventListener('click', () => {
        const slot = button.closest('.week__slot');
        const day = Number(slot.dataset.day);
        const meal = slot.dataset.meal;
        replace(button, { day, meal }, { scope: 'SLOT', slot: { day, meal } }, `${slot.dataset.label}: no lugar de “${slot.dataset.title}”`);
      }),
    );

    // Mover marmitas (arrastar ou tocar em duas).
    const grid = body.querySelector('.week');
    const status = body.querySelector('#meal-move-status');
    if (grid) {
      detachMealMove = attachMealMove(grid, {
        announce: (text) => {
          if (status) status.textContent = text;
        },
        onMove: async (from, to) => {
          grid.classList.add('is-busy');
          try {
            const { plan: next } = await api.moveMealPrepMeal({ revision: current.revision ?? 0, from, to });
            if (isStaleNav(navId)) return;
            showPlan(next);
            const moved = document.querySelector(`.week__slot[data-day="${to.day}"][data-meal="${to.meal}"] [data-move]`);
            moved?.focus({ preventScroll: true });
            const message = 'Marmita movida.';
            const live = document.getElementById('meal-move-status');
            if (live) live.textContent = message;
            toast(message, 'success');
          } catch (error) {
            grid.classList.remove('is-busy');
            await handleEditError(error);
          }
        },
      });
    }
  }
}

function dayParts(isoDate) {
  const date = new Date(`${isoDate}T12:00:00`);
  return {
    day: date.toLocaleDateString('pt-BR', { day: '2-digit' }),
    month: date.toLocaleDateString('pt-BR', { month: 'short' }).replace('.', ''),
  };
}

// ---------- assinatura do Premium (Mercado Pago) e teste grátis ----------

/** Dias do teste grátis para quem ainda não entrou (mesmo valor da API: PREMIUM_TRIAL_DAYS). */
const TRIAL_DAYS = 7;

/** Teste grátis disponível para esta conta? ({ days } ou null). Em erro, não promete nada. */
async function availableTrial() {
  try {
    const info = await api.getSubscription();
    return info.trial?.available ? { days: Number(info.trial.days) || TRIAL_DAYS } : null;
  } catch {
    return null;
  }
}

/** Linha "7 dias grátis, sem cartão" dos avisos do Básico (só para quem ainda pode testar). */
async function trialHintHtml() {
  const trial = await availableTrial();
  return trial
    ? `<p class="trial-hint">${icon('star', { size: 15 })}<span>Teste <strong>${trial.days} dias grátis</strong>, sem cadastrar cartão de crédito.</span></p>`
    : '';
}

const PREMIUM_PERKS = [
  'Receita do dia no seu e-mail, escolhida para você',
  'Plano de marmitas da semana para a sua família',
  'Lista de compras a partir das receitas',
  'Preferências alimentares nas recomendações',
  'Até 10 pastas de favoritas',
];

const formatPrice = (price) =>
  Number(price.amount).toLocaleString('pt-BR', { style: 'currency', currency: price.currency || 'BRL' });

/** Só redireciona para o Mercado Pago (https); qualquer outro endereço é recusado. */
function isMercadoPagoUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && /(^|\.)mercadopago\.com(\.br)?$/i.test(url.hostname);
  } catch {
    return false;
  }
}

function goToCheckout(url) {
  if (!isMercadoPagoUrl(url)) {
    toast('Endereço de pagamento inválido. Tente de novo.', 'error');
    return;
  }
  location.assign(url);
}

/** Bloco de assinatura (Básico e Premium): botões conforme a situação. */
function subscriptionPanelHtml(info) {
  const price = formatPrice(info.price);
  const sub = info.subscription;
  const pending = sub?.status === 'pending';
  const authorized = sub?.status === 'authorized' || sub?.status === 'paused';
  const cancelled = sub?.status === 'cancelled';
  const subscribeLabel = `${icon('star', { size: 16 })}Assinar por ${price}/mês`;
  const subscribeButton = info.checkoutAvailable
    ? `<button type="button" class="btn btn--primary" data-sub-action="checkout">${subscribeLabel}</button>`
    : `<button type="button" class="btn btn--primary" disabled>Assinatura indisponível no momento</button>`;

  let status = '';
  let actions = '';
  if (pending) {
    status = `<p class="subscription__status">${icon('clock', { size: 16 })}Pagamento iniciado e ainda não confirmado pelo Mercado Pago.</p>`;
    actions = `
      ${sub.checkoutUrl ? `<button type="button" class="btn btn--primary" data-sub-action="continue">Continuar pagamento</button>` : subscribeButton}
      <button type="button" class="btn btn--ghost" data-sub-action="sync">${icon('refresh', { size: 16 })}Já paguei</button>`;
  } else if (authorized) {
    status = `<p class="subscription__status subscription__status--ok">${icon('check', { size: 16 })}Assinatura ativa · ${price}/mês${sub.nextPaymentAt ? ` · próxima cobrança em ${escapeHtml(formatDate(sub.nextPaymentAt))}` : ''}</p>`;
    actions = `<button type="button" class="btn btn--ghost btn--sm subscription__cancel" data-sub-action="cancel">Cancelar assinatura</button>`;
  } else if (cancelled && info.premiumUntil) {
    status = `<p class="subscription__status">${icon('info', { size: 16 })}Assinatura cancelada. O Premium vai até ${escapeHtml(formatDate(info.premiumUntil))} e não renova.</p>`;
    actions = subscribeButton;
  } else if (info.trial.active) {
    status = `<p class="subscription__status">${icon('clock', { size: 16 })}Teste grátis até ${escapeHtml(formatDate(info.trial.endsAt))}.</p>`;
    actions = subscribeButton;
  } else if (info.premiumUntil) {
    status = `<p class="subscription__status">${icon('check', { size: 16 })}Premium até ${escapeHtml(formatDate(info.premiumUntil))}.</p>`;
    actions = subscribeButton;
  } else {
    actions = `
      ${info.trial.available ? `<button type="button" class="btn btn--primary" data-sub-action="trial">Testar ${Number(info.trial.days)} dias grátis</button>` : ''}
      ${info.trial.available ? subscribeButton.replace('btn--primary', 'btn--soft') : subscribeButton}`;
  }

  return `
    ${status}
    <div class="subscription__actions">${actions}</div>
  `;
}

/** Liga os botões do bloco de assinatura. `rerender` redesenha a tela depois da ação. */
function bindSubscriptionActions(container, info, rerender) {
  const price = formatPrice(info.price);
  container.querySelectorAll('[data-sub-action]').forEach((button) =>
    button.addEventListener('click', async () => {
      const action = button.dataset.subAction;
      try {
        if (action === 'trial') {
          const ok = await confirmDialog({
            title: `Testar o Premium por ${Number(info.trial.days)} dias?`,
            message: 'Sem cartão e sem cobrança. No fim do teste, a conta volta ao plano Básico.',
            confirmLabel: 'Começar teste grátis',
            cancelLabel: 'Agora não',
            iconName: 'star',
          });
          if (!ok) return;
          const result = await withBusy(button, () => api.startTrial());
          planCache = undefined;
          toast(`Teste grátis ativado até ${formatDate(result.trial.endsAt)}!`, 'success');
          rerender();
        } else if (action === 'checkout') {
          const ok = await confirmDialog({
            title: 'Assinar o Premium?',
            message: `${price} por mês, com renovação automática. Você vai para a página de pagamento do Mercado Pago${info.trial.active ? ', e a cobrança começa hoje' : ''}.`,
            confirmLabel: 'Ir para o pagamento',
            cancelLabel: 'Agora não',
            iconName: 'star',
          });
          if (!ok) return;
          const { checkoutUrl } = await withBusy(button, () => api.startCheckout());
          goToCheckout(checkoutUrl);
        } else if (action === 'continue') {
          goToCheckout(info.subscription.checkoutUrl);
        } else if (action === 'sync') {
          const result = await withBusy(button, () => api.syncSubscription());
          planCache = undefined;
          if (result.subscription?.status === 'authorized') toast('Pagamento confirmado. Bem-vindo ao Premium!', 'success');
          else toast('O Mercado Pago ainda não confirmou o pagamento. Tente de novo em alguns minutos.', 'info');
          rerender();
        } else if (action === 'cancel') {
          const until = info.premiumUntil ? formatDate(info.premiumUntil) : null;
          const ok = await confirmDialog({
            title: 'Cancelar a assinatura?',
            message: until
              ? `Você continua com o Premium até ${until} e não será cobrado de novo.`
              : 'Você não será cobrado de novo.',
            confirmLabel: 'Cancelar assinatura',
            cancelLabel: 'Manter assinatura',
            danger: true,
          });
          if (!ok) return;
          await withBusy(button, () => api.cancelSubscription());
          planCache = undefined;
          toast('Assinatura cancelada.', 'info');
          rerender();
        }
      } catch (error) {
        toast(messageFromError(error), 'error');
      }
    }),
  );
}

async function renderPlanSection(plan, navId) {
  const container = document.getElementById('plan-section');
  const rerender = async () => {
    const fresh = await fetchPlan();
    if (!isStaleNav(navId)) renderPlanSection(fresh, navId).catch(() => {});
  };
  const subscription = await api.getSubscription();
  if (isStaleNav(navId)) return;

  if (!isPremium(plan)) {
    container.innerHTML = `
      <div class="basic-card offer-card">
        <span class="plan-badge plan-badge--premium">${icon('star', { size: 14 })}Premium</span>
        <h2>Cozinhe com o Premium</h2>
        <p class="offer-card__price"><strong>${escapeHtml(formatPrice(subscription.price))}</strong><span>/mês</span></p>
        ${subscription.trial.available
          ? `<p class="trial-hint trial-hint--offer">${icon('star', { size: 15 })}<span>Comece com <strong>${Number(subscription.trial.days)} dias grátis</strong>. Não precisa cadastrar cartão de crédito.</span></p>`
          : ''}
        <ul class="perk-list">
          ${PREMIUM_PERKS.map((perk) => `<li>${icon('check', { size: 18 })}${escapeHtml(perk)}</li>`).join('')}
        </ul>
        <div class="subscription">${subscriptionPanelHtml(subscription)}</div>
        <p class="offer-card__fine">${subscription.trial.available ? 'No teste grátis não há cobrança: no fim, a conta volta sozinha ao plano Básico. ' : ''}Assinatura pelo Mercado Pago. Cancele quando quiser. <a href="#/terms">Termos de Uso</a></p>
      </div>
    `;
    bindSubscriptionActions(container, subscription, rerender);
    return;
  }

  const [preferences, insights, food] = await Promise.all([
    api.getDailyRecipePreferences(),
    api.getDailyRecipeInsights(),
    api.getFoodPreferences(),
  ]);
  if (isStaleNav(navId)) return;

  const labels = (entries, kind) =>
    entries.length
      ? `<div class="badges">${entries.map((entry) => `<span class="badge badge--${kind}">${escapeHtml(entry.label)}</span>`).join('')}</div>`
      : '<span class="muted">Ainda nada por aqui.</span>';

  container.innerHTML = `
    <div class="profile-layout">
      <div class="premium-card">
        <span class="icon-bg">${icon('star', { size: 160 })}</span>
        <span class="plan-badge plan-badge--on-gold">${icon('star', { size: 14 })}Premium ativo</span>
        <div class="subscription subscription--premium">${subscriptionPanelHtml(subscription)}</div>
        <h2>Sua receita do dia</h2>
        <div class="premium-card__panel">
          <label class="switch">
            <span class="switch__text">
              <strong>Receber por e-mail</strong>
              <span>Todo dia às 6h.</span>
            </span>
            <input type="checkbox" id="daily-recipe-enabled" ${preferences.enabled ? 'checked' : ''} />
          </label>
        </div>
      </div>

      <div class="section-card">
        ${sectionHead('sparkles', 'O que aprendemos sobre você', 'Baseado nos seus votos nas receitas.')}
        <div class="stats-inline">
          <div class="stat"><span class="stat__icon stat__icon--like">${icon('thumbsUp', { size: 18 })}</span><div><div class="stat__label">Gostei</div><div class="stat__value">${Number(insights.totals.likes)}</div></div></div>
          <div class="stat"><span class="stat__icon stat__icon--dislike">${icon('thumbsDown', { size: 18 })}</span><div><div class="stat__label">Não curti</div><div class="stat__value">${Number(insights.totals.dislikes)}</div></div></div>
        </div>
        <div class="taste">
          <div class="taste__row"><span class="taste__label">Curte</span>${labels(insights.tasteProfile.liked, 'like')}</div>
          <div class="taste__row"><span class="taste__label">Evita</span>${labels(insights.tasteProfile.disliked, 'dislike')}</div>
        </div>
      </div>

      <div class="section-card profile-layout__full">
        ${sectionHead('chef', 'Preferências alimentares', 'Valem para a receita do dia e para as marmitas. Escolha uma ou mais.')}
        <form id="food-preferences-form" class="food-prefs">
          <div class="food-prefs__options">
            ${DIETS.map(
              (diet) => `
                <label class="food-prefs__option">
                  <input type="checkbox" name="diet" value="${diet.key}" ${food.diets.includes(diet.key) ? 'checked' : ''} />
                  <span class="food-prefs__box">
                    <span class="food-prefs__check" aria-hidden="true">${icon('check', { size: 16 })}</span>
                    <span><strong>${diet.label}</strong><small>${escapeHtml(diet.hint)}</small></span>
                  </span>
                </label>`,
            ).join('')}
          </div>
          <div class="food-prefs__footer">
            <span class="hint" id="food-prefs-summary">${escapeHtml(foodPreferencesSummary(food.diets))}</span>
            <button type="submit" class="btn btn--primary btn--sm">Salvar preferências</button>
          </div>
        </form>
      </div>

      <div class="section-card profile-layout__full">
        ${sectionHead('mail', 'Receitas enviadas', 'Últimos 30 dias.')}
        ${insights.recentDeliveries.length
          ? `<ul class="timeline">${insights.recentDeliveries
              .map((delivery) => {
                const { day, month } = dayParts(delivery.deliveryDate);
                const vote =
                  delivery.feedback === 'LIKE'
                    ? `<span class="badge badge--like">${icon('thumbsUp', { size: 12 })}Gostei</span>`
                    : delivery.feedback === 'DISLIKE'
                      ? `<span class="badge badge--dislike">${icon('thumbsDown', { size: 12 })}Não curti</span>`
                      : '';
                return `
                  <li>
                    <span class="timeline__date"><strong>${escapeHtml(day)}</strong><span>${escapeHtml(month)}</span></span>
                    <span class="timeline__title">${delivery.recipe
                      ? `<a href="#/recipes/${escapeHtml(delivery.recipe.id)}">${escapeHtml(delivery.recipe.title)}</a>`
                      : '<span class="muted">Receita removida</span>'}</span>
                    ${vote}
                  </li>
                `;
              })
              .join('')}</ul>`
          : `<div class="list-empty">Nenhuma receita enviada ainda. A primeira chega amanhã às 6h${preferences.enabled ? '' : ', se você ativar o envio'}.</div>`}
      </div>
    </div>
  `;

  bindSubscriptionActions(container, subscription, rerender);

  const foodForm = document.getElementById('food-preferences-form');
  const checkedDiets = () => Array.from(foodForm.querySelectorAll('input[name="diet"]:checked')).map((el) => el.value);
  foodForm.addEventListener('change', () => {
    document.getElementById('food-prefs-summary').textContent = foodPreferencesSummary(checkedDiets());
  });
  foodForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const diets = checkedDiets();
    if (diets.length === 0) {
      toast('Escolha pelo menos uma alimentação.', 'error');
      return;
    }
    await withBusy(event.submitter, async () => {
      try {
        await api.updateFoodPreferences(diets);
        toast('Preferências salvas! Valem a partir da próxima receita do dia e do próximo plano de marmitas.', 'success');
      } catch (error) {
        toast(messageFromError(error), 'error');
      }
    });
  });

  document.getElementById('daily-recipe-enabled').addEventListener('change', async (event) => {
    const enabled = event.target.checked;
    event.target.disabled = true;
    try {
      await api.updateDailyRecipePreferences(enabled);
      toast(enabled ? 'Pronto! A receita do dia chega no seu e-mail todo dia às 6h.' : 'Envio diário desativado.', 'success');
    } catch (error) {
      event.target.checked = !enabled;
      toast(messageFromError(error), 'error');
    } finally {
      event.target.disabled = false;
    }
  });
}

// ---------- links do e-mail (receita diária) ----------

/**
 * Lê o token do link e o tira da barra de endereço (não fica no histórico do navegador).
 * Nada é registrado ao abrir a página: só com o clique. Antivírus e "safe links"
 * abrem todos os links do e-mail e não podem votar nem cancelar no lugar do usuário.
 *
 * O token fica guardado só na memória desta aba: com login, o boot desenha a tela de
 * novo depois de carregar o perfil, e nessa hora o endereço já está sem o token (era
 * isso que mandava um token vazio e dava "Link inválido" ao votar).
 */
const emailLinks = new Map();
function takeEmailLink(query, path) {
  if (query.get('token')) emailLinks.set(path, new URLSearchParams(query));
  history.replaceState(null, '', `#${path}`);
  return emailLinks.get(path) || new URLSearchParams();
}

function takeEmailToken(query, path) {
  return takeEmailLink(query, path).get('token') || '';
}

/** Página dos links do e-mail aberta sem o token (link cortado, copiado pela metade…). */
function emailLinkMissingHtml() {
  return `
    <div class="message-card">
      <div class="message-card__icon message-card__icon--danger">${icon('mail', { size: 32 })}</div>
      <h1>Abra pelo link do e-mail</h1>
      <p>Este endereço veio sem o código que identifica a sua mensagem. Toque de novo no botão dentro do e-mail da receita do dia.</p>
      <div class="actions"><a class="btn btn--primary" href="#/recipes">Ver receitas</a></div>
    </div>`;
}

function renderEmailFeedback(query) {
  const link = takeEmailLink(query, '/daily-recipe/feedback');
  const token = link.get('token') || '';
  const chosen = link.get('value') === 'DISLIKE' ? 'DISLIKE' : 'LIKE';
  if (!token) {
    app.innerHTML = emailLinkMissingHtml();
    return;
  }

  app.innerHTML = `
    <div class="message-card">
      <div class="message-card__icon">${icon('chef', { size: 34 })}</div>
      <h1>O que achou da receita de hoje?</h1>
      <p>Confirme sua resposta. Ela ajuda a escolher as próximas receitas.</p>
      <div class="vote-group">
        <button type="button" data-value="LIKE" class="vote-btn ${chosen === 'LIKE' ? 'is-active' : ''}">${icon('thumbsUp', { size: 18 })}Gostei</button>
        <button type="button" data-value="DISLIKE" class="vote-btn ${chosen === 'DISLIKE' ? 'is-active' : ''}">${icon('thumbsDown', { size: 18 })}Não curti</button>
      </div>
    </div>
  `;

  app.querySelectorAll('button[data-value]').forEach((button) => {
    button.addEventListener('click', async () => {
      await withBusy(button, async () => {
        try {
          const result = await api.emailFeedback(token, button.dataset.value);
          const liked = result.value === 'LIKE';
          const title = result.recipe ? escapeHtml(result.recipe.title) : 'a receita';
          app.innerHTML = `
            <div class="message-card">
              <div class="message-card__icon message-card__icon--success">${icon(liked ? 'thumbsUp' : 'thumbsDown', { size: 32 })}</div>
              <h1>Obrigado!</h1>
              <p>Registramos que você ${liked ? 'gostou de' : 'não curtiu'} <strong>${title}</strong>.</p>
              ${result.recipe ? `<div class="actions"><a class="btn btn--primary" href="#/recipes/${escapeHtml(result.recipe.id)}">Ver a receita</a></div>` : ''}
            </div>
          `;
        } catch (error) {
          toast(messageFromError(error), 'error');
        }
      });
    });
  });
}

/**
 * Volta do Mercado Pago. Os parâmetros que ele coloca na URL não valem nada aqui: o
 * estado vem da API, que consulta o Mercado Pago com o nosso token.
 */
async function renderSubscriptionReturn(navId) {
  // Tira da barra de endereço o que o Mercado Pago anexou (id da assinatura etc.).
  history.replaceState(null, '', `${location.pathname}#/premium/retorno`);

  if (!isLoggedIn()) {
    app.innerHTML = `
      <div class="message-card">
        <div class="message-card__icon">${icon('user', { size: 32 })}</div>
        <h1>Entre para ver a sua assinatura</h1>
        <p>Depois de entrar, abra Perfil para conferir o Premium.</p>
        <div class="actions"><a class="btn btn--primary" href="#/login">Entrar</a></div>
      </div>`;
    return;
  }

  app.innerHTML = `
    <div class="message-card" aria-live="polite">
      <div class="message-card__icon">${icon('refresh', { size: 32 })}</div>
      <h1>Confirmando a sua assinatura…</h1>
      <p>Estamos conferindo o pagamento com o Mercado Pago.</p>
    </div>`;

  let info = null;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      info = await api.syncSubscription();
    } catch {
      info = null;
    }
    if (isStaleNav(navId)) return;
    if (info?.subscription?.status !== 'pending') break;
    await new Promise((resolve) => setTimeout(resolve, 3000));
    if (isStaleNav(navId)) return;
  }
  planCache = undefined;

  const status = info?.subscription?.status;
  if (status === 'authorized') {
    app.innerHTML = `
      <div class="message-card">
        <div class="message-card__icon message-card__icon--success">${icon('star', { size: 32 })}</div>
        <h1>Bem-vindo ao Premium!</h1>
        <p>Sua assinatura está ativa${info.subscription.nextPaymentAt ? `. A próxima cobrança é em ${escapeHtml(formatDate(info.subscription.nextPaymentAt))}` : ''}.</p>
        <div class="actions">
          <a class="btn btn--primary" href="#/profile">Ver meu plano</a>
          <a class="btn btn--ghost" href="#/recipes">Ver receitas</a>
        </div>
      </div>`;
    return;
  }

  app.innerHTML = `
    <div class="message-card">
      <div class="message-card__icon">${icon('clock', { size: 32 })}</div>
      <h1>${status === 'pending' ? 'Pagamento em processamento' : 'Assinatura não confirmada'}</h1>
      <p>${
        status === 'pending'
          ? 'Assim que o Mercado Pago confirmar, o Premium é liberado. Isso costuma levar poucos minutos.'
          : 'Não encontramos um pagamento aprovado. Se você concluiu o pagamento, confira de novo em alguns minutos.'
      }</p>
      <div class="actions">
        <button type="button" class="btn btn--primary" id="subscription-retry">${icon('refresh', { size: 16 })}Conferir de novo</button>
        <a class="btn btn--ghost" href="#/profile">Ir para o perfil</a>
      </div>
    </div>`;
  document.getElementById('subscription-retry').addEventListener('click', () => renderSubscriptionReturn(navId));
}

function renderEmailUnsubscribe(query) {
  const token = takeEmailToken(query, '/daily-recipe/unsubscribe');
  if (!token) {
    app.innerHTML = emailLinkMissingHtml();
    return;
  }

  app.innerHTML = `
    <div class="message-card">
      <div class="message-card__icon message-card__icon--danger">${icon('mail', { size: 32 })}</div>
      <h1>Parar de receber a receita do dia?</h1>
      <p>Você continua com o Premium e pode reativar quando quiser no seu perfil.</p>
      <div class="actions">
        <a class="btn btn--ghost" href="#/recipes">Continuar recebendo</a>
        <button id="unsubscribe-btn" type="button" class="btn btn--danger">Parar de receber</button>
      </div>
    </div>
  `;

  document.getElementById('unsubscribe-btn').addEventListener('click', async (event) => {
    await withBusy(event.currentTarget, async () => {
      try {
        await api.emailUnsubscribe(token);
        app.innerHTML = `
          <div class="message-card">
            <div class="message-card__icon message-card__icon--success">${icon('check', { size: 32 })}</div>
            <h1>Pronto</h1>
            <p>Você não vai mais receber a receita do dia por e-mail.</p>
            <div class="actions"><a class="btn btn--soft" href="#/profile">Reativar no meu perfil</a></div>
          </div>
        `;
      } catch (error) {
        toast(messageFromError(error), 'error');
      }
    });
  });
}

// ---------- inicialização ----------

document.getElementById('theme-toggle').addEventListener('click', () => {
  applyTheme(currentTheme() === 'dark' ? 'light' : 'dark');
  document.getElementById('theme-toggle').innerHTML = icon(currentTheme() === 'dark' ? 'sun' : 'moon');
});

// Pinta a interface na hora (a lista de receitas é pública) em vez de esperar o perfil:
// numa rede lenta ou com o servidor "frio", antes ficava só a logo no topo até a rede
// responder. Depois busca perfil e plano; se vierem, repinta com o estado logado (o
// controle de navId cancela a pintura pública). Uma falha de rede aqui não desloga.
// Define a profundidade inicial. Se a entrada já tem uma marca (recarregou no meio do app,
// ou abriu via voltar/avançar), retoma ela; senão, é o ponto de partida (0).
if (history.state && typeof history.state.d === 'number') {
  navDepth = history.state.d;
} else {
  history.replaceState({ d: 0 }, '');
  navDepth = 0;
}
const firstRender = router();
const sessionReady = ensureCurrentUser()
  .then(() => fetchPlan())
  .then(async () => {
    if (currentUser) await router();
    else renderChrome();
    refreshTermsStatus();
  })
  .catch(() => {});

// Splash: sai quando a primeira tela está pronta e, com login, também o perfil e o plano
// (assim a página não aparece deslogada e depois troca; e um login vencido não tira a
// splash antes da lista). Teto de tempo para não prender ninguém num servidor lento:
// depois dele, a página segue carregando normalmente.
const SPLASH_MAX_MS = 8000;
function hideSplash() {
  const splash = document.getElementById('splash');
  if (!splash || splash.classList.contains('is-hidden')) return;
  splash.classList.add('is-hidden');
  splash.setAttribute('aria-hidden', 'true');
  setTimeout(() => splash.remove(), 400);
}
Promise.race([
  Promise.all([firstRender.catch(() => {}), isLoggedIn() ? sessionReady : null]),
  new Promise((resolve) => setTimeout(resolve, SPLASH_MAX_MS)),
]).then(hideSplash);
