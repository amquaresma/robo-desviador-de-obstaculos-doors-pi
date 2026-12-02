# Firmware (ESP32 · C++)

Placa **ESP32 Dev Module** · pacote **esp32 by Espressif 3.x** · Monitor Serial em **115200**.

| Sketch | Para que serve |
|---|---|
| `doors_navegacao/` | Firmware principal: navegação, destravamento, limite de giro e telemetria Wi-Fi |
| `doors_simples/` | Versão simples só para andar e desviar (útil para testes rápidos) |
| `testes/diagnostico_sensores/` | Mostra se o ECHO de cada sensor sobe e desce |
| `testes/teste_sensores/` | Distância dos 3 sensores com `pulseIn` |
| `testes/teste_motores/` | Gira cada motor para frente e para trás |

No Arduino IDE, cada `.ino` precisa ficar numa pasta com o mesmo nome.

## Pinos

| Sinal | GPIO | | Sensor | TRIG | ECHO | Ângulo |
|---|---|---|---|---|---|---|
| STBY | 13 | | Centro | 18 | 19 | 0° |
| AIN1 / AIN2 / PWMA | 25 / 26 / 27 | | Esquerdo | 21 | 22 | 45° |
| BIN1 / BIN2 / PWMB | 32 / 33 / 14 | | Direito | 23 | 34 | 45° |

- O ECHO passa sempre por um divisor: **1 kΩ** entre ECHO e GPIO, **2 kΩ** entre GPIO e GND (≈ 3,3 V).
- VCC da TB6612 no 3V3 do ESP32; VM no + da bateria; GND comum a todos.
- O GPIO 34 só funciona como entrada.

## Como o firmware decide

O `loop()` repete: **lê os 3 sensores → `decidir()` → comanda os motores**. A `decidir()` testa, em ordem:

| Prioridade | Situação | Ação |
|---|---|---|
| 1 | 3,5 s sem conseguir andar | `ESCAPE_RE`: ré longa e gira de volta para a pista |
| 2 | Frente a menos de 18 cm | `RE_FRENTE`: ré e procura saída |
| 3 | Motor ligado e leituras paradas por 650 ms | `DESTRAVA_RE`: ré (maior a cada travada seguida) e gira para o outro lado |
| 4 | Lateral a menos de 11 cm | Gira para o lado oposto |
| 5 | Frente livre e paredes longe | `RETO`: anda reto se centralizando |
| 5 | Vão estreito com a frente livre | `CORREDOR`: segue reto pelo meio do vão |
| 6 | Obstáculo à frente (menos de 58 cm) | `CURVA_ESQ/DIR`: curva por PWM diferencial para o lado mais livre |
| 6 | Obstáculo perto (menos de 29 cm) | `PROCURA_ESQ/DIR`: gira no lugar até a frente abrir |

O giro no lugar nunca passa de **75°** para cada lado (estimado pelo PWM e pelo tempo), para o robô não virar de costas e voltar na contramão.

## Calibração (topo do `doors_navegacao.ino`)

| Ajuste | Valor | Quando mexer |
|---|---|---|
| `MODO_TESTE 1` + `GRAUS_POR_S` | 420 | Gire 0,5 s, meça o ângulo e use o dobro |
| `D_DESVIO` | 58 cm | Desvia tarde (aumente) ou cedo demais (diminua) |
| `D_FRENTE_CORREDOR` | 30 cm | Vira antes de entrar num vão estreito (diminua) |
| `RUMO_MAX` / `RUMO_PREFERE` | 75° / 40° | Volta na contramão (diminua) |
| `T_TRAVADO` / `T_SEM_PROGRESSO` | 650 ms / 3,5 s | Demora para destravar (diminua) ou dá ré à toa (aumente) |
| `PWM_RETA` / `PWM_MIN` | 255 / 175 | Velocidade máxima e mínima |

## Telemetria Wi-Fi

1. Copie `doors_navegacao/segredos.exemplo.h` para `doors_navegacao/segredos.h`.
2. Preencha o Wi-Fi (rede **2,4 GHz**) e o endereço da API.
3. Deixe `USAR_WIFI 1`. Para usar Wi-Fi e Bluetooth juntos, ligue `USAR_BLUETOOTH 1` e escolha **Tools → Partition Scheme → Huge APP**.

O `segredos.h` está no `.gitignore` e nunca vai para o GitHub. A telemetria roda em outro núcleo do ESP32: se a rede cair, o robô continua andando.

## Problemas já resolvidos

| Sintoma | Causa |
|---|---|
| `ERRO` nos sensores | Divisor 1 kΩ + 1 kΩ (2,5 V) no limite do ESP32 |
| `ECHO NUNCA SUBIU` nos 3 | Bateria desligada: o step-down não alimenta os sensores |
| Motor parado | STBY em LOW |
| Laterais pulando de 15 para 150 cm | Sensores a 20° liam a parede de raspão; passaram para 45° |
| Robô "dançando" em área aberta | Centro sem eco era tratado como "não sei"; agora conta como livre |
| Preso em obstáculo sem dar ré | Leitura sem eco subindo sozinha enganava a detecção de travamento |
