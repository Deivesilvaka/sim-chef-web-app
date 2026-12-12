import { API_BASE_URL } from './config.js';

const TOKEN_KEY = 'recipes_app_token';
const REFRESH_KEY = 'recipes_app_refresh_token';

// Versões antigas deixavam trocar a URL da API pelo navegador (engrenagem) e guardavam
// a escolha aqui. Isso não existe mais: o endereço vem só do config.js, definido no deploy.
try {
  localStorage.removeItem('recipes_app_base_url');
} catch {
  // sem armazenamento (aba privada): nada para limpar
}

/**
 * Endereço da API, sempre a partir do config.js (veja as regras lá):
 * vazio = localhost:3000 em desenvolvimento local, /api no mesmo endereço nos demais casos.
 */
function resolveBaseUrl() {
  if (API_BASE_URL) {
    return new URL(API_BASE_URL, location.origin).href.replace(/\/+$/, '');
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  return local ? 'http://localhost:3000' : `${location.origin}/api`;
}

const BASE_URL = resolveBaseUrl();

export function getBaseUrl() {
  return BASE_URL;
}

/** Teto para qualquer chamada: sem isto, uma rede travada deixa a requisição pendurada
 * para sempre (o app fica "só com a logo" no carregamento). Ao estourar, vira erro de rede. */
const REQUEST_TIMEOUT_MS = 15000;

function fetchWithTimeout(url, options = {}, timeout = REQUEST_TIMEOUT_MS) {
  return fetch(url, { ...options, signal: AbortSignal.timeout(timeout) });
}

export function getToken() {
  return localStorage.getItem(TOKEN_KEY) || null;
}

/** setToken(null) encerra a sessão local (access e refresh token). */
export function setToken(token) {
  if (token) {
    localStorage.setItem(TOKEN_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(REFRESH_KEY);
  }
}

/** Guarda o par devolvido pelo login ou pela renovação. */
export function setSession({ access_token, refresh_token }) {
  localStorage.setItem(TOKEN_KEY, access_token);
  localStorage.setItem(REFRESH_KEY, refresh_token);
}

let refreshInFlight = null;

/**
 * Renova a sessão com o refresh token (rotação). Uma renovação por vez: várias
 * chamadas que recebem 401 juntas esperam a mesma renovação.
 */
function refreshSession() {
  refreshInFlight ??= doRefresh().finally(() => {
    refreshInFlight = null;
  });
  return refreshInFlight;
}

async function doRefresh() {
  const refreshToken = localStorage.getItem(REFRESH_KEY);
  if (!refreshToken) return false;

  try {
    const response = await fetchWithTimeout(`${getBaseUrl()}/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken }),
    });
    if (response.ok) {
      setSession(await response.json());
      return true;
    }
  } catch {
    return false;
  }

  // Outra aba pode ter renovado antes (o token que usamos já foi trocado):
  // nesse caso o localStorage já tem a sessão nova, e basta usá-la.
  const current = localStorage.getItem(REFRESH_KEY);
  return Boolean(current && current !== refreshToken);
}

export class ApiError extends Error {
  constructor(status, message) {
    super(Array.isArray(message) ? message.join(' | ') : message);
    this.status = status;
  }
}

async function parseErrorMessage(response) {
  try {
    const data = await response.json();
    return data.message || response.statusText;
  } catch {
    return response.statusText;
  }
}

/**
 * @param {string} path
 * @param {{method?: string, body?: any, isForm?: boolean, auth?: boolean}} [options]
 */
async function request(path, options = {}, retried = false) {
  // optionalAuth: manda o token se houver (rota pública que personaliza), sem exigir login.
  const { method = 'GET', body, isForm = false, auth = false, optionalAuth = false } = options;

  const headers = {};
  if (!isForm && body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  if (auth) {
    const token = getToken();
    if (!token) {
      throw new ApiError(401, 'Você precisa estar logado.');
    }
    headers['Authorization'] = `Bearer ${token}`;
  } else if (optionalAuth && getToken()) {
    headers['Authorization'] = `Bearer ${getToken()}`;
  }

  let response;
  try {
    response = await fetchWithTimeout(`${getBaseUrl()}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
    });
  } catch {
    // Nem chegou à API: fora do ar, endereço errado ou origem bloqueada pelo CORS.
    throw new ApiError(
      0,
      'Não foi possível falar com o servidor. Verifique sua conexão e tente de novo.',
    );
  }

  if (!response.ok) {
    // Access token expirado: renova a sessão e repete a chamada uma vez.
    if (response.status === 401 && auth && !retried && (await refreshSession())) {
      return request(path, options, true);
    }

    // Sessão encerrada de vez (expirou, foi revogada ou a senha mudou): volta para o login.
    if (response.status === 401 && auth) {
      setToken(null);
      window.dispatchEvent(new CustomEvent('auth:expired'));
    }
    throw new ApiError(response.status, await parseErrorMessage(response));
  }

  if (response.status === 204) {
    return null;
  }

  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    return response.json();
  }

  return response.blob();
}

