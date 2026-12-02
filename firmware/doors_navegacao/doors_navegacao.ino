/*
  PROJETO SENAC - DOORS
  Firmware de navegacao do robo desviador de obstaculos

  ESP32 WROOM-32 + ponte H TB6612FNG + 3x HC-SR04
  Sensores: esquerda a 45 graus, centro a 0, direita a 45 graus.

  A navegacao roda no nucleo 1 (loop). A telemetria vai por Wi-Fi para a API
  numa tarefa separada no nucleo 0: se a rede cair ou a API demorar,
  o robo continua andando normalmente.

  Para a telemetria: copie segredos.exemplo.h para segredos.h e preencha.
*/

#include <Arduino.h>

// 0 = corrida
// 1 = teste de giro: gira no lugar por 0,5 s e para (para calibrar GRAUS_POR_S)
#define MODO_TESTE 0

// 1 = envia telemetria por Wi-Fi para a API (precisa do segredos.h)
#define USAR_WIFI 1

// 1 = log pelo Bluetooth (DOORS-ROBO). Wi-Fi e Bluetooth juntos nao cabem no
// esquema padrao: use Tools > Partition Scheme > "Huge APP" na Arduino IDE.
#define USAR_BLUETOOTH 0

#if USAR_BLUETOOTH
#include "BluetoothSerial.h"
BluetoothSerial SerialBT;
#endif

#if USAR_WIFI
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include "segredos.h"
#endif

// PWM de 8 bits: mais veloz em retas, corredores e curvas, mantendo controle.
const int PWM_RETA = 255;
const int PWM_DENTRO = 195;     // curva mais rapida sem perder o controle
const int PWM_MIN = 175;        // piso alto para manter velocidade
const int PWM_GIRO = 235;       // giro firme para sair de cantos/obstaculos
const int PWM_RE = 200;         // recuo rapido para descolar
const int PWM_SEM_ECO = 230;    // marcha rapida quando falta eco frontal

const int STBY = 13;

// Distancias em centimetros.
const float D_FREIO = 90;      // freio gradual sem matar o embalo
const float D_DESVIO = 58;     // inicia contorno
const float D_SAIDA = 66;      // frente livre para encerrar desvio
const float D_ACHOU = 46;      // frente minima considerada saida durante procura
const float D_GIRO = 29;       // perto: gira no lugar
const float D_RE = 18;         // colado a frente: da re
const float D_LATERAL = 24;    // ajusta quando ha parede/obstaculo proximo na lateral
const float D_PASSAGEM = 28;   // espaco lateral minimo para considerar saida valida
const float D_COLADO = 11;     // muito colado na lateral
const float D_CORREDOR = 14;
const float D_FRENTE_CORREDOR = 30;  // vao estreito: segue reto enquanto a frente tiver isso livre
const float D_LONGE = 120;
const float MARGEM_TROCA = 12;
const float SOBE_SEM_ECO = 2;  // subida lenta para evitar falso caminho livre

// Tempos em milissegundos.
const unsigned long T_CURVA = 290;
const unsigned long T_RE = 170;

// Destravamento quando o robo fica preso/encostado em obstaculo.
const unsigned long T_TRAVADO = 650;
const unsigned long T_RE_TRAVADO = 340;
const float VARIA_MIN = 2.5f;

// Escape: muito tempo sem conseguir andar (preso girando/dando re): re longa
// e gira de volta para o sentido da pista.
const unsigned long T_SEM_PROGRESSO = 3500;
const unsigned long T_RE_ESCAPE = 600;

// Limite de rumo mais curto para evitar virar na contramao.
const float GRAUS_POR_S = 420;   // giro no lugar com PWM_GIRO: graus do MODO_TESTE 1 x 2
const float RUMO_MAX = 75;
const float ALINHADO = 10;
const unsigned long T_ALINHADO = 400;
const float DESCONTO_RUMO = 25;  // mais lento: o limite de giro "esquece" menos rapido
const float RUMO_PREFERE = 40;   // ja virou isso para um lado: procura comeca pelo outro (curva em S)

struct Motor {
  int in1;
  int in2;
  int pwm;
  float ajuste;
  int aplicado;
};

Motor esq = {25, 26, 27, 1.0f, 256};
Motor dir = {32, 33, 14, 1.0f, 256};

struct Sensor {
  int trig;
  int echo;
  float cm;
  byte semEco;
};

Sensor esquerda = {21, 22, D_LONGE, 0};
Sensor centro   = {18, 19, D_LONGE, 0};
Sensor direita  = {23, 34, D_LONGE, 0};

