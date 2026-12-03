# Backend (FastAPI)

Recebe a telemetria do ESP32 e serve os dados ao dashboard.

## Rodando localmente

```bash
cd backend
python -m venv .venv
source .venv/bin/activate        # Windows: .venv\Scripts\activate
pip install -r requirements.txt
cp .env.example .env             # preencha DATABASE_URL com a string do Supabase
uvicorn app.main:app --reload
```

Documentação interativa em http://localhost:8000/docs.

Sem o robô ligado, dá para testar a API e o dashboard com dados simulados:

```bash
python backend/scripts/simular_robo.py                 # API local, dados aleatórios
python backend/scripts/simular_robo.py https://...     # API publicada
node backend/scripts/simular_pista.js https://... 300  # robô simulado na pista por 300 s
```

O `simular_pista.js` usa o mesmo simulador do site, com a lógica de decisão do firmware, então os dados se parecem com os do robô de verdade. As duas simulações abrem a sessão como `livre` ("Simulação" no painel); para apagá-las antes de uma apresentação, rode no SQL Editor do Supabase:

```sql
delete from sessions where test_type = 'livre';
```

**Nunca envie o `.env` para o GitHub.** Ele já está no `.gitignore`.

## Rotas

| Método | Rota | Uso |
|---|---|---|
| GET | `/health` | Verifica se a API está no ar |
| POST | `/telemetry` | ESP32 envia uma leitura |
| GET | `/robots` | Lista os robôs |
| GET | `/robots/{id}` | Dados de um robô |
| GET | `/robots/{id}/latest` | Última leitura e idade em segundos |
| GET | `/robots/{id}/telemetry` | Leituras novas (`?after_id=` e `?limit=`), usada pelos gráficos do painel |
| POST | `/sessions` | Abre uma sessão de teste |
| GET | `/sessions` | Lista sessões (`?robot_id=`, `?limit=`) com duração e manobras de ré |
| GET | `/sessions/{id}` | Uma sessão |
| PATCH | `/sessions/{id}/finish` | Fecha a sessão com tempo e colisões |
| GET | `/sessions/{id}/telemetry` | Leituras da sessão |
| POST | `/events` | Registra um evento (estacionou, falha etc.) |

O formato do JSON está em [`docs/telemetria.md`](../docs/telemetria.md).
