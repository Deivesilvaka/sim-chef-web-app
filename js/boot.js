// Roda antes da primeira pintura (script clássico e síncrono no <head>):
// - aplica o tema salvo, para a splash e a página não piscarem no tema errado;
// - sorteia a animação da splash (chapéu, frigideira ou bolo).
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
  var scenes = ['chef', 'pan', 'cake'];
  document.documentElement.dataset.splash = scenes[Math.floor(Math.random() * scenes.length)];
})();
