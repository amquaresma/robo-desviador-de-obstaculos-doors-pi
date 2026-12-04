// Configuração do site.
// API_URL: a API roda no Codespace com a porta 8000 pública. Para testar com
// a API no próprio computador, use "http://localhost:8000". No painel também
// dá para trocar o endereço sem editar este arquivo (botão "Conexão").
// Quando o site é aberto pela própria API (porta 8000), usa o mesmo endereço.
const mesmoServidor = location.port === "8000" || /-8000\./.test(location.hostname);

window.DOORS_CONFIG = {
  API_URL: mesmoServidor ? location.origin : "https://crispy-robot-r4p4p7rgv5693pqp7-8000.app.github.dev",
  ROBOT_ID: "ROBO-01",
  INTERVALO_MS: 1000,
  LIMITE_ONLINE_S: 3,

  // Página inicial
  VIDEO_ID: "mg1YTCoxSbE",
  CADERNO_URL: "assets/doc/caderno-de-projeto-doors.pdf",
  REPO_URL: "https://github.com/amquaresma/robo-desviador-de-obstaculos-doors-pi",
};