int lado = 0;                 // +1 esquerda, -1 direita, 0 sem lado escolhido
bool desviando = false;
unsigned long inicioDesvio = 0;

bool centroJaMedido = false;
bool recuouPorProximidade = false;
bool procurando = false;
int ladoProcura = 0;
byte trocas = 0;

float rumo = 0;
unsigned long tRumo = 0;
unsigned long inicioAlinhado = 0;
unsigned long ultimoAlinhado = 0;

unsigned long tProgresso = 0;   // ultima vez que andou (reto, corredor ou curva)
byte travas = 0;                // travamentos seguidos
unsigned long tUltimaTrava = 0;
int ladoTrava = 0;

void acionar(Motor &m, int velocidade);
void ler(Sensor &s);
void comandar(int e, int d, const char* acao, unsigned long duracao = 0);

// =====================================
// TELEMETRIA (Wi-Fi -> API)
// =====================================

const unsigned long T_TELEMETRIA = 300;   // intervalo entre envios (ms)

struct Amostra {
  float esquerda;
  float centro;
  float direita;
  int pwmE;
  int pwmD;
  char estado[16];
};

#if USAR_WIFI

QueueHandle_t filaTelemetria;

// POST simples; devolve o codigo HTTP (negativo = falha de rede)
int postar(HTTPClient &http, WiFiClient &cliente, const char* rota,
           const char* corpo, String* resposta) {
  String url = String(API_URL) + rota;
  if (!http.begin(cliente, url)) return -1;
  http.addHeader("Content-Type", "application/json");
  http.setTimeout(2000);

  int codigo = http.POST((uint8_t*)corpo, strlen(corpo));
  if (resposta && codigo > 0) *resposta = http.getString();
  http.end();
  return codigo;
}

// Abre uma sessao na API e devolve o id (0 = sem sessao).
long abrirSessao(HTTPClient &http, WiFiClient &cliente) {
  char corpo[120];
  snprintf(corpo, sizeof(corpo),
           "{\"robot_id\":\"%s\",\"test_type\":\"pista_completa\",\"description\":\"corrida\"}",
           ROBO_ID);

  String resposta;
  if (postar(http, cliente, "/sessions", corpo, &resposta) != 201) return 0;

  int i = resposta.indexOf("\"id\":");
  if (i < 0) return 0;
  return resposta.substring(i + 5).toInt();
}

// Roda no nucleo 0: conecta no Wi-Fi e envia a amostra mais recente.
void tarefaTelemetria(void*) {
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_SENHA);

  bool https = strncmp(API_URL, "https", 5) == 0;
  WiFiClient clienteHttp;
  WiFiClientSecure clienteHttps;
  clienteHttps.setInsecure();   // aceita o certificado da API sem conferir
  WiFiClient &cliente = https ? (WiFiClient &)clienteHttps : clienteHttp;

  HTTPClient http;
  long sessao = 0;
  Amostra a;

  for (;;) {
    if (xQueueReceive(filaTelemetria, &a, portMAX_DELAY) != pdTRUE) continue;
    if (WiFi.status() != WL_CONNECTED) continue;

    if (sessao == 0) sessao = abrirSessao(http, cliente);

    char sessaoTxt[12];
    if (sessao > 0) snprintf(sessaoTxt, sizeof(sessaoTxt), "%ld", sessao);
    else strcpy(sessaoTxt, "null");

    char corpo[256];
    snprintf(corpo, sizeof(corpo),
             "{\"robot_id\":\"%s\",\"session_id\":%s,"
             "\"sensor_left\":%.1f,\"sensor_center\":%.1f,\"sensor_right\":%.1f,"
             "\"motor_left_pwm\":%d,\"motor_right_pwm\":%d,\"state\":\"%s\"}",
             ROBO_ID, sessaoTxt, a.esquerda, a.centro, a.direita,
             a.pwmE, a.pwmD, a.estado);

    postar(http, cliente, "/telemetry", corpo, nullptr);
  }
}

void iniciarTelemetria() {
  // Fila de 1 posicao: sempre guarda so a amostra mais recente.
  filaTelemetria = xQueueCreate(1, sizeof(Amostra));
  xTaskCreatePinnedToCore(tarefaTelemetria, "telemetria", 8192, nullptr, 1, nullptr, 0);
}

#endif

