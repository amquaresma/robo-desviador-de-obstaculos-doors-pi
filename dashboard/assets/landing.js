// Página inicial: simulação na abertura e vídeo do pitch.
(function () {
  const cfg = window.DOORS_CONFIG || {};
  const $ = (id) => document.getElementById(id);

  // ---------------------------------------------------------------------------
  // Links vindos da configuração
  // ---------------------------------------------------------------------------
  const videoId = cfg.VIDEO_ID || "mg1YTCoxSbE";
  if (cfg.CADERNO_URL) document.querySelectorAll("#caderno-link, .link-caderno").forEach((a) => { a.href = cfg.CADERNO_URL; });
  if (cfg.REPO_URL) document.querySelectorAll("#repo-link, .link-repo").forEach((a) => { a.href = cfg.REPO_URL; });
  document.querySelectorAll(".link-video").forEach((a) => { a.href = `https://www.youtube.com/watch?v=${videoId}`; });
  $("video-link").href = `https://www.youtube.com/watch?v=${videoId}`;
  $("video-miniatura").src = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

  // O player só carrega quando a pessoa clica (página abre mais rápido)
  $("video-capa").addEventListener("click", () => {
    const iframe = document.createElement("iframe");
    iframe.src = `https://www.youtube-nocookie.com/embed/${videoId}?autoplay=1&rel=0`;
    iframe.title = "Pitch do projeto DOORS";
    iframe.allow = "accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture";
    iframe.allowFullscreen = true;
    $("video").replaceChildren(iframe);
  });

  // ---------------------------------------------------------------------------
  // Simulação
  // ---------------------------------------------------------------------------
  const Sim = window.DoorsSim;
  const canvas = $("sim");
  const NOMES = {
    INICIANDO: "Iniciando", RETO: "Reta livre", CORREDOR: "Vão estreito",
    CURVA_ESQ: "Desvia à esquerda", CURVA_DIR: "Desvia à direita",
    PROCURA_ESQ: "Gira à esquerda", PROCURA_DIR: "Gira à direita",
    RE_FRENTE: "Ré: obstáculo à frente", RE_BUSCA: "Ré: sem saída",
    DESTRAVA_RE: "Ré: destravando", ESCAPE_RE: "Ré: escape",
  };
  const reduzir = matchMedia("(prefers-reduced-motion: reduce)").matches;

  let sim, relogio, ultimoReal, rastro, cores, pausado = reduzir, visivel = true;

  function iniciar() {
    sim = Sim.criarSimulacao();
    relogio = 0;
    ultimoReal = performance.now();
    rastro = [];
    sim.simularAte(800);
  }

  function atualizarLeitura(a) {
    const fmt = (v) => (v >= 120 ? "livre" : `${Math.round(v)} cm`);
    $("sim-e").textContent = fmt(a.sensor_left);
    $("sim-c").textContent = fmt(a.sensor_center);
    $("sim-d").textContent = fmt(a.sensor_right);
    $("sim-estado").textContent = NOMES[a.robot_state] || a.robot_state;
  }

  function quadro(agora) {
    if (!pausado && visivel) {
      // Limita o passo para a simulação não "pular" quando a aba volta
      relogio += Math.min(agora - ultimoReal, 100);
    }
    ultimoReal = agora;

    sim.simularAte(relogio + 700);
    const q = sim.quadroEm(relogio);
    if (q) {
      const ult = rastro[rastro.length - 1];
      if (!ult || Math.hypot(ult.x - q.x, ult.y - q.y) > 2) rastro.push({ x: q.x, y: q.y });
      if (rastro.length > 160) rastro.shift();
    }
    const novas = sim.amostrasAte(relogio);
    if (novas.length) atualizarLeitura(novas[novas.length - 1]);

    Sim.ajustarCanvas(canvas, 2.15);
    Sim.desenhar(canvas, sim, q, rastro, cores);
    requestAnimationFrame(quadro);
  }

  cores = Sim.coresDoTema();
  document.addEventListener("doors-tema", () => { cores = Sim.coresDoTema(); });
  iniciar();
  requestAnimationFrame(quadro);

  // Só roda quando está na tela
  new IntersectionObserver((itens) => { visivel = itens[0].isIntersecting; }).observe(canvas);

  const botaoPausa = $("sim-pausa");
  function marcarPausa() {
    botaoPausa.textContent = pausado ? "Continuar" : "Pausar";
    botaoPausa.setAttribute("aria-pressed", String(pausado));
  }
  marcarPausa();
  botaoPausa.addEventListener("click", () => { pausado = !pausado; marcarPausa(); });
  $("sim-reiniciar").addEventListener("click", () => { iniciar(); });

  // Clique na pista: põe um obstáculo ou tira o que estiver ali
  canvas.addEventListener("click", (ev) => {
    const p = Sim.telaParaPista(canvas, sim.pista, ev);
    const postes = sim.pista.postes;
    const i = postes.findIndex((o) => Math.hypot(o.x - p.x, o.y - p.y) < o.r + 5);
    if (i >= 0) { postes.splice(i, 1); return; }
    const robo = sim.quadroEm(relogio);
    if (robo && Math.hypot(robo.x - p.x, robo.y - p.y) < 30) return;
    if (!sim.pista.livre(p.x, p.y) || postes.length >= 10) return;
    postes.push({ x: p.x, y: p.y, r: 7 });
  });
})();
