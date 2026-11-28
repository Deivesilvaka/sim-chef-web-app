/**
 * Configuração do site, definida no deploy. Quem usa o site não consegue alterá-la.
 *
 * API_BASE_URL — endereço da API.
 * - Vazio (padrão): automático. Aberto em localhost, usa http://localhost:3000;
 *   aberto por qualquer outro endereço, usa /api no mesmo endereço do site (o recomendado
 *   em produção: um proxy reverso servindo o site e a API sob o mesmo domínio).
 * - Caminho relativo (ex.: "/api"): API no mesmo domínio do site, nesse caminho.
 * - Endereço completo (ex.: "https://api.seudominio.com.br"): API em outro domínio. Nesse
 *   caso, inclua o mesmo endereço em connect-src e img-src da CSP do index.html, e a
 *   origem do site em CORS_ORIGINS da API.
 *
 * O `npm run share` entrega a sua própria versão deste arquivo (API_BASE_URL = "/api").
 */
export const API_BASE_URL = 'https://recipies-app-git-620579689413.us-east4.run.app/';
