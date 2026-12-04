# DOORS · Robô autônomo desviador de obstáculos

Veículo autônomo que percorre sozinho uma pista com obstáculos, sem controle manual. Três sensores ultrassônicos medem a distância à frente e nas laterais; um ESP32 decide o caminho e controla os dois motores por uma ponte H, curvando pela diferença de velocidade entre as rodas. Enquanto anda, o robô envia telemetria por Wi-Fi para uma API em FastAPI, um banco no Supabase e um painel web ao vivo.

Projeto Integrador de Engenharia da Computação do Centro Universitário Senac, disciplina Fundamentos Tecnológicos II, 2º semestre de 2026.

| | |
|---|---|
| **Site do projeto** | https://robo-desviador-de-obstaculos-doors.vercel.app |
| **Painel ao vivo** | https://robo-desviador-de-obstaculos-doors.vercel.app/dashboard.html |
| **Pitch no YouTube** | https://www.youtube.com/watch?v=mg1YTCoxSbE |
| **Caderno de projeto** | [`dashboard/assets/doc/caderno-de-projeto-doors.pdf`](dashboard/assets/doc/caderno-de-projeto-doors.pdf) |

<p align="center">
  <img src="dashboard/assets/img/modelo-3d.webp" alt="Modelo 3D do robô DOORS no SolidWorks" width="720">
</p>

## Sumário