// Chamado a cada comando de motor; envia no maximo a cada T_TELEMETRIA.
void publicarTelemetria(const char* acao, int pwmE, int pwmD) {
#if USAR_WIFI
  static unsigned long ultimo = 0;
  if (millis() - ultimo < T_TELEMETRIA) return;
  ultimo = millis();

  Amostra a;
  a.esquerda = esquerda.cm;
  a.centro = centro.cm;
  a.direita = direita.cm;
  a.pwmE = pwmE;
  a.pwmD = pwmD;

  // "CURVA ESQ" -> "CURVA_ESQ" (formato do contrato da telemetria)
  strncpy(a.estado, acao, sizeof(a.estado) - 1);
  a.estado[sizeof(a.estado) - 1] = '\0';
  for (char* c = a.estado; *c; ++c) {
    if (*c == ' ') *c = '_';
  }

  xQueueOverwrite(filaTelemetria, &a);
#else
  (void)acao;
  (void)pwmE;
  (void)pwmD;
#endif
}

void acionar(Motor &m, int velocidade) {
  int pwm = constrain(int(velocidade * m.ajuste), -255, 255);
  if (pwm == m.aplicado) return;

  ledcWrite(m.pwm, 0);
  digitalWrite(m.in1, pwm >= 0 ? HIGH : LOW);
  digitalWrite(m.in2, pwm <= 0 ? HIGH : LOW);
  ledcWrite(m.pwm, pwm == 0 ? 255 : abs(pwm));
  m.aplicado = pwm;
}

void parar() {
  acionar(esq, 0);
  acionar(dir, 0);
}

void atualizarRumo() {
  unsigned long agora = millis();
  float dt = (agora - tRumo) / 1000.0f;
  tRumo = agora;
  if (dt <= 0.0f || dt > 0.5f) return;

  int e = (esq.aplicado == 256) ? 0 : esq.aplicado;
  int d = (dir.aplicado == 256) ? 0 : dir.aplicado;

  rumo += GRAUS_POR_S * (d - e) / (2.0f * PWM_GIRO) * dt;
  rumo = constrain(rumo, -180.0f, 180.0f);

  if (e >= 0 && d >= 0 && e + d > 0) {
    float desconto = DESCONTO_RUMO * dt;
    if (fabsf(rumo) <= desconto) rumo = 0;
    else rumo -= (rumo > 0) ? desconto : -desconto;
  }
}

int pwmMarcha() {
  int base = (centroJaMedido && centro.semEco < 2) ? PWM_RETA : PWM_SEM_ECO;

  float refLateral = min(esquerda.cm, direita.cm) * 1.25f;
  float refDistancia = min(centro.cm, refLateral);
  float folga = (refDistancia - D_GIRO) / (D_FREIO - D_GIRO);
  folga = constrain(folga, 0.0f, 1.0f);

  return PWM_MIN + int((base - PWM_MIN) * folga);
}

void comandar(int e, int d, const char* acao, unsigned long duracao) {
  atualizarRumo();
  acionar(esq, e);
  acionar(dir, d);

  int pwmE = esq.aplicado;
  int pwmD = dir.aplicado;

  if (duracao > 0) {
    delay(duracao);
    atualizarRumo();
    parar();
  }

  char linha[128];
  snprintf(linha, sizeof(linha),
           "E %5.1f | C %5.1f | D %5.1f | %-12s | PWM %+4d %+4d | R %+4.0f\n",
           esquerda.cm, centro.cm, direita.cm, acao, pwmE, pwmD, rumo);

  Serial.print(linha);
#if USAR_BLUETOOTH
  if (SerialBT.hasClient()) SerialBT.print(linha);
#endif

  publicarTelemetria(acao, pwmE, pwmD);
}

void ler(Sensor &s) {
  digitalWrite(s.trig, LOW);
  delayMicroseconds(3);
  digitalWrite(s.trig, HIGH);
  delayMicroseconds(10);
  digitalWrite(s.trig, LOW);

  unsigned long timeout = (&s == &centro) ? 13000UL : 6000UL;
  unsigned long pulso = pulseIn(s.echo, HIGH, timeout);
  delay(4);

  if (pulso != 0) {
    s.cm = constrain(pulso * 0.01715f, 2.0f, D_LONGE);
    s.semEco = 0;
    if (&s == &centro) centroJaMedido = true;
  } else {
    if (s.semEco < 255) ++s.semEco;
    if (s.semEco >= 3) {
      if (&s == &centro) {
        // Centro sem eco 3 vezes: nada na frente ate ~2 m (espaco aberto).
        s.cm = D_LONGE;
      } else {
        // Lateral sem eco: pode ser parede lisa de lado; sobe aos poucos.
        s.cm = min(s.cm + SOBE_SEM_ECO, D_LONGE);
      }
    }
  }
}

