"""Simula o robo enviando telemetria para a API.

Serve para testar a API e o dashboard sem o ESP32 ligado.
Usa so a biblioteca padrao do Python.

Uso:
    python backend/scripts/simular_robo.py                       # API local
    python backend/scripts/simular_robo.py https://sua-api.com   # API publicada
"""

import json
import random
import sys
import time
import urllib.request

API_URL = (sys.argv[1] if len(sys.argv) > 1 else "http://localhost:8000").rstrip("/")
ROBO_ID = "ROBO-01"
INTERVALO_S = 0.3


def postar(rota: str, dados: dict) -> dict:
    req = urllib.request.Request(
        API_URL + rota,
        data=json.dumps(dados).encode(),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=5) as resp:
        return json.loads(resp.read() or b"{}")


def proximo_estado(centro: float, esq: float, dir_: float) -> tuple[str, int, int]:
    """Imita a decisao do firmware para os valores lidos."""
    if centro < 18:
        return "RE_FRENTE", -200, -200
    if centro < 29:
        return ("PROCURA_ESQ", -235, 235) if esq >= dir_ else ("PROCURA_DIR", 235, -235)
    if centro < 58:
        return ("CURVA_ESQ", 195, 255) if esq >= dir_ else ("CURVA_DIR", 255, 195)
    if esq < 28 and dir_ < 28:
        return "CORREDOR", 200, 200
    return "RETO", 255, 255


def main() -> None:
    sessao = postar("/sessions", {"robot_id": ROBO_ID, "test_type": "livre",
                                  "description": "simulacao"})
    print(f"Sessao {sessao.get('id')} aberta em {API_URL}. Ctrl+C para parar.")

    centro, esq, dir_ = 100.0, 40.0, 40.0
    while True:
        # Distancias variam aos poucos, como numa pista de verdade
        centro = min(120, max(5, centro + random.uniform(-12, 9)))
        esq = min(120, max(5, esq + random.uniform(-6, 6)))
        dir_ = min(120, max(5, dir_ + random.uniform(-6, 6)))
        if centro < 15:
            centro = random.uniform(60, 120)   # depois da re, a frente abre

        estado, pwm_e, pwm_d = proximo_estado(centro, esq, dir_)
        postar("/telemetry", {
            "robot_id": ROBO_ID,
            "session_id": sessao.get("id"),
            "sensor_left": round(esq, 1),
            "sensor_center": round(centro, 1),
            "sensor_right": round(dir_, 1),
            "motor_left_pwm": pwm_e,
            "motor_right_pwm": pwm_d,
            "state": estado,
        })
        print(f"E {esq:5.1f} | C {centro:5.1f} | D {dir_:5.1f} | {estado}")
        time.sleep(INTERVALO_S)


if __name__ == "__main__":
    main()
