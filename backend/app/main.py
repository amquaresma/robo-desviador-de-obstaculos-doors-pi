from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from .db import fetch_all, fetch_one, pool
from .schemas import EventIn, SessionFinish, SessionIn, TelemetryIn


@asynccontextmanager
async def lifespan(_: FastAPI):
    pool.open()
    yield
    pool.close()


app = FastAPI(title="DOORS API", version="0.1.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


# ---------------------------------------------------------------------------
# Saude
# ---------------------------------------------------------------------------

@app.get("/health")
def health():
    return {"status": "ok"}


# ---------------------------------------------------------------------------
# Telemetria (ESP32 -> API)
# ---------------------------------------------------------------------------

@app.post("/telemetry", status_code=201)
def post_telemetry(t: TelemetryIn):
    row = fetch_one(
        """
        insert into telemetry (session_id, robot_id, sensor_left, sensor_center,
                               sensor_right, motor_left_pwm, motor_right_pwm, robot_state)
        values (%s, %s, %s, %s, %s, %s, %s, %s)
        returning id, ts
        """,
        (t.session_id, t.robot_id, t.sensor_left, t.sensor_center, t.sensor_right,
         t.motor_left_pwm, t.motor_right_pwm, t.state),
    )
    fetch_one("update robots set status = 'online' where id = %s returning id", (t.robot_id,))
    return row


# ---------------------------------------------------------------------------
# Robos
# ---------------------------------------------------------------------------

@app.get("/robots")
def list_robots():
    return fetch_all("select * from robots order by id")


@app.get("/robots/{robot_id}")
def get_robot(robot_id: str):
    robot = fetch_one("select * from robots where id = %s", (robot_id,))
    if not robot:
        raise HTTPException(404, "Robo nao encontrado")
    return robot


@app.get("/robots/{robot_id}/latest")
def latest_telemetry(robot_id: str):
    row = fetch_one(
        "select * from telemetry where robot_id = %s order by ts desc limit 1",
        (robot_id,),
    )
    if not row:
        raise HTTPException(404, "Sem telemetria")
    row["age_s"] = (datetime.now(timezone.utc) - row["ts"]).total_seconds()
    return row


@app.get("/robots/{robot_id}/telemetry")
def recent_telemetry(robot_id: str, after_id: int = 0, limit: int = 300):
    """Leituras mais novas que after_id, em ordem de tempo.

    Com after_id=0 devolve as ultimas `limit` leituras. O dashboard usa isso
    para montar os graficos sem perder as amostras entre uma consulta e outra.
    """
    limit = max(1, min(limit, 1000))
    rows = fetch_all(
        """
        select * from (
            select * from telemetry
             where robot_id = %s and id > %s
             order by id desc
             limit %s
        ) t order by id
        """,
        (robot_id, after_id, limit),
    )
    agora = datetime.now(timezone.utc)
    for row in rows:
        row["age_s"] = (agora - row["ts"]).total_seconds()
    return rows


# ---------------------------------------------------------------------------
# Sessoes de teste
# ---------------------------------------------------------------------------

@app.post("/sessions", status_code=201)
def create_session(s: SessionIn):
    return fetch_one(
        """
        insert into sessions (robot_id, description, test_type)
        values (%s, %s, %s)
        returning *
        """,
        (s.robot_id, s.description, s.test_type),
    )


# Duracao: tempo fechado pelo PATCH /finish ou, se a sessao ainda nao foi
# fechada, o tempo ate a ultima leitura. Res: quantas vezes o robo entrou
# em um estado de re (cada entrada conta uma vez, nao cada leitura).
SESSOES_SQL = """
select s.*,
       coalesce(s.total_time_s,
                round(extract(epoch from (r.ultima - s.start_time))::numeric, 1)) as duracao_s,
       coalesce(r.res, 0) as res
  from sessions s
  left join lateral (
        select max(ts) as ultima,
               count(*) filter (where re and not coalesce(anterior_re, false)) as res
          from (select ts,
                       robot_state in ('RE_FRENTE', 'RE_BUSCA', 'DESTRAVA_RE', 'ESCAPE_RE') as re,
                       lag(robot_state in ('RE_FRENTE', 'RE_BUSCA', 'DESTRAVA_RE', 'ESCAPE_RE'))
                           over (order by ts) as anterior_re
                  from telemetry
                 where session_id = s.id) t
       ) r on true
"""


@app.get("/sessions")
def list_sessions(robot_id: str | None = None, limit: int = 20):
    if robot_id:
        return fetch_all(
            SESSOES_SQL + " where s.robot_id = %s order by s.start_time desc limit %s",
            (robot_id, limit),
        )
    return fetch_all(SESSOES_SQL + " order by s.start_time desc limit %s", (limit,))


@app.get("/sessions/{session_id}")
def get_session(session_id: int):
    session = fetch_one("select * from sessions where id = %s", (session_id,))
    if not session:
        raise HTTPException(404, "Sessao nao encontrada")
    return session


@app.patch("/sessions/{session_id}/finish")
def finish_session(session_id: int, f: SessionFinish):
    session = fetch_one(
        """
        update sessions
           set end_time = now(), total_time_s = %s, collisions = %s, errors = %s
         where id = %s
        returning *
        """,
        (f.total_time_s, f.collisions, f.errors, session_id),
    )
    if not session:
        raise HTTPException(404, "Sessao nao encontrada")
    return session


@app.get("/sessions/{session_id}/telemetry")
def session_telemetry(session_id: int):
    return fetch_all(
        "select * from telemetry where session_id = %s order by ts",
        (session_id,),
    )


# ---------------------------------------------------------------------------
# Eventos
# ---------------------------------------------------------------------------

@app.post("/events", status_code=201)
def post_event(e: EventIn):
    return fetch_one(
        """
        insert into events (session_id, robot_id, event_type, description)
        values (%s, %s, %s, %s)
        returning *
        """,
        (e.session_id, e.robot_id, e.event_type, e.description),
    )


# ---------------------------------------------------------------------------
# Site: a propria API serve a pasta dashboard/ na raiz, entao o site e o painel
# ficam no mesmo endereco da API (sem precisar de outro servidor).
# Fica por ultimo para nao esconder as rotas acima.
# ---------------------------------------------------------------------------
SITE = Path(__file__).resolve().parents[2] / "dashboard"
if SITE.is_dir():
    app.mount("/", StaticFiles(directory=SITE, html=True), name="site")