export const api = {
  health: () => request('/health'),

  // --- Auth ---
  login: (email, password) =>
    request('/auth/login', { method: 'POST', body: { email, password } }),
  // Revoga a sessão no servidor; falha de rede não impede sair localmente.
  logout: async () => {
    const refreshToken = localStorage.getItem(REFRESH_KEY);
    if (!refreshToken) return;
    try {
      await request('/auth/logout', { method: 'POST', body: { refreshToken } });
    } catch {
      // sem efeito: o token local é apagado de qualquer forma
    }
  },
  // Pública: o que o link de parceiro oferece agora (offer | expired | none).
  getPartnerLink: (code) => request(`/partner-links/${encodeURIComponent(code)}`),
  verifyEmail: (userId, otp) =>
    request(`/auth/verify/${encodeURIComponent(otp)}/userId/${userId}`, {
      method: 'POST',
    }),
  resendVerificationOtp: (userId) =>
    request(`/auth/verification-otp/${userId}`, { method: 'POST' }),
  // E-mail no corpo, não na URL: URLs vão parar em logs de acesso e no histórico.
  requestForgetPassword: (email) =>
    request('/auth/forget-password', { method: 'POST', body: { email } }),
  resetPassword: (token, password, confirmPassword) =>
    request('/auth/reset-password', {
      method: 'POST',
      body: { token, password, confirmPassword },
    }),

  // --- Termos de Uso e Política de Privacidade (públicos) ---
  getLegal: () => request('/legal'),

  // --- Users ---
  createUser: (payload) => request('/user', { method: 'POST', body: payload }),
  updateUser: (payload) =>
    request('/user', { method: 'PATCH', body: payload, auth: true }),
  getProfile: () => request('/user/profile', { auth: true }),
  // Pública (o cadastro usa): se o @ está livre, com sugestões quando não está.
  usernameAvailability: (username) =>
    request(`/user/username-availability?username=${encodeURIComponent(username)}`),
  acceptTerms: (termsVersion) =>
    request('/user/terms', { method: 'POST', body: { termsVersion }, auth: true }),
  updatePassword: (currentPassword, password, confirmPassword) =>
    request('/user/password', {
      method: 'PATCH',
      body: { currentPassword, password, confirmPassword },
      auth: true,
    }),

  // --- Avisos (sininho) ---
  notifications: (page = 1, limit = 20) =>
    request(`/notifications?page=${page}&limit=${limit}`, { auth: true }),
  unreadNotifications: () => request('/notifications/unread-count', { auth: true }),
  markNotificationsRead: (ids) =>
    request('/notifications/read', { method: 'POST', body: ids ? { ids } : {}, auth: true }),

  // --- Parceiros (collab) ---
  collabCandidates: (recipeId, q = '') =>
    request(`/collabs/recipes/${encodeURIComponent(recipeId)}/candidates?q=${encodeURIComponent(q)}`, { auth: true }),
  collaborators: (recipeId) =>
    request(`/collabs/recipes/${encodeURIComponent(recipeId)}/collaborators`, { auth: true }),
  inviteCollaborator: (recipeId, username) =>
    request(`/collabs/recipes/${encodeURIComponent(recipeId)}/invites`, { method: 'POST', body: { username }, auth: true }),
  respondCollabInvite: (recipeId, accept) =>
    request(`/collabs/recipes/${encodeURIComponent(recipeId)}/invite/${accept ? 'accept' : 'decline'}`, { method: 'POST', auth: true }),
  removeCollaborator: (recipeId, userId) =>
    request(`/collabs/recipes/${encodeURIComponent(recipeId)}/collaborators/${encodeURIComponent(userId)}`, { method: 'DELETE', auth: true }),

  // --- Denúncias ---
  reportReasons: () => request('/moderation/reasons'),
  reportRecipe: (recipeId, reason, details) =>
    request(`/moderation/recipes/${encodeURIComponent(recipeId)}/reports`, {
      method: 'POST',
      body: details ? { reason, details } : { reason },
      auth: true,
    }),
  moderationStatus: (recipeId) =>
    request(`/moderation/recipes/${encodeURIComponent(recipeId)}/status`, { auth: true }),

  // --- Recipes ---
  searchRecipes: ({ q, categories, ingredients, diets, seed, personalize, correct, pantry, page, limit } = {}) => {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (categories?.length) params.set('categories', categories.join(','));
    if (ingredients?.length) params.set('ingredients', ingredients.join(','));
    if (diets?.length) params.set('diets', diets.join(','));
    if (seed) params.set('seed', seed);
    if (personalize === false) params.set('personalize', 'false');
    // Buscar exatamente o que foi digitado, sem o corretor de digitação.
    if (correct === false) params.set('correct', 'false');
    // Soma os itens do armazém aos ingredientes (só vale com login).
    if (pantry) params.set('pantry', 'true');
    if (page) params.set('page', String(page));
    if (limit) params.set('limit', String(limit));
    const qs = params.toString();
    // Logado: a API usa favoritas/👍 e (Premium) preferências alimentares. Sem login funciona igual.
    return request(`/recipes${qs ? `?${qs}` : ''}`, { optionalAuth: true });
  },
  // Com login (opcional), o autor ainda vê a receita que foi tirada do ar.
  getRecipe: (id) => request(`/recipes/${id}`, { optionalAuth: true }),
  contestTakedown: (recipeId) =>
    request(`/moderation/recipes/${encodeURIComponent(recipeId)}/contest`, { method: 'POST', auth: true }),
  // Lista fixa de categorias com a contagem de receitas (filtro da home e formulário).
  recipeCategories: () => request('/recipes/categories'),
  upsertRecipe: (payload) =>
    request('/recipes', { method: 'POST', body: payload, auth: true }),
  uploadRecipeImage: (id, file) => {
    const form = new FormData();
    form.append('image', file);
    return request(`/recipes/${id}/image`, {
      method: 'POST',
      body: form,
      isForm: true,
      auth: true,
    });
  },
  recipeImageUrl: (id) => `${getBaseUrl()}/recipes/${id}/image`,
  deleteRecipe: (id) => request(`/recipes/${id}`, { method: 'DELETE', auth: true }),
  // --- Minhas receitas e favoritas (sempre do usuário logado) ---
  listMyRecipes: (page = 1, limit = 12) =>
    request(`/recipes/mine?page=${page}&limit=${limit}`, { auth: true }),
  // --- Pastas de favoritas (todos os planos) ---
  listFolders: () => request('/recipe-folders', { auth: true }),
  createFolder: (name) => request('/recipe-folders', { method: 'POST', body: { name }, auth: true }),
  renameFolder: (id, name) =>
    request(`/recipe-folders/${encodeURIComponent(id)}`, { method: 'PATCH', body: { name }, auth: true }),
  deleteFolder: (id) => request(`/recipe-folders/${encodeURIComponent(id)}`, { method: 'DELETE', auth: true }),
  folderRecipes: (id, page = 1, limit = 12) =>
    request(`/recipe-folders/${encodeURIComponent(id)}/recipes?page=${page}&limit=${limit}`, { auth: true }),
  addToFolder: (id, recipeId) =>
    request(`/recipe-folders/${encodeURIComponent(id)}/recipes/${encodeURIComponent(recipeId)}`, { method: 'PUT', auth: true }),
  removeFromFolder: (id, recipeId) =>
    request(`/recipe-folders/${encodeURIComponent(id)}/recipes/${encodeURIComponent(recipeId)}`, { method: 'DELETE', auth: true }),
  foldersOfRecipe: (recipeId) => request(`/recipe-folders/of-recipe/${encodeURIComponent(recipeId)}`, { auth: true }),

  // --- Lista de compras (Premium) ---
  // Público: top 10 da semana (sem login).
  getWeeklyTop: () => request('/recipes/top-week'),

  getShoppingList: () => request('/shopping-list', { auth: true }),
  // `servings`: porções desejadas (a API recalcula as quantidades). Sem ele, a receita como está.
  addRecipeToShoppingList: (recipeId, skipIngredientIds = [], servings = null) =>
    request(`/shopping-list/recipes/${encodeURIComponent(recipeId)}`, {
      method: 'POST',
      body: servings ? { skipIngredientIds, servings } : { skipIngredientIds },
      auth: true,
    }),
  setShoppingItemChecked: (id, checked) =>
    request(`/shopping-list/items/${encodeURIComponent(id)}`, { method: 'PATCH', body: { checked }, auth: true }),
  removeShoppingItem: (id) => request(`/shopping-list/items/${encodeURIComponent(id)}`, { method: 'DELETE', auth: true }),
  clearShoppingList: () => request('/shopping-list', { method: 'DELETE', auth: true }),
  // Listas feitas à mão (seções sem receita) e edição do texto dos itens.
  /** "Minha lista": a lista padrão, de todos os planos. */
  addShoppingDefaultItems: (items) =>
    request('/shopping-list/default/items', { method: 'POST', body: { items }, auth: true }),
  addShoppingSectionItems: (name, items) =>
    request('/shopping-list/sections/items', { method: 'POST', body: { name, items }, auth: true }),
  renameShoppingSection: (name, newName) =>
    request('/shopping-list/sections', { method: 'PATCH', body: { name, newName }, auth: true }),
  deleteShoppingSection: (name) =>
    request('/shopping-list/sections/delete', { method: 'POST', body: { name }, auth: true }),
  updateShoppingItemText: (id, description) =>
    request(`/shopping-list/items/${encodeURIComponent(id)}`, { method: 'PATCH', body: { description }, auth: true }),

  // --- Lista compartilhada ---
  // O token do convite vai sempre no corpo (nunca na URL da API, para não parar em log).
  getShoppingSharing: () => request('/shopping-list/sharing', { auth: true }),
  createShoppingInvite: () => request('/shopping-list/invites', { method: 'POST', auth: true }),
  revokeShoppingInvites: () => request('/shopping-list/invites', { method: 'DELETE', auth: true }),
  previewShoppingInvite: (token) =>
    request('/shopping-list/invites/preview', { method: 'POST', body: { token }, auth: true }),
  acceptShoppingInvite: (token) =>
    request('/shopping-list/invites/accept', { method: 'POST', body: { token }, auth: true }),
  removeShoppingMember: (userId) =>
    request(`/shopping-list/members/${encodeURIComponent(userId)}`, { method: 'DELETE', auth: true }),
  leaveShoppingList: () => request('/shopping-list/leave', { method: 'POST', auth: true }),

  listFavorites: (page = 1, limit = 12) =>
    request(`/recipes/favorites?page=${page}&limit=${limit}`, { auth: true }),
  checkFavorites: (ids) =>
    request('/recipes/favorites/check', { method: 'POST', body: { ids }, auth: true }),
  addFavorite: (id) =>
    request(`/recipes/${encodeURIComponent(id)}/favorite`, { method: 'PUT', auth: true }),
  removeFavorite: (id) =>
    request(`/recipes/${encodeURIComponent(id)}/favorite`, { method: 'DELETE', auth: true }),

  // Só para decidir quais botões mostrar; o servidor confere o dono em cada escrita.
  recipeOwnership: (ids) =>
    request('/recipes/ownership', { method: 'POST', body: { ids }, auth: true }),
  deleteRecipes: (ids) =>
    request('/recipes', { method: 'DELETE', body: { ids }, auth: true }),

  // --- Análises de eletrodomésticos e utensílios ---
  productCategories: () => request('/product-reviews/categories'),
  searchProducts: ({ q, category, sort, correct = true, page = 1, limit = 12 } = {}) => {
    const params = new URLSearchParams({ page: String(page), limit: String(limit) });
    if (q) params.set('q', q);
    // false: "Buscar exatamente", sem o corretor de digitação.
    if (q && correct === false) params.set('correct', 'false');
    if (category) params.set('category', category);
    if (sort) params.set('sort', sort);
    return request(`/product-reviews?${params}`, { optionalAuth: true });
  },
  myProducts: (page = 1, limit = 12, q = '') => {
    const params = new URLSearchParams({ page, limit });
    if (q) params.set('q', q);
    return request(`/product-reviews/mine?${params}`, { auth: true });
  },
  favoriteProducts: (page = 1, limit = 12) =>
    request(`/product-reviews/favorites?page=${page}&limit=${limit}`, { auth: true }),
  checkFavoriteProducts: (ids) =>
    request('/product-reviews/favorites/check', { method: 'POST', body: { ids }, auth: true }),
  getProduct: (id) => request(`/product-reviews/${encodeURIComponent(id)}`, { optionalAuth: true }),
  createProduct: (payload) => request('/product-reviews', { method: 'POST', body: payload, auth: true }),
  updateProduct: (id, payload) =>
    request(`/product-reviews/${encodeURIComponent(id)}`, { method: 'PUT', body: payload, auth: true }),
  deleteProduct: (id) => request(`/product-reviews/${encodeURIComponent(id)}`, { method: 'DELETE', auth: true }),
  uploadProductImage: (id, file) => {
    const form = new FormData();
    form.append('image', file);
    return request(`/product-reviews/${encodeURIComponent(id)}/image`, {
      method: 'POST',
      body: form,
      isForm: true,
      auth: true,
    });
  },
  removeProductImage: (id) =>
    request(`/product-reviews/${encodeURIComponent(id)}/image`, { method: 'DELETE', auth: true }),
  productVotes: (id) => request(`/product-reviews/${encodeURIComponent(id)}/votes`, { optionalAuth: true }),
  voteProduct: (id, value) =>
    request(`/product-reviews/${encodeURIComponent(id)}/vote`, { method: 'PUT', body: { value }, auth: true }),
  unvoteProduct: (id) =>
    request(`/product-reviews/${encodeURIComponent(id)}/vote`, { method: 'DELETE', auth: true }),
  favoriteProduct: (id) =>
    request(`/product-reviews/${encodeURIComponent(id)}/favorite`, { method: 'PUT', auth: true }),
  unfavoriteProduct: (id) =>
    request(`/product-reviews/${encodeURIComponent(id)}/favorite`, { method: 'DELETE', auth: true }),
  productAuthor: (id) => request(`/social/products/${encodeURIComponent(id)}/author`, { auth: true }),
  productReportReasons: () => request('/moderation/products/reasons'),
  reportProduct: (id, reason, details) =>
    request(`/moderation/products/${encodeURIComponent(id)}/reports`, {
      method: 'POST',
      body: details ? { reason, details } : { reason },
      auth: true,
    }),
  contestProductTakedown: (id) =>
    request(`/moderation/products/${encodeURIComponent(id)}/contest`, { method: 'POST', auth: true }),
  addProductToShoppingList: (id) =>
    request(`/shopping-list/products/${encodeURIComponent(id)}`, { method: 'POST', auth: true }),

  // --- Plano / Premium ---
  getPlan: () => request('/plan', { auth: true }),

  // --- Receita diária (Premium) ---
  getDailyRecipePreferences: () =>
    request('/daily-recipe/preferences', { auth: true }),
  updateDailyRecipePreferences: (enabled) =>
    request('/daily-recipe/preferences', {
      method: 'PUT',
      body: { enabled },
      auth: true,
    }),
  getDailyRecipeInsights: () => request('/daily-recipe/insights', { auth: true }),
  listRecipeFeedback: () => request('/daily-recipe/feedback', { auth: true }),
  // Assinatura do Premium (Mercado Pago) e teste grátis.
  getSubscription: () => request('/subscription', { auth: true }),
  startTrial: () => request('/subscription/trial', { method: 'POST', auth: true }),
  startCheckout: () => request('/subscription/checkout', { method: 'POST', auth: true }),
  syncSubscription: () => request('/subscription/sync', { method: 'POST', auth: true }),
  cancelSubscription: () => request('/subscription/cancel', { method: 'POST', auth: true }),
  // Contagem pública de 👍/👎; logado, traz também o próprio voto ("mine") e "own".
  getRecipeVotes: (recipeId) => request(`/recipes/${recipeId}/votes`, { optionalAuth: true }),
  setRecipeFeedback: (recipeId, value) =>
    request(`/daily-recipe/feedback/${recipeId}`, {
      method: 'PUT',
      body: { value },
      auth: true,
    }),
  removeRecipeFeedback: (recipeId) =>
    request(`/daily-recipe/feedback/${recipeId}`, { method: 'DELETE', auth: true }),

  // --- Social (sempre do usuário logado; perfis mostram só nome e contadores) ---
  socialFeed: (page = 1, limit = 12) => request(`/social/feed?page=${page}&limit=${limit}`, { auth: true }),
  socialSuggestions: () => request('/social/suggestions', { auth: true }),
  searchPeople: (q, page = 1) =>
    request(`/social/users?q=${encodeURIComponent(q)}&page=${page}&limit=20`, { auth: true }),
  socialMe: () => request('/social/me', { auth: true }),
  updateSocialSettings: (profilePublic) =>
    request('/social/me', { method: 'PATCH', body: { profilePublic }, auth: true }),
  socialConnections: (kind, page = 1) =>
    request(`/social/me/${kind === 'followers' ? 'followers' : 'following'}?page=${page}&limit=20`, { auth: true }),
  removeFollower: (id) =>
    request(`/social/me/followers/${encodeURIComponent(id)}`, { method: 'DELETE', auth: true }),
  socialProfile: (id) => request(`/social/users/${encodeURIComponent(id)}`, { auth: true }),
  socialUserRecipes: (id, page = 1) =>
    request(`/social/users/${encodeURIComponent(id)}/recipes?page=${page}&limit=12`, { auth: true }),
  socialUserProducts: (id, page = 1, limit = 12) =>
    request(`/social/users/${encodeURIComponent(id)}/products?page=${page}&limit=${limit}`, { auth: true }),
  follow: (id) => request(`/social/users/${encodeURIComponent(id)}/follow`, { method: 'PUT', auth: true }),
  unfollow: (id) => request(`/social/users/${encodeURIComponent(id)}/follow`, { method: 'DELETE', auth: true }),
  recipeAuthor: (id) => request(`/social/recipes/${encodeURIComponent(id)}/author`, { auth: true }),

  // --- Preferências alimentares (Premium) ---
  getFoodPreferences: () => request('/food-preferences', { auth: true }),
  updateFoodPreferences: (diets) =>
    request('/food-preferences', { method: 'PUT', body: { diets }, auth: true }),

  // --- Armazém (gratuito): o que a pessoa tem em casa ---
  getPantry: () => request('/pantry', { auth: true }),
  addPantryItems: (names) => request('/pantry', { method: 'POST', auth: true, body: { names } }),
  removePantryItem: (id) => request(`/pantry/${encodeURIComponent(id)}`, { method: 'DELETE', auth: true }),
  clearPantry: () => request('/pantry', { method: 'DELETE', auth: true }),

  // --- Marmitas da semana (Premium) ---
  getHousehold: () => request('/meal-prep/household', { auth: true }),
  updateHousehold: (payload) =>
    request('/meal-prep/household', { method: 'PUT', body: payload, auth: true }),
  getMealPrepPlan: () => request('/meal-prep/plan', { auth: true }),
  // PDF do plano (Blob): a resposta não é JSON, então request() devolve o arquivo.
  getMealPrepPdf: () => request('/meal-prep/plan/pdf', { auth: true }),
  updateNutritionGoals: (payload) =>
    request('/meal-prep/nutrition-goals', { method: 'PUT', body: payload, auth: true }),
  generateMealPrepPlan: () =>
    request('/meal-prep/plan', { method: 'POST', auth: true }),
  /** `target`: { day, meal } (uma marmita) ou { recipeId, pool } (todas de uma receita). */
  getMealPrepAlternatives: (target, q = '') => {
    const params = new URLSearchParams(
      target.recipeId ? { recipeId: target.recipeId, pool: target.pool } : { day: String(target.day), meal: target.meal },
    );
    if (q) params.set('q', q);
    return request(`/meal-prep/plan/alternatives?${params}`, { auth: true });
  },
  replaceMealPrepMeal: (payload) =>
    request('/meal-prep/plan/replace', { method: 'POST', body: payload, auth: true }),
  moveMealPrepMeal: (payload) =>
    request('/meal-prep/plan/move', { method: 'POST', body: payload, auth: true }),
  // Lembretes (.ics, Blob), como o PDF.
  getMealPrepCalendar: ({ week, thawTime, timeZone }) => {
    const params = new URLSearchParams({ week, thawTime });
    if (timeZone) params.set('timeZone', timeZone);
    return request(`/meal-prep/plan/calendar?${params}`, { auth: true });
  },

  // Links do e-mail: o token assinado substitui o login.
  emailFeedback: (token, value) =>
    request('/daily-recipe/email-feedback', {
      method: 'POST',
      body: { token, value },
    }),
  emailUnsubscribe: (token) =>
    request('/daily-recipe/unsubscribe', { method: 'POST', body: { token } }),
};