void lerSensores() {
  ler(esquerda);
  ler(direita);
  ler(centro);
}

int escolherLado() {
  bool livreE = esquerda.cm >= D_PASSAGEM && direita.cm >= D_COLADO;
  bool livreD = direita.cm >= D_PASSAGEM && esquerda.cm >= D_COLADO;

  if (livreE && livreD) {
    float diferenca = esquerda.cm - direita.cm;
    if (lado != 0 && fabsf(diferenca) < MARGEM_TROCA) return lado;
    return diferenca >= 0 ? 1 : -1;
  }

  if (livreE) return 1;
  if (livreD) return -1;
  return 0;
}

bool travado() {
  static float ref[3] = {0, 0, 0};
  static unsigned long tRef = 0;

  // So conta sensor com eco de verdade: sem eco a leitura sobe sozinha
  // (SOBE_SEM_ECO) e parecia que o robo estava andando mesmo preso.
  Sensor* sensores[3] = {&esquerda, &centro, &direita};
  float agora[3] = {esquerda.cm, centro.cm, direita.cm};
  bool mudou = false;
  bool algumEco = false;
  for (int i = 0; i < 3; i++) {
    if (sensores[i]->semEco != 0) continue;
    algumEco = true;
    if (fabsf(agora[i] - ref[i]) > VARIA_MIN) mudou = true;
  }
  if (!algumEco) mudou = true;   // nenhum eco: nao da para saber, nao conta como preso

  int e = (esq.aplicado == 256) ? 0 : esq.aplicado;
  int d = (dir.aplicado == 256) ? 0 : dir.aplicado;
  bool andando = (e != 0 || d != 0);

  bool perto = (centro.cm < D_DESVIO) || (centro.semEco >= 2) ||
               (esquerda.cm < D_LATERAL) || (direita.cm < D_LATERAL) ||
               desviando || procurando;

  if (mudou || !andando || !perto) {
    for (int i = 0; i < 3; i++) ref[i] = agora[i];
    tRef = millis();
    return false;
  }

  if (millis() - tRef >= T_TRAVADO) {
    tRef = millis();
    return true;
  }
  return false;
}