- [Objetivo e requisitos](#objetivo-e-requisitos)
- [Como o robô decide](#como-o-robô-decide)
- [Arquitetura](#arquitetura)
- [Estrutura do repositório](#estrutura-do-repositório)
- [Hardware](#hardware)
- [Firmware](#firmware)
- [Telemetria: API e banco de dados](#telemetria-api-e-banco-de-dados)
- [Site e painel](#site-e-painel)
- [Rodando tudo no Codespace](#rodando-tudo-no-codespace)
- [Testes e resultados](#testes-e-resultados)
- [Problemas encontrados e soluções](#problemas-encontrados-e-soluções)
- [Cronograma](#cronograma)
- [Equipe](#equipe)
- [Licença](#licença)

## Objetivo e requisitos

Projetar, construir e programar um veículo que percorra sozinho uma pista com obstáculos, no menor tempo possível e sem controle manual.

| Requisito | Descrição |
|---|---|
| RF1 | Andar sozinho depois de ligado, sem depender de Wi-Fi, servidor ou controle |
| RF2 | Detectar obstáculos à frente e nas laterais com 3 sensores HC-SR04 |
| RF3 | Desviar sem parar os motores, escolhendo o lado mais livre |
| RF4 | Sair de situações de travamento sem ajuda (ré e nova tentativa) |
| RF5 | Enviar telemetria por Wi-Fi para o banco e o painel |

**Restrições:** orçamento de cerca de R$ 250, entrega em 05/12/2026, sem servo, sem encoder e sem IA na navegação.

## Como o robô decide

Os três sensores ficam na frente do chassi: o do centro aponta reto e os laterais ficam a 45°. Em 20°, os laterais pegavam a parede de raspão e a leitura pulava de 15 para 150 cm; a 45° a leitura ficou estável.

A cada ciclo o firmware lê os sensores, compara as distâncias com limites fixos e escolhe **uma** ação, sempre testando nesta ordem:

| Prioridade | Situação | Ação (estado) |
|---|---|---|
| 1 | Há 3,5 s sem avançar | Ré longa e giro de volta para a pista (`ESCAPE_RE`) |
| 2 | Frente a menos de 18 cm | Ré curta e procura o lado mais aberto (`RE_FRENTE`) |
| 3 | Motores ligados e leituras paradas por 650 ms | Preso: ré cada vez maior e troca de lado (`DESTRAVA_RE`) |
| 4 | Lateral a menos de 11 cm | Gira para o lado oposto (`PROCURA_ESQ` / `PROCURA_DIR`) |
| 5 | Frente livre | Segue reto e se centraliza entre as paredes (`RETO`); num vão estreito, segue pelo meio (`CORREDOR`) |
| 6 | Obstáculo à frente | Curva para o lado mais livre com PWM diferente em cada roda (`CURVA_ESQ` / `CURVA_DIR`); se muito perto, gira no lugar |

**Distâncias do sensor central:**

| Distância | O que acontece |
|---|---|
| 120 cm ou mais | Caminho livre |
| 90 cm | Começa a frear aos poucos (PWM de 255 até 175) |
| 58 cm | Começa a desviar |
| 29 cm | Gira no lugar |
| 18 cm | Dá ré |

**Contra a contramão:** o firmware estima quanto já girou pela diferença de PWM entre as rodas e nunca passa de 75° para o mesmo lado. Se já virou 40° para um lado, a próxima busca começa pelo outro, o que resolve as curvas em S.

Todos os valores, com o motivo de cada um, estão em [`firmware/README.md`](firmware/README.md).

## Arquitetura

```
┌──────────── ESP32 ────────────┐
│ Núcleo 1: navegação           │
│   lê sensores → decide → PWM  │
│ Núcleo 0: telemetria          │──Wi-Fi, JSON a cada 300 ms──▶ FastAPI ──▶ Supabase (PostgreSQL)
└───────────────────────────────┘                                  │
                                                                   ▼
                                               Site + painel (ao vivo, demonstração, reprodução)
```

A navegação roda inteira no ESP32 e nunca espera pela rede. Se o Wi-Fi cair, o robô continua andando e só o painel para de atualizar.

## Estrutura do repositório

| Pasta | Conteúdo |
|---|---|
| [`firmware/`](firmware) | Código C++ do ESP32 (`doors_navegacao/`) e configuração do Wi-Fi |
| [`backend/`](backend) | API FastAPI que recebe e serve a telemetria, e scripts de simulação |
| [`database/`](database) | Esquema do banco (`schema.sql`) para o Supabase |
| [`dashboard/`](dashboard) | Site do projeto e painel: HTML, CSS e JavaScript sem build |
| [`analysis/`](analysis) | Análise das sessões de teste em Python |
| [`docs/`](docs) | Contrato da telemetria |

## Hardware

<p align="center">
  <img src="dashboard/assets/img/arquitetura.webp" alt="Diagrama de ligações do robô DOORS" width="720">
</p>

| Componente | Qtd | Função | Preço |
|---|---|---|---|
| ESP32 WROOM-32 DevKit | 1 | Lógica, leitura dos sensores e Wi-Fi | R$ 30,00 |
| Sensor ultrassônico HC-SR04 | 3 | Distância à frente e nas laterais | R$ 21,00 |
| Ponte H TB6612FNG | 1 | Sentido e velocidade dos motores | R$ 15,00 |
| Motor N20 6 V, 500 rpm | 2 | Tração diferencial | R$ 36,00 |
| Rodas 44 mm + roda boba | 2 + 1 | Tração e apoio | R$ 3,00 |
| Célula Li-ion 18650 (2S) | 2 | 7,4 V nominal, 8,4 V carregada | R$ 20,00 |
| Step-down LM2596 | 1 | 5,0 V para o ESP32 e os sensores | R$ 8,00 |
| Resistor 1 kΩ | 9 | Divisores do ECHO (1 kΩ + 2 kΩ) | R$ 4,50 |
| Protoboards e jumpers | 2 + kit | Ligações sem solda | R$ 22,00 |
| Chassi MDF 3 mm e suportes de acrílico | 1 | Base de 210 × 140 mm, cortada a laser | R$ 8,50 |

| Custo | Valor |
|---|---|
| Componentes eletrônicos e mecânicos | R$ 185 |
| Impressão do caderno e do banner | R$ 45 |
| Reserva para imprevistos e reposição | R$ 30 |
| **Total estimado** | **R$ 260** |

**Pinos do ESP32**

| Ligação | GPIO |
|---|---|
| Motor A (esquerdo): AIN1, AIN2, PWMA | 25, 26, 27 |
| Motor B (direito): BIN1, BIN2, PWMB | 32, 33, 14 |
| STBY da ponte H | 13 |
| Sensor centro: TRIG, ECHO | 18, 19 |
| Sensor esquerdo: TRIG, ECHO | 21, 22 |
| Sensor direito: TRIG, ECHO | 23, 34 |

O ECHO de cada HC-SR04 sai em 5 V e passa por um divisor (1 kΩ em cima, 2 kΩ embaixo) para chegar a cerca de 3,3 V no ESP32. Todos os GNDs são comuns.

## Firmware

Arquivo principal: [`firmware/doors_navegacao/doors_navegacao.ino`](firmware/doors_navegacao/doors_navegacao.ino).

1. Instale o [Arduino IDE](https://www.arduino.cc/en/software) e o pacote **esp32 by Espressif** (versão 3.x).
2. Abra `firmware/doors_navegacao/doors_navegacao.ino`.
3. Escolha a placa **ESP32 Dev Module** e a porta COM.
4. Ajuste as opções no topo do arquivo:

   | Opção | Valor | Efeito |
   |---|---|---|
   | `MODO_TESTE` | `0` | Corrida normal |
   | | `1` | Gira no lugar por 0,5 s, para calibrar `GRAUS_POR_S` |
   | `USAR_WIFI` | `1` | Envia telemetria (precisa do `segredos.h`) |
   | | `0` | Só navegação, sem rede |
   | `USAR_BLUETOOTH` | `1` | Log pelo Bluetooth `DOORS-ROBO` (com Wi-Fi junto, use a partição "Huge APP") |

5. Para a telemetria, copie `segredos.exemplo.h` para `segredos.h` na mesma pasta e preencha:

   ```cpp
   #define WIFI_SSID   "nome-da-rede"      // rede 2.4 GHz
   #define WIFI_SENHA  "senha-da-rede"
   #define API_URL     "https://SEU-CODESPACE-8000.app.github.dev"   // sem barra no final
   #define ROBO_ID     "ROBO-01"
   ```

   O `segredos.h` está no `.gitignore` e nunca vai para o GitHub.

6. Grave com a bateria **desligada**, depois ligue a bateria.
7. No Monitor Serial (115200) aparece uma linha por decisão:

   ```
   E  34.2 | C  61.0 | D 120.0 | CURVA ESQ    | PWM +175 +235 | R  +12
   ```

Pinos, calibração e o histórico de problemas resolvidos estão em [`firmware/README.md`](firmware/README.md).

## Telemetria: API e banco de dados

A cada 300 ms o robô envia um JSON como este (contrato completo em [`docs/telemetria.md`](docs/telemetria.md)):

```json
{
  "robot_id": "ROBO-01",
  "session_id": 12,
  "sensor_left": 34.2,
  "sensor_center": 61.0,
  "sensor_right": 120.0,
  "motor_left_pwm": 175,
  "motor_right_pwm": 235,
  "state": "CURVA_ESQ"
}
```

Ao ligar, o robô abre uma sessão (`POST /sessions`) e manda todas as leituras com o id dela.

**Banco (Supabase):**

1. Crie um projeto no [Supabase](https://supabase.com).
2. No **SQL Editor**, rode o conteúdo de [`database/schema.sql`](database/schema.sql). Ele cria `robots`, `sessions`, `telemetry` e `events` e cadastra o `ROBO-01`.
3. Em **Connect → Direct → Session pooler**, copie a URI de conexão e troque `[YOUR-PASSWORD]` pela senha do banco.

**API (FastAPI):**

```bash
cd backend
python -m venv .venv
source .venv/bin/activate          # no Windows: .venv\Scripts\activate
pip install -r requirements.txt
cp .env.example .env               # cole a URI em DATABASE_URL
uvicorn app.main:app --host 0.0.0.0 --port 8000
```

A documentação interativa fica em `/docs`. Principais rotas:

| Método | Rota | Uso |
|---|---|---|
| GET | `/health` | Teste de vida |
| POST | `/telemetry` | Recebe uma leitura do robô |
| GET | `/robots/{id}/latest` | Última leitura e há quantos segundos chegou |
| GET | `/robots/{id}/telemetry` | Leituras novas (`?after_id=`), usada pelos gráficos |
| POST | `/sessions` | Abre uma sessão de teste |
| GET | `/sessions` | Lista sessões com duração e manobras de ré |
| GET | `/sessions/{id}/telemetry` | Todas as leituras de uma sessão |

Lista completa em [`backend/README.md`](backend/README.md). A API também serve a pasta `dashboard/` na raiz, então o site abre no mesmo endereço da API.

**Sem o robô:** dois scripts mandam dados de teste para a API.

```bash
node backend/scripts/simular_pista.js https://ENDERECO-DA-API 300   # robô simulado na pista, com a lógica do firmware
python backend/scripts/simular_robo.py https://ENDERECO-DA-API      # leituras aleatórias
```

As sessões desses scripts aparecem como "Simulação". Para apagar antes de uma apresentação: `delete from sessions where test_type = 'livre';` no SQL Editor.

## Site e painel

HTML, CSS e JavaScript puros, sem build. Detalhes em [`dashboard/README.md`](dashboard/README.md).

**Página inicial:** abre com o robô andando numa pista dentro do navegador. A simulação ([`sim.js`](dashboard/assets/sim.js)) é a função de decisão do firmware traduzida linha a linha para JavaScript; o que é simulado é o mundo (eco dos sensores e movimento das rodas). Clicar na pista põe ou tira obstáculos. A página traz como o robô decide, o pitch, a construção do modelo 3D até a pista, hardware e custos, problemas e soluções, cronograma, caderno de projeto e equipe. Tem tema claro e escuro.

**Painel:** três fontes de dados alimentam os mesmos cartões.

| Fonte | De onde vêm os dados |
|---|---|
| Ao vivo | API, a cada 1 s |
| Demonstração | Robô simulado no navegador, sem API e sem robô |
| Reprodução | Uma sessão gravada, com tocar/pausar, velocidade de 0,5× a 4× e barra de tempo |

Cartões: decisão atual, vista de cima com os três feixes, PWM dos motores, gráficos de distância e PWM do último minuto, sequência colorida de decisões, tempo em cada tipo de decisão, resumo da corrida, registro de decisões e histórico de sessões com download em CSV.

O endereço da API fica em [`dashboard/assets/config.js`](dashboard/assets/config.js) e também pode ser trocado no botão **Conexão** do painel.

**Publicação:** o site está no **Vercel**, importando este repositório com **Root Directory = `dashboard`** e preset **Other**. Cada `git push` atualiza o site. Os dados ao vivo vêm da API no Codespace.

## Rodando tudo no Codespace

1. Abra o Codespace do repositório.
2. Crie `backend/.env` com `DATABASE_URL=<URI do Session pooler>`.
3. Suba a API:

   ```bash
   cd backend && source .venv/bin/activate
   uvicorn app.main:app --host 0.0.0.0 --port 8000
   ```

4. Na aba **Ports**, deixe a porta **8000** como **Public**.
5. Use esse endereço (`https://...-8000.app.github.dev`) no `API_URL` do `segredos.h` e do `config.js`.

O Codespace desliga depois de 30 minutos parado. Antes de uma apresentação, abra-o e confira o `/health`.

## Testes e resultados

| Teste | O que medimos | Meta |
|---|---|---|
| Reta | Velocidade e diferença entre motores | Andar reto sem puxar |
| Obstáculo | Distância de detecção e tempo de desvio | Acerto de desvio ≥ 90% |
| Curvas | PWM de curva e distâncias de decisão | Sem raspar nas barreiras |
| Pista | Tempo total, colisões e erros | Menos tempo a cada rodada |
| Sensores | Leitura comparada com régua | Erro de até ±2 cm |

Ensaio geral em 28/11/2026 e apresentação final em 05/12/2026.

## Problemas encontrados e soluções

| Problema | Causa | Solução |
|---|---|---|
| Laterais pulavam de 15 para 150 cm | Sensores a 20° pegavam a parede de raspão | Laterais a 45° |
| Sensores se atrapalhavam | Eco de um lido pelo outro | Disparos em sequência, com intervalo |
| Robô "dançava" em área aberta | Sem eco no centro era tratado como dúvida | 3 leituras sem eco = caminho livre |
| Ficava preso sem dar ré | Leituras sem eco subiam e pareciam movimento | Travamento só usa sensores com eco real |
| Voltava na contramão em curvas em S | Giro sem limite | Limite de 75° por lado e busca pelo lado contrário |
| ECHO instável | Divisor 1 kΩ + 1 kΩ deixava 2,5 V | Divisor 1 kΩ + 2 kΩ |
| Motor não girava | STBY da ponte H em nível baixo | STBY em HIGH |
| Nenhum sensor respondia | Teste só pela USB, step-down sem bateria | Bateria ligada e GND comum |
| Step-down queimado | Defeito e peça errada na embalagem | Troca coberta pela reserva do orçamento |

## Cronograma

| Etapa | Período | Entregas |
|---|---|---|
| Planejar | 15/08 a 14/09 | Pesquisa técnica, arquitetura, requisitos, cotação e compra |
| Montar | 15/09 a 22/09 | Chassi em MDF, motores, rodas e suportes dos sensores |
| Integrar | 23/09 a 30/09 | Alimentação, ponte H e sensores, com testes de cada parte |
| Programar | 01/10 a 28/10 | Firmware, API, banco, site e painel |
| Validar | 29/10 a 05/12 | Testes na pista, calibração, ensaio geral (28/11) e caderno |

## Equipe

| Integrante | Função | Responsabilidades |
|---|---|---|
| Amon Borges | Montagem e soldagem | Chassi, fixação dos motores, fiação e testes elétricos |
| Matheus Quaresma | Programação e design | Firmware do ESP32, API, banco de dados, site, painel e carenagem |
| Mauricio Martins | Documentação e design | Caderno de projeto, pesquisa, slides, carenagem impressa em 3D e registro das etapas |
| Felipe Ferreira | Documentação e design | Modelagem 3D do chassi e da carenagem, slides, pitch, identidade visual e banner |

Software, site e repositório por **Matheus Quaresma**: [GitHub](https://github.com/amquaresma) · [LinkedIn](https://www.linkedin.com/in/matheus-quaresma-/)

Com apoio do Centro Universitário Senac, dos professores da disciplina e dos laboratórios da instituição.

## Licença

Código sob licença [MIT](LICENSE). A fonte Archivo usada no site é distribuída sob a [SIL Open Font License](dashboard/assets/fonts/OFL.txt).
