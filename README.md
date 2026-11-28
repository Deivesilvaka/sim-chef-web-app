# Sim, Chef! — site

Site do app Sim, Chef!, em HTML/CSS/JS puro: sem build, sem framework, sem dependências. A API fica no repositório `recipies-app`.

## Rodar

Clone este repositório **ao lado** da API (`../recipies-app` e `../sim-chef-web-app`) e sirva a pasta com qualquer servidor estático (ES modules não funcionam em `file://`):

```bash
npx serve .
# ou
python3 -m http.server 8080
```

Com a API rodando em `http://localhost:3000`, abra `http://localhost:8080`.

Para testar no celular ou com outras pessoas, use `npm run share` no repositório da API: ele serve este site e a API num endereço só. Se este repositório não estiver ao lado da API, rode `WEB_APP_DIR=/caminho/deste/repo npm run share`.

## Endereço da API

Fica em `js/config.js`, definido no deploy. Com `API_BASE_URL` vazio:

- aberto em `localhost`: usa `http://localhost:3000`;
- aberto por outro endereço: usa `/api` no mesmo domínio (proxy reverso).

Se a API ficar em outro domínio, preencha `API_BASE_URL` e inclua o mesmo endereço em `connect-src` e `img-src` da CSP do `index.html`.

## Telas

- `js/app.js`: casca, rotas, receitas, perfil e lista de compras.
- `js/community.js`: vídeo do YouTube, @username, parcerias, denúncias e avisos.
- `js/products.js`: análises de eletrodomésticos e utensílios (`#/produtos`): lista, página e formulário.

## Código compartilhado com a API

`js/ingredient-scale.js` tem uma cópia na API (`src/recipes/helpers/ingredient-scale.ts`). O teste `test/recipes/ingredient-scale.unit.spec.ts` da API compara as duas: mudou uma, mude a outra.
