"""Worker simulado: faz o papel da extensao do Chrome sem o WhatsApp.

Serve para demonstrar e testar o fluxo completo (claim -> state -> result) e para
alimentar o painel quando nao ha WhatsApp Web aberto.

Uso:
    py tools/sim_worker.py                    # 1 job por vez, ritmo real
    py tools/sim_worker.py --speed 6         # 6x mais rapido (bom para demo)
    py tools/sim_worker.py --forever         # nao para quando a fila acaba

Conta padrao: demo@vocalis.app / demo123 (rode `py seed.py` antes).
"""
from __future__ import annotations

import argparse
import base64
import json
import math
import random
import struct
import sys
import time
import urllib.error
import urllib.request

OUTCOMES = (
    ["listened"] * 45 + ["partial"] * 20 + ["answered"] * 10 +
    ["no_answer"] * 12 + ["busy"] * 6 + ["not_on_whatsapp"] * 4 + ["talked"] * 3
)

SAMPLE_RATE = 16000

GREEN, DIM, RED, AMBER, RESET = "\033[92m", "\033[2m", "\033[91m", "\033[93m", "\033[0m"


def pcm_track(seconds: float, base_freq: float, wobble: float) -> dict:
    """Fala sintetica: tom modulado, so para a gravacao existir e ser ouvida."""
    frames = max(1, int(SAMPLE_RATE * max(0.6, seconds)))
    body = bytearray()
    for i in range(frames):
        env = min(1.0, min(i, frames - i) / (SAMPLE_RATE * 0.12))
        freq = base_freq + 40.0 * math.sin(2 * math.pi * wobble * i / SAMPLE_RATE)
        # duas componentes: voz (tom base) + brilho
        value = 9000 * math.sin(2 * math.pi * freq * i / SAMPLE_RATE)
        value += 3200 * math.sin(2 * math.pi * freq * 2.0 * i / SAMPLE_RATE)
        # pequenas pausas de "fala"
        gate = 1.0 if math.sin(2 * math.pi * 1.7 * i / SAMPLE_RATE) > -0.35 else 0.15
        body += struct.pack("<h", int(max(-32000, min(32000, value * env * gate))))
    return {"pcm": base64.b64encode(bytes(body)).decode("ascii"), "offsetMs": 0}


def send_recording(base: str, job_id: int, token: str, seconds: float) -> None:
    payload = {
        "rate": SAMPLE_RATE,
        "capture": "sim",
        "remote": pcm_track(seconds, 210.0, 2.3),
        "local": pcm_track(seconds, 320.0, 1.9),
    }
    call(base, f"/api/internal/worker/jobs/{job_id}/recording", payload, token)


def call(base: str, path: str, body=None, token=None, method=None):
    url = base.rstrip("/") + path
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method or ("POST" if data else "GET"))
    req.add_header("Content-Type", "application/json")
    if token:
        req.add_header("Authorization", f"Bearer {token}")
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            raw = resp.read()
            return resp.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as exc:
        raw = exc.read()
        try:
            payload = json.loads(raw)
        except Exception:
            payload = {"error": raw.decode("utf-8", "replace")[:200]}
        return exc.code, payload


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="http://127.0.0.1:8787")
    ap.add_argument("--email", default="demo@vocalis.app")
    ap.add_argument("--password", default="demo123")
    ap.add_argument("--speed", type=float, default=1.0, help="multiplicador de velocidade")
    ap.add_argument("--forever", action="store_true")
    ap.add_argument("--worker", default="sim-local")
    args = ap.parse_args()

    base = args.base.rstrip("/")
    print(f"{DIM}worker simulado -> {base}{RESET}")

    status, data = call(base, "/api/extension/login", {
        "email": args.email, "password": args.password,
        "install_id": f"sim-{int(time.time())}", "browser": "Simulador", "version": "1.0",
    })
    if status != 200:
        print(f"{RED}login falhou ({status}): {data}{RESET}")
        return
    token, number_id = data["token"], data["number_id"]
    print(f"{GREEN}logado{RESET} como {data['user']['email']}  numero #{number_id}  plano {data['license']['plan']}")

    done = 0
    idle_rounds = 0
    while True:
        status, hb = call(base, "/api/internal/worker/heartbeat", {
            "worker_id": args.worker, "kind": "sim", "version": "1.0", "capacity": 1,
            "numbers": [{"id": number_id, "status": "open", "phone": "5511900000000", "qr": None, "error": None}],
        }, token)
        if status != 200:
            print(f"{RED}heartbeat {status}: {hb}{RESET}")
            time.sleep(3)
            continue

        status, claim = call(base, "/api/internal/worker/claim", {
            "worker_id": args.worker, "number_ids": [number_id],
        }, token)
        if status != 200:
            print(f"{AMBER}claim {status}: {claim}{RESET}")
            time.sleep(2)
            continue

        job = (claim or {}).get("job")
        if not job:
            idle_rounds += 1
            if args.forever or idle_rounds < 6:
                time.sleep(2)
                continue
            print(f"{DIM}fila vazia, encerrando{RESET}")
            break
        idle_rounds = 0

        jid = job["id"]
        contact = job["contact"]
        audio_ms = int((job.get("audio") or {}).get("duration_ms") or 9000)
        ring = int(job.get("ring_ms") or 20000) / 1000 / args.speed
        print(f"\n{GREEN}->{RESET} job #{jid}  {contact['name']}  {contact['phone']}  campanha: {job['campaign']['name']}")

        call(base, f"/api/internal/worker/jobs/{jid}/state", {"phase": "ringing", "tick": True}, token)
        print(f"   {DIM}tocando {ring:.0f}s{RESET}")
        time.sleep(ring)

        outcome = random.choice(OUTCOMES)
        if outcome in ("no_answer", "busy", "not_on_whatsapp"):
            print(f"   {AMBER}{outcome}{RESET}")
            call(base, f"/api/internal/worker/jobs/{jid}/result", {
                "result": outcome, "ring_ms": int(ring * 1000), "listened_ms": 0,
                "audio_ms": 0, "error": None,
            }, token)
            done += 1
            continue

        call(base, f"/api/internal/worker/jobs/{jid}/state", {
            "phase": "answered", "answeredAt": int(time.time() * 1000), "tick": True,
        }, token)
        listen_s = (audio_ms / 1000) if outcome == "listened" else random.uniform(1.5, audio_ms / 1000)
        listen_s = max(0.8, listen_s / args.speed)
        print(f"   {GREEN}atendeu{RESET} {DIM}ouvindo {listen_s:.0f}s{RESET}")
        steps = max(1, int(listen_s / 2))
        for i in range(steps):
            time.sleep(listen_s / steps)
            call(base, f"/api/internal/worker/jobs/{jid}/state", {
                "phase": "audio", "audioMs": audio_ms, "audioPosMs": int(audio_ms * (i + 1) / steps),
                "tick": True,
            }, token)
        print(f"   {GREEN}{outcome}{RESET}")
        if job.get("record"):
            send_recording(base, jid, token, min(6.0, max(1.5, listen_s)))
            print(f"   {DIM}gravacao enviada{RESET}")
        call(base, f"/api/internal/worker/jobs/{jid}/result", {
            "result": outcome,
            "ring_ms": int(ring * 1000),
            "listened_ms": int(listen_s * 1000),
            "audio_ms": audio_ms,
            "chat_id": f"sim-{jid}",
        }, token)
        done += 1

    print(f"\n{GREEN}concluido{RESET} {done} ligacao(oes) simuladas")


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\ninterrompido")
        sys.exit(0)
