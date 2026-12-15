// Roda antes da primeira pintura (script clássico e síncrono no <head>):
// - aplica o tema salvo, para a splash e a página não piscarem no tema errado;
// - sorteia a animação da splash e uma das três dicas daquela cena (o texto
//   está no index.html; o CSS mostra só a cena e a dica sorteadas).
// O resto do tema fica em ui.js; a splash sai pelo app.js.
try {
  var savedTheme = localStorage.getItem('recipes_app_theme');
  if (savedTheme === 'light' || savedTheme === 'dark') {
    document.documentElement.dataset.theme = savedTheme;
  }
} catch (error) {
  // Sem armazenamento (aba privada antiga): fica o tema do sistema.
}
(function () {
  var scenes = ['chef', 'pan', 'cake', 'hands', 'knife', 'flame'];
  var root = document.documentElement;
  root.dataset.splash = scenes[Math.floor(Math.random() * scenes.length)];
  root.dataset.splashTip = String(Math.floor(Math.random() * 3));
})();
