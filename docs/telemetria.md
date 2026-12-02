# Contrato da telemetria

O ESP32 envia `POST /telemetry` com este JSON:

```json
{
  "robot_id": "ROBO-01",
  "session_id": 12,
  "sensor_left": 80.0,
  "sensor_center": 35.0,
  "sensor_right": 72.0,
  "motor_left_pwm": 140,
  "motor_right_pwm": 169,
  "state": "CURVA_ESQ"
}
```

| Campo | Tipo | Regra |
|---|---|---|
| `robot_id` | texto | Precisa existir na tabela `robots` |
| `session_id` | inteiro ou `null` | Sessão de teste aberta, se houver |
| `sensor_*` | número | 0 a 400 cm (o firmware envia no máximo 120 = livre) |
| `motor_*_pwm` | inteiro | −255 a 255 (negativo = ré) |
| `state` | texto | Um dos estados abaixo |

| Estado | Significado |
|---|---|
| `RETO` | Caminho livre, andando reto e se centralizando |
| `CORREDOR` | Vão estreito, segue reto pelo meio |
| `CURVA_ESQ` / `CURVA_DIR` | Desviando por PWM diferencial |
| `PROCURA_ESQ` / `PROCURA_DIR` | Girando no lugar até a frente abrir |
| `RE_FRENTE` | Ré por obstáculo colado à frente |
| `RE_BUSCA` | Ré depois de procurar dos dois lados sem achar saída |
| `DESTRAVA_RE` | Ré porque ficou preso (motor ligado e leituras paradas) |
| `ESCAPE_RE` | Ré longa depois de 3,5 s sem conseguir andar |
| `TESTE_GIRO` | Modo de calibração do giro |
| `INICIANDO` | Reservado para o início da corrida |

Ao conectar, o ESP32 abre uma sessão com `POST /sessions` e usa o `id` devolvido em todas as leituras daquela corrida. Envia no máximo uma leitura a cada 300 ms.

Respostas: **201** gravado · **422** dados fora das regras (o ESP32 só envia a próxima leitura).

O Wi-Fi nunca bloqueia a navegação: se a rede cair, o robô continua andando e só a telemetria para.
