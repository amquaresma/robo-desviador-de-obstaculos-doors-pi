// Envia para a API a telemetria de um robô simulado andando na pista.
//
// Usa o mesmo simulador do site (dashboard/assets/sim.js), que roda a lógica
// de decisão do firmware. Serve para ver o painel "Ao vivo" funcionando sem o
// robô ligado. A sessão é aberta como "livre" (aparece como "Simulação").
//
// Uso:  node backend/scripts/simular_pista.js https://SEU-ENDERECO [segundos]
const path = require("path");

global.window = {};
require(path.join(__dirname, "..", "..", "dashboard", "assets", "sim.js"));

const API = (process.argv[2] || "http://localhost:8000").replace(/\/+$/, "");
const DURACAO_MS = Number(process.argv[3] || 300) * 1000;
const ROBO = process.env.ROBO_ID || "ROBO-01";

async function postar(rota, corpo) {
  const r = await fetch(API + rota, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(corpo),
  });
  if (!r.ok) throw new Error(`${rota}: HTTP ${r.status}`);
  return r.json();
}

(async () => {
  const sessao = await postar("/sessions", {
    robot_id: ROBO, test_type: "livre", description: "simulação da pista",
  });
  console.log(`Sessão ${sessao.id} aberta em ${API}. Ctrl+C para parar.`);

  const fila = [];
  const sim = window.DoorsSim.criarSimulacao({ aoEnviar: (a) => fila.push(a) });
  const inicio = Date.now();

  while (Date.now() - inicio < DURACAO_MS) {
    sim.simularAte(Date.now() - inicio);
    while (fila.length) {
      const a = fila.shift();
      await postar("/telemetry", {
        robot_id: ROBO, session_id: sessao.id,
        sensor_left: +a.sensor_left.toFixed(1),
        sensor_center: +a.sensor_center.toFixed(1),
        sensor_right: +a.sensor_right.toFixed(1),
        motor_left_pwm: a.motor_left_pwm, motor_right_pwm: a.motor_right_pwm,
        state: a.robot_state,
      });
      console.log(`E ${a.sensor_left.toFixed(1).padStart(5)} | C ${a.sensor_center.toFixed(1).padStart(5)} | D ${a.sensor_right.toFixed(1).padStart(5)} | ${a.robot_state}`);
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  console.log("Fim da simulação.");
})().catch((e) => {
  console.error("Erro:", e.message);
  process.exit(1);
});
