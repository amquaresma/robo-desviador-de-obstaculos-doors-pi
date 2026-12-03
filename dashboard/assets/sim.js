// Simulador do DOORS no navegador.
//
// A lógica de decisão abaixo é uma tradução linha a linha da decidir() do
// firmware (firmware/doors_navegacao/doors_navegacao.ino), com os mesmos
// limites e tempos. O que é simulado é o mundo: a pista, o eco dos sensores
// e o movimento das rodas. Serve para a página inicial e para o modo
// demonstração do painel, sem precisar do robô ligado.
(function () {
  "use strict";

  // ---------------------------------------------------------------------------
  // Constantes do firmware (mesmos valores do .ino)
  // ---------------------------------------------------------------------------
  const PWM_RETA = 255, PWM_DENTRO = 195, PWM_MIN = 175, PWM_GIRO = 235;
  const PWM_RE = 200, PWM_SEM_ECO = 230;
  const D_FREIO = 90, D_DESVIO = 58, D_SAIDA = 66, D_ACHOU = 46, D_GIRO = 29;
  const D_RE = 18, D_LATERAL = 24, D_PASSAGEM = 28, D_COLADO = 11;
  const D_CORREDOR = 14, D_FRENTE_CORREDOR = 30, D_LONGE = 120;
  const MARGEM_TROCA = 12, SOBE_SEM_ECO = 2;
  const T_CURVA = 290, T_RE = 170, T_TRAVADO = 650, T_RE_TRAVADO = 340;
  const VARIA_MIN = 2.5, T_SEM_PROGRESSO = 3500, T_RE_ESCAPE = 600;
  const GRAUS_POR_S = 420, RUMO_MAX = 75, ALINHADO = 10, T_ALINHADO = 400;
  const DESCONTO_RUMO = 25, RUMO_PREFERE = 40;
  const T_TELEMETRIA = 300;

  const LIMITES = { D_FREIO, D_DESVIO, D_SAIDA, D_ACHOU, D_GIRO, D_RE, D_LATERAL,
    D_PASSAGEM, D_COLADO, D_CORREDOR, D_FRENTE_CORREDOR, D_LONGE, RUMO_MAX };

  const constrain = (x, a, b) => (x < a ? a : x > b ? b : x);

  // ---------------------------------------------------------------------------
  // Mundo: pista em formato de estádio (duas retas e duas curvas) com postes
  // ---------------------------------------------------------------------------
  function criarPista(opcoes = {}) {
    const L = opcoes.reta ?? 300;      // comprimento das retas (cm)
    const RIN = opcoes.raio ?? 40;     // raio da parede interna
    const LARG = opcoes.largura ?? 58; // largura do corredor
    const ym = -(RIN + LARG / 2);      // linha central da reta de baixo
    // Obstáculos alternando de lado nas retas: o robô precisa costurar entre eles
    const q = LARG / 4;
    const postes = opcoes.postes ?? [
      { x: -60, y: ym + q, r: 7 },
      { x: 60, y: ym - q, r: 7 },
      { x: 60, y: -ym - q, r: 7 },
      { x: -60, y: -ym + q, r: 7 },
    ];

    function distCentro(x, y) {
      const cx = Math.max(-L / 2, Math.min(L / 2, x));
      return Math.hypot(x - cx, y);
    }

    function livre(x, y) {
      const d = distCentro(x, y);
      if (d < RIN || d > RIN + LARG) return false;
      for (const p of postes) if (Math.hypot(x - p.x, y - p.y) < p.r) return false;
      return true;
    }

    // Distância percorrida ao longo da linha central (para contar voltas)
    const rm = RIN + LARG / 2;
    const perimetro = 2 * L + 2 * Math.PI * rm;
    function posicaoNaPista(x, y) {
      if (x >= -L / 2 && x <= L / 2) return y < 0 ? x + L / 2 : L + Math.PI * rm + (L / 2 - x);
      if (x > L / 2) return L + (Math.atan2(y, x - L / 2) + Math.PI / 2) * rm;
      return 2 * L + Math.PI * rm + (Math.atan2(-y, -(x + L / 2)) + Math.PI / 2) * rm;
    }

    return { L, RIN, LARG, ym, postes, livre, posicaoNaPista, perimetro };
  }

  // Raio do sensor até a primeira superfície; devolve a distância e o ângulo
  // de incidência (eco liso de raspão não volta para o sensor).
  function raio(pista, x, y, a, maxd) {
    const ca = Math.cos(a), sa = Math.sin(a);
    for (let d = 0; d < maxd; d += 0.5) {
      const px = x + d * ca, py = y + d * sa;
      if (pista.livre(px, py)) continue;
      let nx, ny, poste = false;
      for (const p of pista.postes) {
        if (Math.hypot(px - p.x, py - p.y) < p.r) { nx = px - p.x; ny = py - p.y; poste = true; }
      }
      if (!poste) {
        const cx = Math.max(-pista.L / 2, Math.min(pista.L / 2, px));
        nx = px - cx; ny = py;
      }
      const n = Math.hypot(nx, ny) || 1;
      const c = Math.abs((nx / n) * ca + (ny / n) * sa);
      const inc = poste ? 0 : (Math.acos(Math.min(1, c)) * 180) / Math.PI;
      return { d, inc };
    }
    return { d: Infinity, inc: 0 };
  }

  // ---------------------------------------------------------------------------
  // Robô físico: duas rodas, zona morta do motor e colisão com as paredes
  // ---------------------------------------------------------------------------
  const ANG_SENSOR = [45, 0, -45];  // esquerdo, centro, direito
  const XS = 9, LS = 4;             // sensores 9 cm à frente do eixo, 4 cm para o lado
  const DZ = 70, VMAX = 70, BITOLA = 12, INCIDENCIA_MAX = 55;
  const CANTOS = [[13, 6.5], [13, -6.5], [-4, 8], [-4, -8], [6, 8], [6, -8]];

  function criarMundo(opcoes = {}) {
    const pista = criarPista(opcoes);
    const m = {
      pista,
      t: 0,                 // microssegundos
      x: -pista.L / 2 + 20, y: pista.ym, h: 0,
      pwm: [0, 0],          // esquerdo, direito (0 = freio)
      batidas: 0, emBatida: false, tUltBatida: -1e9,
      progresso: 0, ultimaPos: null,
      raios: [null, null, null], // última medição de cada sensor, para desenhar
    };

    function velocidade(p) {
      if (Math.abs(p) < DZ) return 0;
      return Math.sign(p) * ((Math.abs(p) - DZ) / (255 - DZ)) * VMAX;
    }

    function cabe(x, y, h) {
      const c = Math.cos(h), s = Math.sin(h);
      for (const [px, py] of CANTOS) {
        if (!pista.livre(x + px * c - py * s, y + px * s + py * c)) return false;
      }
      return true;
    }

    function passo(dt) {
      const ve = velocidade(m.pwm[0]), vd = velocidade(m.pwm[1]);
      const v = (ve + vd) / 2, w = (vd - ve) / BITOLA;
      const nx = m.x + v * Math.cos(m.h) * dt, ny = m.y + v * Math.sin(m.h) * dt, nh = m.h + w * dt;
      if (cabe(nx, ny, nh)) {
        m.x = nx; m.y = ny; m.h = nh; m.emBatida = false;
      } else {
        if (!m.emBatida && m.t - m.tUltBatida > 5e5) { m.batidas++; m.tUltBatida = m.t; }
        m.emBatida = true;
        if (cabe(m.x, m.y, nh)) m.h = nh;
      }
      const pos = pista.posicaoNaPista(m.x, m.y);
      if (m.ultimaPos !== null) {
        let d = pos - m.ultimaPos;
        if (d > pista.perimetro / 2) d -= pista.perimetro;
        if (d < -pista.perimetro / 2) d += pista.perimetro;
        m.progresso += d;
      }
      m.ultimaPos = pos;
      m.t += dt * 1e6;
    }

    function avancar(us) {
      while (us > 0) {
        const d = Math.min(us, 2000);
        passo(d / 1e6);
        us -= d;
        if (m.aoAvancar) m.aoAvancar();
      }
    }

    // pulseIn(): devolve a duração do eco em µs (0 = sem eco)
    function pulso(i, timeout) {
      const a = m.h + (ANG_SENSOR[i] * Math.PI) / 180;
      const lado = i === 0 ? 1 : i === 2 ? -1 : 0;
      const sx = m.x + XS * Math.cos(m.h) - LS * Math.sin(m.h) * lado;
      const sy = m.y + XS * Math.sin(m.h) + LS * Math.cos(m.h) * lado;
      let melhor = Infinity, visto = Infinity;
      for (let k = -1; k <= 1; k++) {
        const r = raio(pista, sx, sy, a + (k * 8 * Math.PI) / 180, 200);
        if (k === 0) visto = r.d;
        if (r.d < Infinity && r.inc < INCIDENCIA_MAX) melhor = Math.min(melhor, r.d);
      }
      m.raios[i] = { sx, sy, a, d: Math.min(visto, 200), eco: melhor < Infinity };
      const us = (melhor * 2) / 0.0343 + 400;
      if (us > timeout) { avancar(timeout); return 0; }
      avancar(us);
      return us - 400;
    }

    m.avancar = avancar;
    m.pulso = pulso;
    m.millis = () => Math.floor(m.t / 1000);
    m.voltas = () => m.progresso / pista.perimetro;
    return m;
  }

  // ---------------------------------------------------------------------------
  // Firmware: tradução da decidir() do doors_navegacao.ino
  // ---------------------------------------------------------------------------
  function criarFirmware(mundo, aoComandar) {
    const millis = mundo.millis;
    const delay = (ms) => mundo.avancar(ms * 1000);

    const esq = { lado: 0, aplicado: 256 }, dir = { lado: 1, aplicado: 256 };
    const esquerda = { i: 0, cm: D_LONGE, semEco: 0 };
    const centro = { i: 1, cm: D_LONGE, semEco: 0 };
    const direita = { i: 2, cm: D_LONGE, semEco: 0 };

    let lado = 0, desviando = false, inicioDesvio = 0;
    let centroJaMedido = false, recuouPorProximidade = false;
    let procurando = false, ladoProcura = 0, trocas = 0;
    let rumo = 0, tRumo = 0, inicioAlinhado = 0, ultimoAlinhado = 0;
    let tProgresso = 0, travas = 0, tUltimaTrava = 0, ladoTrava = 0;
    let ultimoEnvio = -1e9;
    const ref = [0, 0, 0];
    let tRef = 0;

    function acionar(m, v) {
      const pwm = constrain(Math.trunc(v), -255, 255);
      if (pwm === m.aplicado) return;
      mundo.pwm[m.lado] = pwm;
      m.aplicado = pwm;
    }

    function parar() { acionar(esq, 0); acionar(dir, 0); }

    function atualizarRumo() {
      const agora = millis();
      const dt = (agora - tRumo) / 1000;
      tRumo = agora;
      if (dt <= 0 || dt > 0.5) return;
      const e = esq.aplicado === 256 ? 0 : esq.aplicado;
      const d = dir.aplicado === 256 ? 0 : dir.aplicado;
      rumo += (GRAUS_POR_S * (d - e)) / (2 * PWM_GIRO) * dt;
      rumo = constrain(rumo, -180, 180);
      if (e >= 0 && d >= 0 && e + d > 0) {
        const desconto = DESCONTO_RUMO * dt;
        if (Math.abs(rumo) <= desconto) rumo = 0;
        else rumo -= rumo > 0 ? desconto : -desconto;
      }
    }

    function pwmMarcha() {
      const base = centroJaMedido && centro.semEco < 2 ? PWM_RETA : PWM_SEM_ECO;
      const refLateral = Math.min(esquerda.cm, direita.cm) * 1.25;
      const refDistancia = Math.min(centro.cm, refLateral);
      const folga = constrain((refDistancia - D_GIRO) / (D_FREIO - D_GIRO), 0, 1);
      return PWM_MIN + Math.trunc((base - PWM_MIN) * folga);
    }

    function comandar(e, d, acao, duracao = 0) {
      atualizarRumo();
      acionar(esq, e);
      acionar(dir, d);
      const pwmE = esq.aplicado, pwmD = dir.aplicado;
      if (millis() - ultimoEnvio >= T_TELEMETRIA) {
        ultimoEnvio = millis();
        aoComandar({
          t: millis(),
          sensor_left: esquerda.cm, sensor_center: centro.cm, sensor_right: direita.cm,
          motor_left_pwm: pwmE, motor_right_pwm: pwmD,
          robot_state: acao.replace(/ /g, "_"), rumo,
        });
      }
      if (duracao > 0) { delay(duracao); atualizarRumo(); parar(); }
    }

    function ler(s) {
      const timeout = s === centro ? 13000 : 6000;
      const p = mundo.pulso(s.i, timeout);
      delay(4);
      if (p !== 0) {
        s.cm = constrain(p * 0.01715, 2, D_LONGE);
        s.semEco = 0;
        if (s === centro) centroJaMedido = true;
      } else {
        if (s.semEco < 255) ++s.semEco;
        if (s.semEco >= 3) {
          s.cm = s === centro ? D_LONGE : Math.min(s.cm + SOBE_SEM_ECO, D_LONGE);
        }
      }
    }

    function lerSensores() { ler(esquerda); ler(direita); ler(centro); }

    function escolherLado() {
      const livreE = esquerda.cm >= D_PASSAGEM && direita.cm >= D_COLADO;
      const livreD = direita.cm >= D_PASSAGEM && esquerda.cm >= D_COLADO;
      if (livreE && livreD) {
        const diferenca = esquerda.cm - direita.cm;
        if (lado !== 0 && Math.abs(diferenca) < MARGEM_TROCA) return lado;
        return diferenca >= 0 ? 1 : -1;
      }
      if (livreE) return 1;
      if (livreD) return -1;
      return 0;
    }

    function travado() {
      const sensores = [esquerda, centro, direita];
      const agora = [esquerda.cm, centro.cm, direita.cm];
      let mudou = false, algumEco = false;
      for (let i = 0; i < 3; i++) {
        if (sensores[i].semEco !== 0) continue;
        algumEco = true;
        if (Math.abs(agora[i] - ref[i]) > VARIA_MIN) mudou = true;
      }
      if (!algumEco) mudou = true;
      const e = esq.aplicado === 256 ? 0 : esq.aplicado;
      const d = dir.aplicado === 256 ? 0 : dir.aplicado;
      const andando = e !== 0 || d !== 0;
      const perto = centro.cm < D_DESVIO || centro.semEco >= 2 ||
        esquerda.cm < D_LATERAL || direita.cm < D_LATERAL || desviando || procurando;
      if (mudou || !andando || !perto) {
        for (let i = 0; i < 3; i++) ref[i] = agora[i];
        tRef = millis();
        return false;
      }
      if (millis() - tRef >= T_TRAVADO) { tRef = millis(); return true; }
      return false;
    }

    function procurarSaida(preferido) {
      if (!procurando) {
        procurando = true;
        trocas = 0;
        if (preferido === 0) preferido = lado !== 0 ? lado : esquerda.cm >= direita.cm ? 1 : -1;
        if (rumo * preferido >= RUMO_PREFERE) preferido = -preferido;
        ladoProcura = preferido;
      }
      if (rumo * ladoProcura >= RUMO_MAX) {
        if (trocas >= 1) {
          procurando = false;
          trocas = 0;
          comandar(-PWM_RE, -PWM_RE, "RE BUSCA", T_RE);
          return;
        }
        ladoProcura = -ladoProcura;
        ++trocas;
      }
      lado = ladoProcura;
      if (lado === 1) comandar(-PWM_GIRO, PWM_GIRO, "PROCURA ESQ");
      else comandar(PWM_GIRO, -PWM_GIRO, "PROCURA DIR");
    }

    function decidir() {
      if (millis() - tProgresso > T_SEM_PROGRESSO) {
        tProgresso = millis();
        procurando = false; desviando = false; recuouPorProximidade = false;
        comandar(-PWM_RE, -PWM_RE, "ESCAPE RE", T_RE_ESCAPE);
        lerSensores();
        procurarSaida(rumo > 0 ? -1 : 1);
        return;
      }

      if (centro.cm >= D_GIRO && centro.semEco === 0) recuouPorProximidade = false;

      if (((centro.semEco === 0 && centro.cm < D_RE) ||
           (centro.semEco >= 2 && centro.cm < D_GIRO)) && !recuouPorProximidade) {
        recuouPorProximidade = true;
        const pref = escolherLado();
        procurando = false;
        comandar(-PWM_RE, -PWM_RE, "RE FRENTE", T_RE);
        lerSensores();
        procurarSaida(pref);
        return;
      }

      if (travado()) {
        if (millis() - tUltimaTrava < 4000) ++travas; else travas = 1;
        tUltimaTrava = millis();
        let novo;
        if (travas === 1) novo = lado !== 0 ? -lado : esquerda.cm >= direita.cm ? 1 : -1;
        else novo = -ladoTrava;
        ladoTrava = novo;
        procurando = false; desviando = false; recuouPorProximidade = false;
        comandar(-PWM_RE, -PWM_RE, "DESTRAVA RE", T_RE_TRAVADO * Math.min(travas, 3));
        lerSensores();
        procurarSaida(novo);
        return;
      }

      if (procurando) {
        const achou = centro.cm >= D_ACHOU &&
          esquerda.cm >= D_COLADO + 2 && direita.cm >= D_COLADO + 2 &&
          (esquerda.cm >= D_PASSAGEM || direita.cm >= D_PASSAGEM);
        if (!achou) { procurarSaida(0); return; }
        procurando = false;
        desviando = true;
        inicioDesvio = millis();
      }

      if (esquerda.cm < D_COLADO || direita.cm < D_COLADO) {
        procurarSaida(esquerda.cm < D_COLADO ? -1 : 1);
        return;
      }

      const limiteFrente = desviando ? D_SAIDA : D_DESVIO;
      const reta = centro.cm >= limiteFrente && esquerda.cm >= D_LATERAL && direita.cm >= D_LATERAL;
      const novoLado = escolherLado();
      const corredor = centro.cm >= D_FRENTE_CORREDOR && novoLado === 0 &&
        esquerda.cm >= D_CORREDOR && direita.cm >= D_CORREDOR;

      if (reta || corredor) {
        lado = 0;
        desviando = false;
        if (reta && Math.abs(esquerda.cm - direita.cm) < ALINHADO) {
          if (millis() - ultimoAlinhado > 300) inicioAlinhado = millis();
          ultimoAlinhado = millis();
          if (millis() - inicioAlinhado >= T_ALINHADO) rumo = 0;
        }
        const pwmBase = pwmMarcha();
        let pwmE = pwmBase, pwmD = pwmBase;
        const pertoE = Math.max(0, D_LATERAL - esquerda.cm);
        const pertoD = Math.max(0, D_LATERAL - direita.cm);
        const correcao = constrain(Math.trunc((pertoE - pertoD) * 4), -55, 55);
        if (correcao > 0) pwmD = Math.max(PWM_MIN, pwmD - correcao);
        else pwmE = Math.max(PWM_MIN, pwmE + correcao);
        tProgresso = millis();
        comandar(pwmE, pwmD, reta ? "RETO" : "CORREDOR");
        return;
      }

      if (!desviando) { desviando = true; inicioDesvio = millis(); }

      const ladoAindaLivre = (lado === 1 && esquerda.cm >= D_LATERAL) ||
        (lado === -1 && direita.cm >= D_LATERAL);
      let ladoDesvio = ladoAindaLivre ? lado : novoLado;
      if (ladoDesvio === 0) ladoDesvio = esquerda.cm >= direita.cm ? 1 : -1;
      lado = ladoDesvio;

      const giroForte = centro.cm < D_GIRO ||
        (centro.cm < D_DESVIO && millis() - inicioDesvio >= T_CURVA);
      if (giroForte) { procurarSaida(lado); return; }

      const fora = pwmMarcha();
      const dentro = Math.trunc((PWM_DENTRO * fora) / PWM_RETA);
      tProgresso = millis();
      if (lado === 1) comandar(dentro, fora, "CURVA ESQ");
      else comandar(fora, dentro, "CURVA DIR");
    }

    function setup() {
      parar();
      tRumo = millis();
      tProgresso = millis();
    }

    function loop() { lerSensores(); decidir(); }

    return { setup, loop, rumo: () => rumo };
  }

  // ---------------------------------------------------------------------------
  // Simulação completa: guarda quadros em tempo de simulação para desenhar
  // em tempo real, mesmo quando o firmware "trava" num delay() longo.
  // ---------------------------------------------------------------------------
  function criarSimulacao(opcoes = {}) {
    const mundo = criarMundo(opcoes.pista);
    const quadros = [];
    const amostras = [];
    let estado = "INICIANDO";
    let ultimoQuadro = -1e9;
    const QUADRO_US = 1e6 / 60;

    mundo.aoAvancar = () => {
      if (mundo.t - ultimoQuadro < QUADRO_US) return;
      ultimoQuadro = mundo.t;
      quadros.push({
        t: mundo.t / 1000, x: mundo.x, y: mundo.y, h: mundo.h,
        pwm: [mundo.pwm[0], mundo.pwm[1]], estado,
        raios: mundo.raios.map((r) => (r ? { ...r } : null)),
        batidas: mundo.batidas, voltas: mundo.voltas(),
      });
      if (quadros.length > 2000) quadros.splice(0, quadros.length - 2000);
    };

    const firmware = criarFirmware(mundo, (amostra) => {
      estado = amostra.robot_state;
      amostras.push(amostra);
      if (opcoes.aoEnviar) opcoes.aoEnviar(amostra);
    });
    firmware.setup();

    // Roda o firmware até o tempo de simulação alcançar `ms`
    function simularAte(ms) {
      let guarda = 0;
      while (mundo.t / 1000 < ms && guarda++ < 5000) firmware.loop();
    }

    // Quadro mais recente com tempo <= ms (para desenhar)
    function quadroEm(ms) {
      let q = quadros[0];
      for (let i = quadros.length - 1; i >= 0; i--) {
        if (quadros[i].t <= ms) { q = quadros[i]; break; }
      }
      return q;
    }

    function amostrasAte(ms) {
      const out = [];
      while (amostras.length && amostras[0].t <= ms) out.push(amostras.shift());
      return out;
    }

    return { mundo, pista: mundo.pista, simularAte, quadroEm, amostrasAte, rumo: firmware.rumo };
  }


  // ---------------------------------------------------------------------------
  // Desenho da pista, do robô e dos feixes dos sensores num canvas
  // ---------------------------------------------------------------------------
  function caminhoEstadio(ctx, L, r) {
    ctx.beginPath();
    ctx.moveTo(-L / 2, -r);
    ctx.lineTo(L / 2, -r);
    ctx.arc(L / 2, 0, r, -Math.PI / 2, Math.PI / 2);
    ctx.lineTo(-L / 2, r);
    ctx.arc(-L / 2, 0, r, Math.PI / 2, (3 * Math.PI) / 2);
    ctx.closePath();
  }

  // Ajusta o tamanho interno do canvas à tela (nitidez em telas retina)
  function ajustarCanvas(canvas, proporcao) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = canvas.clientWidth || canvas.width;
    const h = proporcao ? w / proporcao : canvas.clientHeight || canvas.height;
    const W = Math.round(w * dpr), H = Math.round(h * dpr);
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
    return dpr;
  }

  function escalaPista(canvas, pista, margem = 18) {
    const ext = pista.RIN + pista.LARG;
    const largura = pista.L + 2 * ext, altura = 2 * ext;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const m = margem * dpr;
    const s = Math.min((canvas.width - 2 * m) / largura, (canvas.height - 2 * m) / altura);
    return { s, cx: canvas.width / 2, cy: canvas.height / 2 };
  }

  // Converte um clique na tela para coordenadas da pista (cm)
  function telaParaPista(canvas, pista, ev) {
    const r = canvas.getBoundingClientRect();
    const px = ((ev.clientX - r.left) / r.width) * canvas.width;
    const py = ((ev.clientY - r.top) / r.height) * canvas.height;
    const { s, cx, cy } = escalaPista(canvas, pista);
    return { x: (px - cx) / s, y: -(py - cy) / s };
  }

  function desenhar(canvas, sim, quadro, rastro, cores) {
    const ctx = canvas.getContext("2d");
    const p = sim.pista;
    const { s, cx, cy } = escalaPista(canvas, p);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(s, 0, 0, -s, cx, cy);

    // miolo da pista
    caminhoEstadio(ctx, p.L, p.RIN);
    ctx.fillStyle = cores.miolo;
    ctx.fill();
    // piso da pista
    caminhoEstadio(ctx, p.L, p.RIN + p.LARG / 2);
    ctx.strokeStyle = cores.pista;
    ctx.lineWidth = p.LARG;
    ctx.stroke();
    // paredes
    ctx.lineWidth = 2.6;
    ctx.strokeStyle = cores.parede;
    caminhoEstadio(ctx, p.L, p.RIN); ctx.stroke();
    caminhoEstadio(ctx, p.L, p.RIN + p.LARG); ctx.stroke();
    // linha central tracejada
    ctx.setLineDash([6, 8]);
    ctx.lineWidth = 0.7;
    ctx.strokeStyle = cores.linha;
    caminhoEstadio(ctx, p.L, p.RIN + p.LARG / 2); ctx.stroke();
    ctx.setLineDash([]);

    // obstáculos
    for (const o of p.postes) {
      ctx.beginPath(); ctx.arc(o.x, o.y, o.r, 0, Math.PI * 2);
      ctx.fillStyle = cores.obstaculo; ctx.fill();
    }

    // rastro
    if (rastro && rastro.length > 1) {
      ctx.lineWidth = 1.6; ctx.lineCap = "round";
      for (let i = 1; i < rastro.length; i++) {
        ctx.globalAlpha = (i / rastro.length) * 0.55;
        ctx.beginPath();
        ctx.moveTo(rastro[i - 1].x, rastro[i - 1].y);
        ctx.lineTo(rastro[i].x, rastro[i].y);
        ctx.strokeStyle = cores.eco; ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }

    if (!quadro) return;

    // feixes dos sensores
    for (const r of quadro.raios) {
      if (!r) continue;
      const alcance = r.eco ? r.d : Math.min(r.d, 120);
      const abre = (8 * Math.PI) / 180;
      ctx.beginPath();
      ctx.moveTo(r.sx, r.sy);
      ctx.arc(r.sx, r.sy, alcance, r.a - abre, r.a + abre);
      ctx.closePath();
      ctx.fillStyle = r.eco ? cores.feixe : cores.feixeSemEco;
      ctx.fill();
      if (r.eco) {
        ctx.beginPath();
        ctx.arc(r.sx + Math.cos(r.a) * r.d, r.sy + Math.sin(r.a) * r.d, 2.2, 0, Math.PI * 2);
        ctx.fillStyle = cores.eco; ctx.fill();
      }
    }

    // robô
    ctx.save();
    ctx.translate(quadro.x, quadro.y);
    ctx.rotate(quadro.h);
    ctx.fillStyle = cores.roda;
    ctx.fillRect(-1, 6.5, 8, 2.6);
    ctx.fillRect(-1, -9.1, 8, 2.6);
    ctx.fillStyle = cores.corpo;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(-4, -6.5, 17, 13, 2.2); else ctx.rect(-4, -6.5, 17, 13);
    ctx.fill();
    ctx.fillStyle = cores.sensor;
    for (const [sx, sy] of [[11.5, 0], [10, 4.2], [10, -4.2]]) {
      ctx.beginPath(); ctx.arc(sx, sy, 1.5, 0, Math.PI * 2); ctx.fill();
    }
    const re = quadro.pwm[0] < 0 && quadro.pwm[1] < 0;
    if (re) {
      ctx.fillStyle = cores.re;
      ctx.beginPath(); ctx.arc(-3, 0, 1.8, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  }

  function coresDoTema() {
    const c = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
    const eco = c("--eco");
    return {
      pista: c("--pista"), miolo: c("--superficie-2"), parede: c("--parede"), linha: c("--linha"),
      obstaculo: c("--tinta-2"), eco, feixe: c("--eco-suave"),
      feixeSemEco: c("--superficie-2"), corpo: c("--mdf"), roda: c("--tinta"),
      sensor: c("--superficie"), re: c("--re"),
    };
  }

  window.DoorsSim = { criarSimulacao, LIMITES, desenhar, coresDoTema, ajustarCanvas, telaParaPista };
})();