void procurarSaida(int preferido) {
  if (!procurando) {
    procurando = true;
    trocas = 0;
    if (preferido == 0) {
      preferido = (lado != 0) ? lado : ((esquerda.cm >= direita.cm) ? 1 : -1);
    }
    // Ja virou bastante para esse lado: comeca pelo outro.
    // (na curva em S a pista volta para o lado contrario; tambem evita contramao)
    if (rumo * preferido >= RUMO_PREFERE) {
      preferido = -preferido;
    }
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
  if (lado == 1) {
    comandar(-PWM_GIRO, PWM_GIRO, "PROCURA ESQ");
  } else {
    comandar(PWM_GIRO, -PWM_GIRO, "PROCURA DIR");
  }
}

void decidir() {
  // Muito tempo sem andar de verdade: re longa e gira de volta para a pista.
  if (millis() - tProgresso > T_SEM_PROGRESSO) {
    tProgresso = millis();
    procurando = false;
    desviando = false;
    recuouPorProximidade = false;
    comandar(-PWM_RE, -PWM_RE, "ESCAPE RE", T_RE_ESCAPE);
    lerSensores();
    procurarSaida(rumo > 0 ? -1 : 1);
    return;
  }

  if (centro.cm >= D_GIRO && centro.semEco == 0) {
    recuouPorProximidade = false;
  }

  if (((centro.semEco == 0 && centro.cm < D_RE) ||
       (centro.semEco >= 2 && centro.cm < D_GIRO)) && !recuouPorProximidade) {
    recuouPorProximidade = true;
    int pref = escolherLado();
    procurando = false;
    comandar(-PWM_RE, -PWM_RE, "RE FRENTE", T_RE);
    lerSensores();
    procurarSaida(pref);
    return;
  }

  if (travado()) {
    // Travou de novo logo em seguida: re cada vez maior e troca o lado do giro.
    if (millis() - tUltimaTrava < 4000) ++travas;
    else travas = 1;
    tUltimaTrava = millis();

    int novo;
    if (travas == 1) novo = (lado != 0) ? -lado : (esquerda.cm >= direita.cm ? 1 : -1);
    else novo = -ladoTrava;
    ladoTrava = novo;

    procurando = false;
    desviando = false;
    recuouPorProximidade = false;
    comandar(-PWM_RE, -PWM_RE, "DESTRAVA RE", T_RE_TRAVADO * min((int)travas, 3));
    lerSensores();
    procurarSaida(novo);
    return;
  }

  if (procurando) {
    // Exige espaco lateral minimo para nao encerrar a procura apontando contra o sentido.
    bool achou = centro.cm >= D_ACHOU &&
                 esquerda.cm >= D_COLADO + 2 &&
                 direita.cm >= D_COLADO + 2 &&
                 (esquerda.cm >= D_PASSAGEM || direita.cm >= D_PASSAGEM);
    if (!achou) {
      procurarSaida(0);
      return;
    }
    procurando = false;
    desviando = true;
    inicioDesvio = millis();
  }

  if (esquerda.cm < D_COLADO || direita.cm < D_COLADO) {
    procurarSaida(esquerda.cm < D_COLADO ? -1 : 1);
    return;
  }

  float limiteFrente = desviando ? D_SAIDA : D_DESVIO;
  bool reta = (centro.cm >= limiteFrente) &&
              (esquerda.cm >= D_LATERAL) &&
              (direita.cm >= D_LATERAL);

  int novoLado = escolherLado();
  // Vao estreito (obstaculo de um lado, parede do outro): nao cabe curva,
  // entao segue reto centralizado enquanto a frente estiver livre.
  bool corredor = (centro.cm >= D_FRENTE_CORREDOR) &&
                  (novoLado == 0) &&
                  (esquerda.cm >= D_CORREDOR) &&
                  (direita.cm >= D_CORREDOR);

  if (reta || corredor) {
    lado = 0;
    desviando = false;

    if (reta && fabsf(esquerda.cm - direita.cm) < ALINHADO) {
      if (millis() - ultimoAlinhado > 300) inicioAlinhado = millis();
      ultimoAlinhado = millis();
      if (millis() - inicioAlinhado >= T_ALINHADO) rumo = 0;
    }

    int pwmBase = pwmMarcha();
    int pwmE = pwmBase;
    int pwmD = pwmBase;

    float pertoE = max(0.0f, D_LATERAL - esquerda.cm);
    float pertoD = max(0.0f, D_LATERAL - direita.cm);
    int correcao = constrain(int((pertoE - pertoD) * 4.0f), -55, 55);
    if (correcao > 0) pwmD = max(PWM_MIN, pwmD - correcao);
    else pwmE = max(PWM_MIN, pwmE + correcao);

    tProgresso = millis();
    comandar(pwmE, pwmD, reta ? "RETO" : "CORREDOR");
    return;
  }

  if (!desviando) {
    desviando = true;
    inicioDesvio = millis();
  }

  bool ladoAindaLivre = (lado == 1 && esquerda.cm >= D_LATERAL) ||
                        (lado == -1 && direita.cm >= D_LATERAL);
  int ladoDesvio = ladoAindaLivre ? lado : novoLado;
  if (ladoDesvio == 0) {
    ladoDesvio = (esquerda.cm >= direita.cm) ? 1 : -1;
  }
  lado = ladoDesvio;

  bool giroForte = (centro.cm < D_GIRO) ||
                   (centro.cm < D_DESVIO && (millis() - inicioDesvio >= T_CURVA));

  if (giroForte) {
    procurarSaida(lado);
    return;
  }

  int fora = pwmMarcha();
  int dentro = PWM_DENTRO * fora / PWM_RETA;
  tProgresso = millis();

  if (lado == 1) {
    comandar(dentro, fora, "CURVA ESQ");
  } else {
    comandar(fora, dentro, "CURVA DIR");
  }
}

void setup() {
  Serial.begin(115200);
  pinMode(STBY, OUTPUT);
  digitalWrite(STBY, LOW);

  Motor* motores[] = {&esq, &dir};
  for (Motor* m : motores) {
    pinMode(m->in1, OUTPUT);
    pinMode(m->in2, OUTPUT);
    ledcAttach(m->pwm, 20000, 8);
  }

  parar();
  digitalWrite(STBY, HIGH);

  Sensor* sensores[] = {&esquerda, &centro, &direita};
  for (Sensor* s : sensores) {
    pinMode(s->trig, OUTPUT);
    digitalWrite(s->trig, LOW);
    pinMode(s->echo, INPUT);
  }

#if USAR_BLUETOOTH
  SerialBT.begin("DOORS-ROBO");
#endif

#if USAR_WIFI
  iniciarTelemetria();
#endif

  delay(2500);

  if (MODO_TESTE == 1) {
    comandar(-PWM_GIRO, PWM_GIRO, "TESTE GIRO", 500);
    while (true) delay(1000);
  }

  tRumo = millis();
  tProgresso = millis();
}

void loop() {
  lerSensores();
  decidir();
}