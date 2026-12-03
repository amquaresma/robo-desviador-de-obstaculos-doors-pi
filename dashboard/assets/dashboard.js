// Painel do robô DOORS.
//
// Três fontes de dados alimentam os mesmos cartões:
//   Ao vivo        consulta a API a cada segundo e pega todas as leituras novas
//   Demonstração   roda o simulador (sim.js) com a lógica do firmware, sem robô
//   Reprodução     baixa uma sessão gravada e toca de novo, com controle de tempo
(function () {
  "use strict";

  const CFG = window.DOORS_CONFIG || {};
  const Sim = window.DoorsSim;
  const $ = (id) => document.getElementById(id);
  const corTema = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

  // ---------------------------------------------------------------------------
  // Conexão: config.js, sobrescrita por ?api= / ?robo= ou pelo diálogo
  // ---------------------------------------------------------------------------
  const params = new URLSearchParams(location.search);
  function lerSalvo(chave) { try { return localStorage.getItem(chave); } catch (e) { return null; } }
  function salvar(chave, valor) { try { valor ? localStorage.setItem(chave, valor) : localStorage.removeItem(chave); } catch (e) { /* ignora */ } }
  const limparUrl = (u) => (u || "").trim().replace(/\/+$/, "");

  if (params.get("api")) salvar("doors-api", limparUrl(params.get("api")));
  if (params.get("robo")) salvar("doors-robo", params.get("robo").trim());

  const conexao = {
    api: limparUrl(lerSalvo("doors-api") || CFG.API_URL || "http://localhost:8000"),
    robo: lerSalvo("doors-robo") || CFG.ROBOT_ID || "ROBO-01",
  };
  const LIMITE_ONLINE_S = CFG.LIMITE_ONLINE_S || 3;
  const JANELA_MS = 60000;

  // ---------------------------------------------------------------------------
  // Estados do firmware
  // ---------------------------------------------------------------------------
  const ESTADOS = {
    INICIANDO: ["Iniciando", "outro", "O robô acabou de ligar e ainda não decidiu nada."],
    RETO: ["Reta livre", "reta", "Frente livre e paredes longe: anda reto e se centraliza."],
    CORREDOR: ["Vão estreito", "reta", "Obstáculo de um lado e parede do outro: segue pelo meio do vão."],
    CURVA_ESQ: ["Desvia à esquerda", "curva", "Obstáculo à frente: roda direita mais rápida que a esquerda."],
    CURVA_DIR: ["Desvia à direita", "curva", "Obstáculo à frente: roda esquerda mais rápida que a direita."],
    PROCURA_ESQ: ["Gira à esquerda", "giro", "Obstáculo perto: gira no lugar até a frente abrir."],
    PROCURA_DIR: ["Gira à direita", "giro", "Obstáculo perto: gira no lugar até a frente abrir."],
    RE_FRENTE: ["Ré: frente colada", "re", "Algo a menos de 18 cm na frente: recua e procura saída."],
    RE_BUSCA: ["Ré: sem saída", "re", "Girou o máximo para os dois lados sem achar saída: recua."],
    DESTRAVA_RE: ["Ré: destravando", "re", "Motores ligados e leituras paradas: estava preso, recua."],
    ESCAPE_RE: ["Ré: escape", "re", "Muito tempo sem avançar: ré longa e volta para a pista."],
    TESTE_GIRO: ["Teste de giro", "outro", "Modo de calibração do giro."],
  };
  const nomeEstado = (s) => (ESTADOS[s] ? ESTADOS[s][0] : s || "—");
  const grupoEstado = (s) => (ESTADOS[s] ? ESTADOS[s][1] : "outro");
  const NOME_GRUPO = { reta: "Reta ou vão", curva: "Curva", giro: "Giro no lugar", re: "Ré", outro: "Outros" };
  const corGrupo = (g) => corTema("--e-" + g);

  const TIPOS = { reta: "Reta", obstaculo: "Obstáculo", curvas: "Curvas", pista_completa: "Pista completa", livre: "Simulação" };

  // ---------------------------------------------------------------------------
  // Estado do painel
  // ---------------------------------------------------------------------------
  const painel = {
    fonte: "vivo",
    amostras: [],        // {t, e, c, d, pe, pd, s}
    ultimoId: 0,
    rotaRecente: true,   // a API tem /robots/{id}/telemetry? (versões antigas não)
    apiOk: null,
    latencia: null,
    idadeServidor: null, // idade da última leitura segundo a API
    recebidoEm: 0,
    sessoes: [],
    // reprodução
    replay: null,        // {id, inicio, fim, cursor, tocando, vel, titulo}
    // demonstração
    demo: null,          // {sim, relogio, base, rastro}
  };

  function normalizar(row) {
    return {
      t: Date.parse(row.ts), id: row.id, sessao: row.session_id,
      e: num(row.sensor_left), c: num(row.sensor_center), d: num(row.sensor_right),
      pe: num(row.motor_left_pwm), pd: num(row.motor_right_pwm),
      s: row.robot_state || "INICIANDO",
    };
  }
  const num = (v) => (v === null || v === undefined ? null : Number(v));

  // Fim da janela de 60 s de cada fonte
  function agoraDaFonte() {
    if (painel.fonte === "replay" && painel.replay) return painel.replay.cursor;
    if (painel.fonte === "demo" && painel.demo) return painel.demo.base + painel.demo.relogio;
    const ult = painel.amostras[painel.amostras.length - 1];
    if (!ult) return Date.now();
    // ao vivo: avança com o relógio enquanto chegam dados; parado, congela na última
    const desde = (performance.now() - painel.recebidoEm) / 1000;
    const idade = (painel.idadeServidor ?? 0) + desde;
    return idade < LIMITE_ONLINE_S ? ult.t + Math.max(0, idade * 1000) : ult.t;
  }

  // Amostras dentro de [inicio, fim] (busca binária pelo início)
  function fatia(inicio, fim) {
    const a = painel.amostras;
    let lo = 0, hi = a.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (a[m].t < inicio) lo = m + 1; else hi = m; }
    const out = [];
    for (let i = Math.max(0, lo - 1); i < a.length && a[i].t <= fim; i++) out.push(a[i]);
    return out;
  }

  function atualAte(fim) {
    const a = painel.amostras;
    for (let i = a.length - 1; i >= 0; i--) if (a[i].t <= fim) return a[i];
    return null;
  }

  function adicionar(lista) {
    if (!lista.length) return;
    painel.amostras.push(...lista);
    const corte = painel.amostras[painel.amostras.length - 1].t - 30 * 60000;
    if (painel.amostras[0].t < corte) {
      const i = painel.amostras.findIndex((a) => a.t >= corte);
      painel.amostras.splice(0, i);
    }
  }

  // ---------------------------------------------------------------------------
  // API
  // ---------------------------------------------------------------------------
  async function api(caminho, opcoes = {}) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opcoes.timeout || 6000);
    try {
      const r = await fetch(conexao.api + caminho, { signal: ctrl.signal, cache: "no-store" });
      return r;
    } finally {
      clearTimeout(timer);
    }
  }

  let consultando = false;
  async function consultarAoVivo() {
    if (painel.fonte !== "vivo" || consultando || document.hidden) return;
    consultando = true;
    const t0 = performance.now();
    try {
      let linhas = [];
      if (painel.rotaRecente) {
        const r = await api(`/robots/${encodeURIComponent(conexao.robo)}/telemetry?after_id=${painel.ultimoId}&limit=${painel.ultimoId ? 300 : 250}`);
        if (r.status === 404 || r.status === 405) { painel.rotaRecente = false; }
        else if (!r.ok) throw new Error("HTTP " + r.status);
        else linhas = await r.json();
      }
      if (!painel.rotaRecente) {
        const r = await api(`/robots/${encodeURIComponent(conexao.robo)}/latest`);
        if (r.ok) {
          const l = await r.json();
          if (l.id !== painel.ultimoId) linhas = [l];
          else { painel.idadeServidor = l.age_s; painel.recebidoEm = performance.now(); }
        } else if (r.status !== 404) throw new Error("HTTP " + r.status);
      }
      painel.latencia = performance.now() - t0;
      marcarApi(true);
      if (painel.fonte !== "vivo") return;
      if (linhas.length) {
        const ult = linhas[linhas.length - 1];
        painel.ultimoId = ult.id;
        painel.idadeServidor = ult.age_s ?? 0;
        painel.recebidoEm = performance.now();
        adicionar(linhas.map(normalizar));
      }
    } catch (e) {
      marcarApi(false);
    } finally {
      consultando = false;
      atualizarStatus();
    }
  }

  async function carregarSessoes() {
    try {
      const r = await api(`/sessions?robot_id=${encodeURIComponent(conexao.robo)}&limit=20`);
      if (!r.ok) throw new Error("HTTP " + r.status);
      painel.sessoes = await r.json();
      marcarApi(true);
    } catch (e) {
      if (painel.fonte === "vivo") marcarApi(false);
    }
    desenharSessoes();
  }

  function marcarApi(ok) { painel.apiOk = ok; }

  // ---------------------------------------------------------------------------
  // Status, avisos e fonte de dados
  // ---------------------------------------------------------------------------
  function chip(el, classe, texto) {
    el.className = "chip " + (classe || "");
    el.querySelector("span").textContent = texto;
  }

  function idadeAoVivo() {
    if (painel.idadeServidor === null) return null;
    return painel.idadeServidor + (performance.now() - painel.recebidoEm) / 1000;
  }

  function atualizarStatus() {
    const cApi = $("chip-api"), cRobo = $("chip-robo");
    if (painel.fonte === "demo") {
      chip(cApi, "", "API não usada");
      chip(cRobo, "ok", "Robô simulado");
      esconderAviso();
      return;
    }
    if (painel.fonte === "replay") {
      chip(cApi, painel.apiOk ? "ok" : "", painel.apiOk ? "API conectada" : "API");
      chip(cRobo, "", "Corrida gravada");
      return;
    }
    if (painel.apiOk === null) { chip(cApi, "", "Conectando…"); chip(cRobo, "", "Robô"); return; }
    if (!painel.apiOk) {
      chip(cApi, "erro", "API fora do ar");
      chip(cRobo, "", "Robô sem dados");
      mostrarAviso(`Não foi possível falar com a API em ${conexao.api}. Confira se o Codespace está ligado, se o uvicorn está rodando e se a porta 8000 está pública.`,
        [["Ver demonstração", () => trocarFonte("demo")], ["Mudar endereço", abrirConexao]]);
      return;
    }
    chip(cApi, "ok", `API conectada${painel.latencia ? ` · ${Math.round(painel.latencia)} ms` : ""}`);
    const idade = idadeAoVivo();
    if (idade === null) {
      chip(cRobo, "", "Robô sem leituras");
      mostrarAviso(`A API está no ar, mas ainda não chegou nenhuma leitura do ${conexao.robo}. Ligue o robô com o Wi-Fi configurado ou veja o modo demonstração.`,
        [["Ver demonstração", () => trocarFonte("demo")]], "info");
    } else if (idade < LIMITE_ONLINE_S) {
      chip(cRobo, "ok", "Robô online");
      esconderAviso();
    } else {
      chip(cRobo, "erro", `Robô offline há ${formatarDuracao(idade * 1000)}`);
      mostrarAviso(`O robô parou de enviar leituras há ${formatarDuracao(idade * 1000)}. Os cartões mostram o último minuto antes de ele parar.`,
        [["Ver demonstração", () => trocarFonte("demo")]], "info");
    }
  }

  let avisoAtual = "";
  function mostrarAviso(texto, acoes = [], tipo = "") {
    const chave = texto + tipo;
    const el = $("aviso");
    el.hidden = false;
    el.className = "aviso " + tipo;
    if (chave === avisoAtual) return;
    avisoAtual = chave;
    $("aviso-texto").textContent = texto;
    const caixa = $("aviso-acoes");
    caixa.replaceChildren(...acoes.map(([rotulo, fn]) => {
      const b = document.createElement("button");
      b.type = "button"; b.className = "botao vazado pequeno"; b.textContent = rotulo;
      b.addEventListener("click", fn);
      return b;
    }));
  }
  function esconderAviso() { $("aviso").hidden = true; avisoAtual = ""; }

  function trocarFonte(fonte) {
    if (fonte === painel.fonte) return;
    painel.fonte = fonte;
    document.body.dataset.fonte = fonte;
    document.querySelectorAll(".fontes button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.fonte === fonte)));
    painel.amostras = [];
    painel.ultimoId = 0;
    painel.idadeServidor = null;
    $("barra-replay").hidden = fonte !== "replay";
    if (fonte !== "demo") painel.demo = null;
    if (fonte !== "replay") { painel.replay = null; $("rp-tocar").textContent = "Pausar"; }
    if (fonte === "demo") iniciarDemo();
    if (fonte === "vivo") { consultarAoVivo(); carregarSessoes(); }
    const desc = { vivo: "API ao vivo", demo: "Simulador no navegador", replay: "Sessão gravada" };
    $("fonte-desc").textContent = desc[fonte];
    const replayBtn = document.querySelector('.fontes [data-fonte="replay"]');
    replayBtn.disabled = fonte !== "replay";
    desenharSessoes();
    atualizarStatus();
    desenharTudo(true);
    const url = new URL(location.href);
    if (fonte === "demo") url.searchParams.set("demo", "1"); else url.searchParams.delete("demo");
    history.replaceState(null, "", url);
  }

  // ---------------------------------------------------------------------------
  // Demonstração
  // ---------------------------------------------------------------------------
  function iniciarDemo() {
    const base = Date.now();
    painel.demo = { base, relogio: 0, rastro: [], ultimoReal: performance.now() };
    painel.demo.sim = Sim.criarSimulacao();
    painel.demo.sim.simularAte(800);
  }

  function avancarDemo(agoraReal) {
    const d = painel.demo;
    d.relogio += Math.min(agoraReal - d.ultimoReal, 100);
    d.ultimoReal = agoraReal;
    d.sim.simularAte(d.relogio + 700);
    const novas = d.sim.amostrasAte(d.relogio);
    if (novas.length) {
      adicionar(novas.map((a) => ({
        t: d.base + a.t, e: a.sensor_left, c: a.sensor_center, d: a.sensor_right,
        pe: a.motor_left_pwm, pd: a.motor_right_pwm, s: a.robot_state,
      })));
    }
    const q = d.sim.quadroEm(d.relogio);
    if (q) {
      const ult = d.rastro[d.rastro.length - 1];
      if (!ult || Math.hypot(ult.x - q.x, ult.y - q.y) > 2) d.rastro.push({ x: q.x, y: q.y });
      if (d.rastro.length > 220) d.rastro.shift();
      $("demo-voltas").textContent = Math.max(0, q.voltas).toFixed(1).replace(".", ",");
      $("demo-batidas").textContent = q.batidas;
    }
    const canvas = $("pista");
    Sim.ajustarCanvas(canvas, 2.6);
    Sim.desenhar(canvas, d.sim, q, d.rastro, coresPista);
  }

  // ---------------------------------------------------------------------------
  // Reprodução de sessão gravada
  // ---------------------------------------------------------------------------
  async function reproduzir(sessao) {
    try {
      const r = await api(`/sessions/${sessao.id}/telemetry`, { timeout: 15000 });
      if (!r.ok) throw new Error("HTTP " + r.status);
      const linhas = (await r.json()).map(normalizar).filter((a) => !Number.isNaN(a.t));
      if (!linhas.length) {
        mostrarAviso(`A sessão ${sessao.id} não tem leituras gravadas.`, [], "info");
        return;
      }
      trocarFonte("replay");
      painel.amostras = linhas;
      const inicio = linhas[0].t, fim = linhas[linhas.length - 1].t;
      painel.replay = {
        id: sessao.id, inicio, fim, cursor: inicio, tocando: true,
        vel: Number($("rp-vel").value), ultimoReal: performance.now(),
      };
      $("rp-titulo").textContent = `Sessão ${sessao.id} · ${TIPOS[sessao.test_type] || sessao.test_type || ""} · ${linhas.length} leituras`;
      $("rp-tocar").textContent = "Pausar";
      desenharSessoes();
      desenharTudo(true);
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (e) {
      mostrarAviso(`Não foi possível baixar a sessão ${sessao.id} da API.`, [], "");
    }
  }

  function avancarReplay(agoraReal) {
    const rp = painel.replay;
    const dt = Math.min(agoraReal - rp.ultimoReal, 100);
    rp.ultimoReal = agoraReal;
    if (rp.tocando) {
      rp.cursor += dt * rp.vel;
      if (rp.cursor >= rp.fim) { rp.cursor = rp.fim; rp.tocando = false; $("rp-tocar").textContent = "Tocar de novo"; }
    }
    const total = rp.fim - rp.inicio || 1;
    if (!arrastando) $("rp-pos").value = Math.round(((rp.cursor - rp.inicio) / total) * 1000);
    $("rp-tempo").textContent = `${formatarSeg(rp.cursor - rp.inicio)} / ${formatarSeg(total)}`;
  }

  let arrastando = false;
  $("rp-pos").addEventListener("input", (ev) => {
    const rp = painel.replay; if (!rp) return;
    arrastando = true;
    rp.cursor = rp.inicio + (Number(ev.target.value) / 1000) * (rp.fim - rp.inicio);
    desenharTudo(true);
  });
  $("rp-pos").addEventListener("change", () => { arrastando = false; });
  $("rp-tocar").addEventListener("click", alternarReplay);
  $("rp-vel").addEventListener("change", (ev) => { if (painel.replay) painel.replay.vel = Number(ev.target.value); });
  $("rp-sair").addEventListener("click", () => trocarFonte("vivo"));

  function alternarReplay() {
    const rp = painel.replay; if (!rp) return;
    if (!rp.tocando && rp.cursor >= rp.fim) rp.cursor = rp.inicio;
    rp.tocando = !rp.tocando;
    rp.ultimoReal = performance.now();
    $("rp-tocar").textContent = rp.tocando ? "Pausar" : "Continuar";
  }

  document.addEventListener("keydown", (ev) => {
    if (painel.fonte !== "replay" || ev.target.closest("input, select, textarea, button")) return;
    if (ev.code === "Space") { ev.preventDefault(); alternarReplay(); }
  });

  // ---------------------------------------------------------------------------
  // Formatação
  // ---------------------------------------------------------------------------
  const fmtCm = (v) => (v === null || v === undefined ? "—" : v >= 119.5 ? "livre" : `${Math.round(v)} cm`);
  const formatarSeg = (ms) => `${(ms / 1000).toFixed(1).replace(".", ",")} s`;
  function formatarDuracao(ms) {
    const s = ms / 1000;
    if (s < 10) return `${s.toFixed(1).replace(".", ",")} s`;
    if (s < 90) return `${Math.round(s)} s`;
    if (s < 3600) return `${Math.round(s / 60)} min`;
    if (s < 86400) return `${(s / 3600).toFixed(1).replace(".", ",")} h`;
    return `${Math.round(s / 86400)} dias`;
  }
  const hora = (t) => new Date(t).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });

  // ---------------------------------------------------------------------------
  // Cartões
  // ---------------------------------------------------------------------------
  function desenharEstado(atual, fim, lista) {
    const el = $("estado");
    if (!atual) {
      el.textContent = "—";
      el.style.removeProperty("--cor-estado");
      $("estado-explica").textContent = painel.fonte === "vivo" ? "Aguardando leituras do robô." : "Aguardando leituras.";
      $("estado-desde").textContent = "—";
      $("idade").textContent = "—";
      return;
    }
    el.textContent = nomeEstado(atual.s);
    el.style.setProperty("--cor-estado", corGrupo(grupoEstado(atual.s)));
    $("estado-explica").textContent = ESTADOS[atual.s] ? ESTADOS[atual.s][2] : "";
    // desde quando está nessa decisão
    let desde = atual.t;
    for (let i = lista.length - 1; i >= 0; i--) {
      if (lista[i].s !== atual.s) break;
      desde = lista[i].t;
    }
    $("estado-desde").textContent = formatarDuracao(Math.max(0, fim - desde));
    if (painel.fonte === "vivo") {
      const idade = idadeAoVivo();
      $("idade").textContent = idade === null ? "—" : `${formatarDuracao(idade * 1000)} atrás`;
    } else {
      $("idade").textContent = hora(atual.t);
    }
  }

  function desenharMeta(atual) {
    const sessao = painel.fonte === "replay" && painel.replay ? painel.replay.id
      : painel.fonte === "demo" ? "simulada" : atual && atual.sessao ? atual.sessao : "—";
    $("sessao-atual").textContent = sessao;
    $("total-leituras").textContent = painel.amostras.length ? painel.amostras.length.toLocaleString("pt-BR") : "—";
    $("latencia").textContent = painel.fonte === "vivo" && painel.latencia ? `${Math.round(painel.latencia)} ms` : "—";
  }

  function desenharLeituras(atual) {
    $("v-esq").textContent = fmtCm(atual?.e);
    $("v-cen").textContent = fmtCm(atual?.c);
    $("v-dir").textContent = fmtCm(atual?.d);
  }

  function desenharMotores(atual) {
    const barra = (el, v) => {
      if (v === null || v === undefined) { el.style.height = "0"; return; }
      const pct = Math.min(Math.abs(v), 255) / 255 * 50;
      el.style.height = pct + "%";
      el.classList.toggle("re", v < 0);
    };
    barra($("m-esq"), atual?.pe);
    barra($("m-dir"), atual?.pd);
    $("pwm-esq").textContent = atual ? atual.pe : "—";
    $("pwm-dir").textContent = atual ? atual.pd : "—";
    $("direcao").textContent = atual ? direcao(atual.pe, atual.pd) : "—";
  }

  function direcao(e, d) {
    if (e === 0 && d === 0) return "Parado (freio)";
    if (e < 0 && d < 0) return "Dando ré";
    if (e < 0 && d > 0) return "Girando no lugar para a esquerda";
    if (e > 0 && d < 0) return "Girando no lugar para a direita";
    if (Math.abs(e - d) < 15) return "Seguindo reto";
    return e < d ? "Curvando para a esquerda" : "Curvando para a direita";
  }

  // Vista de cima do robô com os feixes
  function desenharRadar(atual) {
    const canvas = $("radar");
    const dpr = Sim.ajustarCanvas(canvas, 16 / 9);
    const ctx = canvas.getContext("2d");
    const W = canvas.width, H = canvas.height;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const ox = W / 2, oy = H - 34 * dpr;
    const R = Math.min(W / 2 - 44 * dpr, oy - 10 * dpr);
    const esc = R / 120;
    const tinta2 = corTema("--tinta-2"), linha = corTema("--grade");

    // anéis de limite
    ctx.lineWidth = 1 * dpr;
    ctx.font = `${11 * dpr}px Archivo, sans-serif`;
    ctx.fillStyle = tinta2;
    ctx.textAlign = "left";
    for (const r of [18, 29, 58, 90, 120]) {
      ctx.beginPath();
      ctx.setLineDash(r === 120 ? [] : [3 * dpr, 4 * dpr]);
      ctx.strokeStyle = linha;
      ctx.arc(ox, oy, r * esc, Math.PI, 2 * Math.PI);
      ctx.stroke();
      ctx.fillText(r === 120 ? "120 cm" : String(r), ox + r * esc + 4 * dpr, oy - 2 * dpr);
    }
    ctx.setLineDash([]);

    const feixes = [
      { v: atual?.e, ang: -135, cor: corTema("--s-esq") },
      { v: atual?.c, ang: -90, cor: corTema("--s-cen") },
      { v: atual?.d, ang: -45, cor: corTema("--s-dir") },
    ];
    for (const f of feixes) {
      const a = (f.ang * Math.PI) / 180, abre = (9 * Math.PI) / 180;
      const livre = f.v === null || f.v === undefined || f.v >= 119.5;
      const dist = livre ? 120 : Math.max(2, f.v);
      ctx.beginPath();
      ctx.moveTo(ox, oy);
      ctx.arc(ox, oy, dist * esc, a - abre, a + abre);
      ctx.closePath();
      ctx.globalAlpha = livre ? 0.14 : 0.28;
      ctx.fillStyle = f.cor; ctx.fill();
      ctx.globalAlpha = 1;
      if (!livre) {
        const x = ox + Math.cos(a) * dist * esc, y = oy + Math.sin(a) * dist * esc;
        ctx.beginPath();
        ctx.arc(x, y, 5 * dpr, 0, Math.PI * 2);
        ctx.fillStyle = f.cor; ctx.fill();
        ctx.lineWidth = 2 * dpr; ctx.strokeStyle = corTema("--superficie"); ctx.stroke();
      }
    }

    // robô
    ctx.fillStyle = corTema("--mdf");
    const bw = 30 * dpr, bh = 38 * dpr;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(ox - bw / 2, oy - 6 * dpr, bw, bh, 6 * dpr); else ctx.rect(ox - bw / 2, oy - 6 * dpr, bw, bh);
    ctx.fill();
    ctx.fillStyle = corTema("--tinta");
    ctx.fillRect(ox - bw / 2 - 7 * dpr, oy + 10 * dpr, 6 * dpr, 16 * dpr);
    ctx.fillRect(ox + bw / 2 + 1 * dpr, oy + 10 * dpr, 6 * dpr, 16 * dpr);
  }

  // ---------------------------------------------------------------------------
  // Gráficos de linha (um eixo, linhas de 2 px, linhas de referência)
  // ---------------------------------------------------------------------------
  const graficos = {};

  function prepararGrafico(id) {
    const canvas = $(id);
    const dica = canvas.parentElement.querySelector(".dica");
    const g = { canvas, dica, mouseX: null };
    canvas.addEventListener("pointermove", (ev) => {
      const r = canvas.getBoundingClientRect();
      g.mouseX = ev.clientX - r.left;
      desenharTudo(true);
    });
    canvas.addEventListener("pointerleave", () => { g.mouseX = null; dica.hidden = true; desenharTudo(true); });
    graficos[id] = g;
    return g;
  }

  function desenharLinhas(id, op) {
    const g = graficos[id];
    const { canvas } = g;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const m = { l: 40, r: 12, t: 10, b: 24 };
    const pw = w - m.l - m.r, ph = h - m.t - m.b;
    const X = (t) => m.l + ((t - op.inicio) / (op.fim - op.inicio)) * pw;
    const Y = (v) => m.t + (1 - (v - op.yMin) / (op.yMax - op.yMin)) * ph;
    const tinta2 = corTema("--tinta-2"), grade = corTema("--grade");

    ctx.font = "11px Archivo, sans-serif";
    ctx.lineWidth = 1;
    // grade horizontal e rótulos do eixo y
    ctx.textAlign = "right"; ctx.textBaseline = "middle";
    for (const v of op.yTicks) {
      ctx.strokeStyle = grade;
      ctx.beginPath(); ctx.moveTo(m.l, Y(v)); ctx.lineTo(w - m.r, Y(v)); ctx.stroke();
      ctx.fillStyle = tinta2; ctx.fillText(op.rotuloY ? op.rotuloY(v) : v, m.l - 6, Y(v));
    }
    // eixo x: segundos atrás
    ctx.textAlign = "center"; ctx.textBaseline = "top";
    for (let s = 60; s >= 0; s -= 10) {
      const t = op.fim - s * 1000;
      ctx.fillStyle = tinta2;
      ctx.textAlign = s === 0 ? "right" : s === 60 ? "left" : "center";
      ctx.fillText(s === 0 ? (painel.fonte === "replay" ? "cursor" : "agora") : `−${s} s`, X(t), h - m.b + 7);
    }
    // séries
    ctx.save();
    ctx.beginPath(); ctx.rect(m.l, m.t - 2, pw, ph + 4); ctx.clip();
    ctx.lineWidth = 2; ctx.lineJoin = "round"; ctx.lineCap = "round";
    for (const s of op.series) {
      ctx.strokeStyle = s.cor;
      ctx.beginPath();
      let antes = null;
      for (const a of op.dados) {
        const v = s.valor(a);
        if (v === null || v === undefined) { antes = null; continue; }
        const x = X(a.t), y = Y(Math.max(op.yMin, Math.min(op.yMax, v)));
        // buraco quando faltam leituras por mais de 2 s
        if (antes && a.t - antes.t > 2000) ctx.moveTo(x, y);
        else if (antes) ctx.lineTo(x, y); else ctx.moveTo(x, y);
        antes = a;
      }
      ctx.stroke();
    }
    ctx.restore();

    // linhas de referência
    for (const ref of op.refs || []) {
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = tinta2; ctx.globalAlpha = 0.55;
      ctx.beginPath(); ctx.moveTo(m.l, Y(ref.v)); ctx.lineTo(w - m.r, Y(ref.v)); ctx.stroke();
      ctx.restore();
      ctx.textAlign = "right"; ctx.textBaseline = "middle";
      const larg = ctx.measureText(ref.rotulo).width;
      ctx.fillStyle = corTema("--superficie");
      ctx.fillRect(w - m.r - larg - 10, Y(ref.v) - 8, larg + 8, 16);
      ctx.fillStyle = tinta2;
      ctx.fillText(ref.rotulo, w - m.r - 6, Y(ref.v));
    }

    // mira e dica
    if (g.mouseX !== null && op.dados.length) {
      const tAlvo = op.inicio + ((g.mouseX - m.l) / pw) * (op.fim - op.inicio);
      let melhor = null;
      for (const a of op.dados) if (!melhor || Math.abs(a.t - tAlvo) < Math.abs(melhor.t - tAlvo)) melhor = a;
      if (melhor && g.mouseX >= m.l && g.mouseX <= w - m.r) {
        const x = X(melhor.t);
        ctx.strokeStyle = tinta2; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(x, m.t); ctx.lineTo(x, m.t + ph); ctx.stroke();
        for (const s of op.series) {
          const v = s.valor(melhor); if (v === null || v === undefined) continue;
          ctx.beginPath(); ctx.arc(x, Y(Math.max(op.yMin, Math.min(op.yMax, v))), 4.5, 0, Math.PI * 2);
          ctx.fillStyle = s.cor; ctx.fill();
          ctx.lineWidth = 2; ctx.strokeStyle = corTema("--superficie"); ctx.stroke();
        }
        g.dica.hidden = false;
        g.dica.innerHTML = `<b>${hora(melhor.t)}</b> · ${nomeEstado(melhor.s)}<br>` +
          op.series.map((s) => `<i class="ponto" style="background:${s.cor}"></i>${s.nome}: ${s.formato(s.valor(melhor))}`).join("<br>");
        const larg = g.dica.offsetWidth;
        g.dica.style.left = Math.min(Math.max(0, x + 12), w - larg) + "px";
        g.dica.style.top = "6px";
      }
    } else if (g.dica) {
      g.dica.hidden = true;
    }
  }

  // Faixa de decisões
  function desenharFaixa(id, lista, inicio, fim) {
    const g = graficos[id];
    const { canvas } = g;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const m = { l: 40, r: 12, t: 6, b: 24 };
    const pw = w - m.l - m.r, ph = h - m.t - m.b;
    const X = (t) => m.l + ((t - inicio) / (fim - inicio)) * pw;
    const tinta2 = corTema("--tinta-2");

    ctx.fillStyle = corTema("--superficie-2");
    ctx.fillRect(m.l, m.t, pw, ph);
    const blocos = segmentos(lista, inicio, fim);
    for (const b of blocos) {
      const x0 = Math.max(m.l, X(b.de)), x1 = Math.min(m.l + pw, X(b.ate));
      if (x1 - x0 <= 0) continue;
      ctx.fillStyle = corGrupo(grupoEstado(b.s));
      ctx.fillRect(x0, m.t, Math.max(1, x1 - x0 - (x1 - x0 > 4 ? 1 : 0)), ph);
    }
    ctx.font = "11px Archivo, sans-serif";
    ctx.textAlign = "center"; ctx.textBaseline = "top"; ctx.fillStyle = tinta2;
    for (let s = 60; s >= 0; s -= 10) {
      ctx.textAlign = s === 0 ? "right" : s === 60 ? "left" : "center";
      ctx.fillText(s === 0 ? (painel.fonte === "replay" ? "cursor" : "agora") : `−${s} s`, X(fim - s * 1000), h - m.b + 7);
    }

    if (g.mouseX !== null) {
      const t = inicio + ((g.mouseX - m.l) / pw) * (fim - inicio);
      const b = blocos.find((x) => t >= x.de && t <= x.ate);
      if (b) {
        ctx.strokeStyle = corTema("--tinta"); ctx.lineWidth = 2;
        ctx.strokeRect(Math.max(m.l, X(b.de)) + 1, m.t + 1, Math.max(2, X(b.ate) - X(b.de) - 2), ph - 2);
        g.dica.hidden = false;
        g.dica.innerHTML = `<b>${nomeEstado(b.s)}</b><br>${hora(b.de)} · durou ${formatarDuracao(b.ate - b.de)}`;
        const larg = g.dica.offsetWidth;
        g.dica.style.left = Math.min(Math.max(0, g.mouseX + 12), w - larg) + "px";
        g.dica.style.top = "-38px";
      } else g.dica.hidden = true;
    } else g.dica.hidden = true;
  }

  // Trechos contínuos na mesma decisão (lacunas > 2 s ficam vazias)
  function segmentos(lista, inicio, fim) {
    const out = [];
    for (let i = 0; i < lista.length; i++) {
      const a = lista[i], prox = lista[i + 1];
      let ate = prox ? prox.t : Math.min(fim, a.t + 1000);
      if (ate - a.t > 2000) ate = a.t + 1000;
      const de = Math.max(a.t, inicio);
      if (ate <= de) continue;
      const ult = out[out.length - 1];
      if (ult && ult.s === a.s && Math.abs(ult.ate - de) < 5) ult.ate = ate;
      else out.push({ s: a.s, de, ate });
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // Estatísticas do último minuto
  // ---------------------------------------------------------------------------
  function estatisticas(lista, inicio, fim) {
    const blocos = segmentos(lista, inicio, fim);
    const porGrupo = { reta: 0, curva: 0, giro: 0, re: 0, outro: 0 };
    let total = 0;
    for (const b of blocos) { const d = b.ate - b.de; porGrupo[grupoEstado(b.s)] += d; total += d; }
    const dentro = lista.filter((a) => a.t >= inicio);
    let res = 0, trocas = 0, esq = 0, dir = 0;
    for (let i = 1; i < dentro.length; i++) {
      if (dentro[i].s !== dentro[i - 1].s) {
        trocas++;
        if (grupoEstado(dentro[i].s) === "re" && grupoEstado(dentro[i - 1].s) !== "re") res++;
        if (/_ESQ$/.test(dentro[i].s)) esq++;
        if (/_DIR$/.test(dentro[i].s)) dir++;
      }
    }
    const centros = dentro.map((a) => a.c).filter((v) => v !== null);
    const pwms = dentro.flatMap((a) => [Math.abs(a.pe), Math.abs(a.pd)]).filter((v) => !Number.isNaN(v));
    const span = dentro.length > 1 ? (dentro[dentro.length - 1].t - dentro[0].t) / 1000 : 0;
    return {
      porGrupo, total, res, trocas, esq, dir,
      n: dentro.length,
      taxa: span > 0 ? (dentro.length - 1) / span : null,
      minC: centros.length ? Math.min(...centros) : null,
      pwm: pwms.length ? pwms.reduce((s, v) => s + v, 0) / pwms.length : null,
    };
  }

  function desenharDistribuicao(st) {
    const ul = $("distribuicao");
    if (!st.total) { ul.innerHTML = '<li class="vazio">Sem leituras no último minuto.</li>'; return; }
    ul.innerHTML = ["reta", "curva", "giro", "re"].map((g) => {
      const pct = (st.porGrupo[g] / st.total) * 100;
      return `<li><span>${NOME_GRUPO[g]}</span><b class="num">${pct.toFixed(0)}%</b>` +
        `<span class="barra"><i style="width:${pct.toFixed(1)}%;background:var(--e-${g})"></i></span></li>`;
    }).join("");
  }

  function desenharResumo(st) {
    const vazio = !st.n;
    $("r-amostras").textContent = vazio ? "—" : st.n;
    $("r-taxa").textContent = st.taxa ? st.taxa.toFixed(1).replace(".", ",") : "—";
    $("r-res").textContent = vazio ? "—" : st.res;
    $("r-trocas").textContent = vazio ? "—" : st.trocas;
    $("r-min").textContent = st.minC === null ? "—" : fmtCm(st.minC);
    $("r-reta").textContent = st.total ? `${Math.round((st.porGrupo.reta / st.total) * 100)}%` : "—";
    $("r-pwm").textContent = st.pwm === null ? "—" : Math.round(st.pwm);
    $("r-lado").textContent = vazio || st.esq + st.dir === 0 ? "—" :
      st.esq === st.dir ? "Equilibrado" : st.esq > st.dir ? `Esquerda, ${st.esq} × ${st.dir}` : `Direita, ${st.dir} × ${st.esq}`;
  }

  // Registro de trocas de decisão (mais recente primeiro)
  let registroChave = "";
  function desenharRegistro(lista, fim) {
    const trocas = [];
    for (let i = 0; i < lista.length; i++) {
      if (i === 0 || lista[i].s !== lista[i - 1].s) trocas.push({ t: lista[i].t, s: lista[i].s });
    }
    const ult = trocas.slice(-40);
    const chave = ult.length + ":" + (ult[ult.length - 1]?.t || 0) + ":" + Math.floor(fim / 1000);
    if (chave === registroChave) return;
    registroChave = chave;
    const ol = $("registro");
    if (!ult.length) { ol.innerHTML = '<li class="vazio">Nenhuma troca de decisão ainda.</li>'; return; }
    ol.innerHTML = ult.map((x, i) => {
      const fimTrecho = i + 1 < ult.length ? ult[i + 1].t : fim;
      return `<li><time>${hora(x.t)}</time><i class="bloco" style="background:var(--e-${grupoEstado(x.s)})"></i>` +
        `<span>${nomeEstado(x.s)}</span><span class="dur">${formatarDuracao(Math.max(0, fimTrecho - x.t))}</span></li>`;
    }).reverse().join("");
  }

  // ---------------------------------------------------------------------------
  // Histórico de sessões
  // ---------------------------------------------------------------------------
  function desenharSessoes() {
    const tb = $("sessoes");
    if (painel.fonte === "demo") {
      tb.innerHTML = '<tr><td colspan="6" class="vazio">No modo demonstração nada é gravado. Volte para "Ao vivo" para ver as sessões do robô.</td></tr>';
      return;
    }
    if (painel.apiOk === false && !painel.sessoes.length) {
      tb.innerHTML = '<tr><td colspan="6" class="vazio">Sem conexão com a API.</td></tr>';
      return;
    }
    if (!painel.sessoes.length) {
      tb.innerHTML = '<tr><td colspan="6" class="vazio">Nenhuma sessão gravada ainda. Cada vez que o robô liga com Wi-Fi, ele abre uma.</td></tr>';
      return;
    }
    tb.innerHTML = painel.sessoes.slice(0, 15).map((s) => {
      const ativa = painel.replay && painel.replay.id === s.id ? ' class="ativa"' : "";
      const dur = s.duracao_s ?? s.total_time_s;
      return `<tr${ativa}><td class="num">${s.id}</td><td>${TIPOS[s.test_type] || s.test_type || "—"}</td>` +
        `<td>${new Date(s.start_time).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}</td>` +
        `<td class="dir">${dur != null ? formatarSeg(Number(dur) * 1000) : "—"}</td>` +
        `<td class="dir">${s.res ?? "—"}</td>` +
        `<td><button type="button" class="botao vazado pequeno" data-reproduzir="${s.id}">Reproduzir</button>` +
        `<button type="button" class="botao vazado pequeno" data-csv="${s.id}">CSV</button></td></tr>`;
    }).join("");
  }

  $("sessoes").addEventListener("click", async (ev) => {
    const rep = ev.target.closest("[data-reproduzir]");
    const csv = ev.target.closest("[data-csv]");
    if (rep) {
      const s = painel.sessoes.find((x) => String(x.id) === rep.dataset.reproduzir);
      if (s) reproduzir(s);
    }
    if (csv) {
      csv.disabled = true;
      try {
        const r = await api(`/sessions/${csv.dataset.csv}/telemetry`, { timeout: 15000 });
        if (!r.ok) throw new Error();
        baixarCsv((await r.json()).map(normalizar), `doors-sessao-${csv.dataset.csv}.csv`);
      } catch (e) {
        mostrarAviso(`Não foi possível baixar a sessão ${csv.dataset.csv}.`);
      } finally { csv.disabled = false; }
    }
  });
  $("atualizar-sessoes").addEventListener("click", carregarSessoes);

  function baixarCsv(lista, nome) {
    const linhas = ["horario,esquerdo_cm,centro_cm,direito_cm,pwm_esquerdo,pwm_direito,decisao"];
    for (const a of lista) {
      linhas.push([new Date(a.t).toISOString(), a.e?.toFixed(1), a.c?.toFixed(1), a.d?.toFixed(1), a.pe, a.pd, a.s].join(","));
    }
    const blob = new Blob([linhas.join("\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url; link.download = nome;
    document.body.appendChild(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  $("baixar-janela").addEventListener("click", () => {
    const fim = agoraDaFonte();
    const lista = fatia(fim - JANELA_MS, fim);
    if (!lista.length) return;
    baixarCsv(lista, `doors-${painel.fonte}-${new Date(fim).toISOString().slice(0, 19).replace(/[:T]/g, "-")}.csv`);
  });

  // ---------------------------------------------------------------------------
  // Desenho geral
  // ---------------------------------------------------------------------------
  let ultimoDesenho = 0;
  function desenharTudo(forcar) {
    const agora = performance.now();
    if (!forcar && agora - ultimoDesenho < 180) return;
    ultimoDesenho = agora;

    const fim = agoraDaFonte();
    const inicio = fim - JANELA_MS;
    const lista = fatia(inicio, fim);
    const atual = atualAte(fim);

    desenharEstado(atual, fim, lista);
    desenharMeta(atual);
    desenharLeituras(atual);
    desenharMotores(atual);
    desenharRadar(atual);

    const sEsq = corTema("--s-esq"), sCen = corTema("--s-cen"), sDir = corTema("--s-dir");
    desenharLinhas("g-dist", {
      dados: lista, inicio, fim, yMin: 0, yMax: 125, yTicks: [0, 30, 60, 90, 120],
      refs: [{ v: 58, rotulo: "58 cm: desvia" }, { v: 18, rotulo: "18 cm: ré" }],
      series: [
        { nome: "Esquerdo", cor: sEsq, valor: (a) => a.e, formato: fmtCm },
        { nome: "Centro", cor: sCen, valor: (a) => a.c, formato: fmtCm },
        { nome: "Direito", cor: sDir, valor: (a) => a.d, formato: fmtCm },
      ],
    });
    desenharLinhas("g-pwm", {
      dados: lista, inicio, fim, yMin: -260, yMax: 260, yTicks: [-255, 0, 255],
      rotuloY: (v) => (v === 0 ? "0" : v > 0 ? "+255" : "−255"),
      series: [
        { nome: "Esquerdo", cor: sEsq, valor: (a) => a.pe, formato: (v) => v },
        { nome: "Direito", cor: sDir, valor: (a) => a.pd, formato: (v) => v },
      ],
    });
    desenharFaixa("g-estados", lista, inicio, fim);

    const st = estatisticas(lista, inicio, fim);
    desenharDistribuicao(st);
    desenharResumo(st);
    desenharRegistro(lista, fim);
  }

  let coresPista = Sim.coresDoTema();
  document.addEventListener("doors-tema", () => { coresPista = Sim.coresDoTema(); desenharTudo(true); });

  function quadro(agoraReal) {
    if (painel.fonte === "demo" && painel.demo) avancarDemo(agoraReal);
    if (painel.fonte === "replay" && painel.replay) avancarReplay(agoraReal);
    desenharTudo(false);
    requestAnimationFrame(quadro);
  }

  // ---------------------------------------------------------------------------
  // Diálogo de conexão
  // ---------------------------------------------------------------------------
  const dlg = $("dlg-conexao");
  function abrirConexao() {
    $("in-api").value = conexao.api;
    $("in-robo").value = conexao.robo;
    $("teste-conexao").textContent = "";
    $("teste-conexao").className = "teste";
    if (dlg.showModal) dlg.showModal(); else dlg.setAttribute("open", "");
  }
  $("abrir-conexao").addEventListener("click", abrirConexao);
  $("cancelar-conexao").addEventListener("click", () => dlg.close());
  $("padrao-conexao").addEventListener("click", () => {
    $("in-api").value = limparUrl(CFG.API_URL || "http://localhost:8000");
    $("in-robo").value = CFG.ROBOT_ID || "ROBO-01";
  });
  $("testar-conexao").addEventListener("click", async () => {
    const el = $("teste-conexao");
    const url = limparUrl($("in-api").value);
    el.className = "teste"; el.textContent = "Testando…";
    const t0 = performance.now();
    try {
      const r = await fetch(url + "/health", { cache: "no-store" });
      if (!r.ok) throw new Error("HTTP " + r.status);
      el.className = "teste ok";
      el.textContent = `A API respondeu em ${Math.round(performance.now() - t0)} ms.`;
    } catch (e) {
      el.className = "teste erro";
      el.textContent = "Sem resposta. Confira o endereço e se a porta 8000 está pública.";
    }
  });
  $("form-conexao").addEventListener("submit", (ev) => {
    ev.preventDefault();
    conexao.api = limparUrl($("in-api").value);
    conexao.robo = $("in-robo").value.trim() || "ROBO-01";
    const padraoApi = limparUrl(CFG.API_URL), padraoRobo = CFG.ROBOT_ID || "ROBO-01";
    salvar("doors-api", conexao.api === padraoApi ? "" : conexao.api);
    salvar("doors-robo", conexao.robo === padraoRobo ? "" : conexao.robo);
    $("robo-id").textContent = conexao.robo;
    dlg.close();
    painel.apiOk = null;
    painel.sessoes = [];
    painel.fonte = "";
    trocarFonte("vivo");
  });

  // ---------------------------------------------------------------------------
  // Início
  // ---------------------------------------------------------------------------
  prepararGrafico("g-dist");
  prepararGrafico("g-pwm");
  prepararGrafico("g-estados");

  document.querySelectorAll(".fontes button").forEach((b) => b.addEventListener("click", () => trocarFonte(b.dataset.fonte)));

  $("tela-cheia").addEventListener("click", () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen?.();
  });

  $("demo-reiniciar").addEventListener("click", () => { painel.amostras = []; iniciarDemo(); });
  $("pista").addEventListener("click", (ev) => {
    const d = painel.demo; if (!d) return;
    const p = Sim.telaParaPista($("pista"), d.sim.pista, ev);
    const postes = d.sim.pista.postes;
    const i = postes.findIndex((o) => Math.hypot(o.x - p.x, o.y - p.y) < o.r + 5);
    if (i >= 0) { postes.splice(i, 1); return; }
    const q = d.sim.quadroEm(d.relogio);
    if (q && Math.hypot(q.x - p.x, q.y - p.y) < 30) return;
    if (d.sim.pista.livre(p.x, p.y) && postes.length < 10) postes.push({ x: p.x, y: p.y, r: 7 });
  });

  $("robo-id").textContent = conexao.robo;
  $("fonte-desc").textContent = "API ao vivo";

  setInterval(consultarAoVivo, CFG.INTERVALO_MS || 1000);
  setInterval(() => { if (painel.fonte === "vivo") carregarSessoes(); }, 10000);
  setInterval(() => { if (painel.fonte === "vivo") atualizarStatus(); }, 1000);

  if (params.has("demo")) { painel.fonte = ""; trocarFonte("demo"); }
  else { consultarAoVivo(); carregarSessoes(); atualizarStatus(); }

  requestAnimationFrame(quadro);
})();
