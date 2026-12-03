// Tema claro/escuro: aplica antes de desenhar a página para não piscar.
// Guarda a escolha no navegador; sem escolha, segue o sistema.
(function () {
  const raiz = document.documentElement;
  let salvo = null;
  try { salvo = localStorage.getItem("doors-tema"); } catch (e) { /* sem armazenamento */ }
  const sistemaEscuro = window.matchMedia && matchMedia("(prefers-color-scheme: dark)").matches;
  raiz.dataset.tema = salvo || (sistemaEscuro ? "escuro" : "claro");

  window.DoorsTema = {
    atual: () => raiz.dataset.tema,
    alternar() {
      const novo = raiz.dataset.tema === "escuro" ? "claro" : "escuro";
      raiz.dataset.tema = novo;
      try { localStorage.setItem("doors-tema", novo); } catch (e) { /* ignora */ }
      document.dispatchEvent(new CustomEvent("doors-tema", { detail: novo }));
      return novo;
    },
  };

  document.addEventListener("DOMContentLoaded", () => {
    document.querySelectorAll("[data-alternar-tema]").forEach((b) => {
      const rotular = () => b.setAttribute("aria-label",
        raiz.dataset.tema === "escuro" ? "Usar tema claro" : "Usar tema escuro");
      rotular();
      b.addEventListener("click", () => { window.DoorsTema.alternar(); rotular(); });
    });
  });
})();

// Lê uma cor do tema atual (para desenhar nos canvas)
window.corTema = (nome) => getComputedStyle(document.documentElement).getPropertyValue(nome).trim();
