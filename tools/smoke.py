"""Smoke test de ponta a ponta do Vocalis Call.

Sobe nada: assume o servidor rodando. Testa o fluxo completo pela API, inclusive
o protocolo do worker (login, heartbeat, claim, state, result) e as agregacoes.

Uso:
    py tools/smoke.py                 # http://127.0.0.1:8787
    py tools/smoke.py http://127.0.0.1:9000
"""
from __future__ import annotations

import json
import random
import sys
import time
import urllib.error
import urllib.request

BASE = (sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8787").rstrip("/")
G, R, Y, D, X = "\033[92m", "\033[91m", "\033[93m", "\033[2m", "\033[0m"

ok_count = 0
fail_count = 0


def call(path, body=None, token=None, method=None, raw=False):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method or ("POST" if data else "GET"))
    req.add_header("Content-Type", "application/json")
    if token:
        req.add_header("Authorization", f"Bearer {token}")
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            payload = resp.read()
            if raw:
                return resp.status, payload
            return resp.status, (json.loads(payload) if payload else None)
    except urllib.error.HTTPError as exc:
        body = exc.read()
        try:
            return exc.code, json.loads(body)
        except Exception:
            return exc.code, {"raw": body.decode("utf-8", "replace")[:300]}


def check(name, condition, detail=""):
    global ok_count, fail_count
    if condition:
        ok_count += 1
        print(f"  {G}ok{X}   {name}")
    else:
        fail_count += 1
        print(f"  {R}FAIL{X} {name}  {D}{detail}{X}")


def main():
    suffix = str(random.randint(1000, 9999))
    email = f"smoke{suffix}@vocalis.app"
    password = "smoke123"

    print(f"{D}alvo: {BASE}{X}\n")

    # ---------------------------------------------------------------- auth
    st, d = call("/api/auth/register", {"name": "Smoke Test", "email": email, "password": password})
    check("registro cria conta", st == 200 and d.get("token"), f"{st} {d}")
    token = (d or {}).get("token")

    st, d = call("/api/auth/login", {"email": email, "password": password})
    check("login devolve token", st == 200 and d.get("token"), f"{st} {d}")
    token = (d or {}).get("token") or token

    st, d = call("/api/auth/login", {"email": email, "password": "errada"})
    check("senha errada -> 401", st == 401, f"{st} {d}")

    st, d = call("/api/auth/me", token=token)
    check("me devolve usuario e uso", st == 200 and d.get("user", {}).get("email") == email, f"{st} {d}")

    # ---------------------------------------------------------------- numeros
    st, d = call("/api/app/numbers", {"label": "Smoke"}, token)
    check("cria numero", st == 200 and d.get("number"), f"{st} {d}")
    number_id = (d.get("number") or {}).get("id")

    st, d = call(f"/api/app/numbers/{number_id}/action", {"action": "connect"}, token)
    check("acao connect aceita", st == 200, f"{st} {d}")

    # ---------------------------------------------------------------- contatos
    st, d = call("/api/app/lists", {"name": "Smoke Lista"}, token)
    check("cria lista", st == 200 and d.get("list"), f"{st} {d}")
    list_id = (d.get("list") or {}).get("id")

    csv = "nome;telefone;plano;cidade\n"
    for i in range(6):
        csv += f"Contato {i};1198765{4000+i};ouro;Sao Paulo\n"
    csv += "Sem Telefone;;;\n"

    st, d = call("/api/app/contacts/import", {"csv": csv, "list_name": "Smoke Lista"}, token)
    check("importa CSV", st == 200 and d.get("imported") == 6, f"{st} {d}")

    st, d = call(f"/api/app/contacts?list_id={list_id}", token=token)
    check("lista contatos", st == 200 and len(d.get("contacts") or []) >= 1, f"{st} {d}")

    # ---------------------------------------------------------------- audios
    st, d = call("/api/app/audios/tts", {"name": "Smoke audio", "text": "Oi {nome}, teste.", "provider": "offline", "voice": "nova"}, token)
    check("gera audio (offline)", st == 200 and d.get("audio"), f"{st} {d}")
    audio = (d or {}).get("audio") or {}

    st, body = call(f"/api/app/audios/{audio.get('id')}/file?token={token}", raw=True)
    check("serve arquivo de audio", st == 200 and len(body) > 1000, f"{st} {len(body or b'')} bytes")

    # ---------------------------------------------------------------- campanha
    st, d = call("/api/app/campaigns", {
        "name": "Smoke campanha", "kind": "audio", "list_id": list_id, "audio_id": audio.get("id"),
        "number_id": number_id, "ring_ms": 20000, "interval_min": 5, "interval_max": 10,
        "window_start": "00:00", "window_end": "23:59", "days": [1, 2, 3, 4, 5, 6, 7],
        "daily_cap": 0, "retry_no_answer": 1,
        "post_rules": {"listened": "Oi {nome}, obrigado!", "no_answer": "Oi {nome}, tentei ligar."},
    }, token)
    check("cria campanha", st == 200 and d.get("campaign"), f"{st} {d}")
    campaign = (d or {}).get("campaign") or {}
    cid = campaign.get("id")

    st, d = call(f"/api/app/campaigns/{cid}/start", {}, token)
    check("inicia campanha (materializa jobs)", st == 200, f"{st} {d}")

    st, d = call(f"/api/app/campaigns/{cid}", token=token)
    jobs = (d or {}).get("jobs") or []
    check("campanha tem 6 jobs", len(jobs) == 6, f"{len(jobs)} jobs")
    queued = [j for j in jobs if j.get("status") in ("queued", "running")]
    check("jobs na fila", len(queued) >= 1, f"{len(queued)} na fila")

    # ---------------------------------------------------------------- worker
    st, d = call("/api/extension/login", {"email": email, "password": password, "install_id": "smoke", "browser": "Smoke", "version": "1.0"})
    check("worker faz login", st == 200 and d.get("token") and d.get("number_id"), f"{st} {d}")
    wtoken = (d or {}).get("token")
    wid = (d or {}).get("number_id") or number_id

    st, d = call("/api/internal/worker/heartbeat", {
        "worker_id": "smoke", "kind": "sim", "version": "1.0", "capacity": 1,
        "numbers": [{"id": wid, "status": "open", "phone": "5511999999999", "qr": None, "error": None}],
    }, wtoken)
    check("heartbeat ok", st == 200, f"{st} {d}")

    st, d = call("/api/internal/worker/claim", {"worker_id": "smoke", "number_ids": [wid]}, wtoken)
    job = (d or {}).get("job")
    check("claim entrega job", st == 200 and job and job.get("contact", {}).get("phone"), f"{st} {d}")

    if job:
        jid = job["id"]
        st, d = call(f"/api/internal/worker/jobs/{jid}/state", {"phase": "ringing", "tick": True}, wtoken)
        check("state ringing", st == 200 and d.get("hangup") is not None, f"{st} {d}")
        st, d = call(f"/api/internal/worker/jobs/{jid}/state", {"phase": "answered", "answeredAt": int(time.time() * 1000)}, wtoken)
        check("state answered", st == 200, f"{st} {d}")
        st, d = call(f"/api/internal/worker/jobs/{jid}/result", {
            "result": "listened", "ring_ms": 9000, "listened_ms": 8500, "audio_ms": 9000, "chat_id": "smoke-1",
        }, wtoken)
        check("result gravado", st == 200, f"{st} {d}")

        st, d = call(f"/api/app/campaigns/{cid}", token=token)
        done = [j for j in ((d or {}).get("jobs") or []) if j.get("result") == "listened"]
        check("resultado aparece na campanha", len(done) >= 1, f"{len(done)} com listened")

    # ---------------------------------------------------------------- agregacoes
    st, d = call("/api/app/dashboard/summary", token=token)
    check("dashboard summary", st == 200 and "kpis" in d and isinstance(d.get("series"), list), f"{st} {str(d)[:180]}")
    check("dashboard ve job ativo/campanha", st == 200 and (d.get("active_campaign") or d.get("campaigns")), "")

    st, d = call("/api/app/dashboard/live", token=token)
    check("dashboard live devolve lista", st == 200 and isinstance(d.get("calls"), list), f"{st} {str(d)[:120]}")

    st, d = call("/api/app/reports", token=token)
    check("reports devolve totais", st == 200 and d.get("totals", {}).get("calls", 0) >= 1, f"{st} {str(d)[:180]}")

    st, d = call("/api/app/crm", token=token)
    check("crm devolve contatos", st == 200 and isinstance(d.get("contacts"), list), f"{st} {str(d)[:120]}")

    st, d = call("/api/app/conta", token=token)
    check("conta devolve uso e ajustes", st == 200 and d.get("usage") and d.get("settings") is not None
          and "plan" not in d, f"{st} {str(d)[:160]}")

    # ---------------------------------------------------------------- resposta automatica
    st, d = call("/api/app/autoreply", token=token)
    check("resposta automatica comeca desligada", st == 200
          and (d.get("config") or {}).get("enabled") is False and isinstance(d.get("log"), list),
          f"{st} {str(d)[:160]}")

    st, d = call("/api/app/autoreply", {
        "enabled": True, "text": "Oi {nome}, vi que voce me chamou.", "audio_id": audio.get("id"),
        "delay_seconds": 0, "repeat_hours": 24, "only_called": True,
    }, token)
    check("salva resposta automatica", st == 200 and (d.get("config") or {}).get("enabled") is True
          and d.get("audio"), f"{st} {str(d)[:200]}")

    contact = (job or {}).get("contact") or {}
    phone = contact.get("phone") or ""
    chat_id = (phone + "@c.us") if phone else ""
    st, d = call("/api/internal/worker/inbound", {"chat_id": chat_id, "phone": phone}, token)
    reply = (d or {}).get("reply") or {}
    check("responde quem ligou", st == 200 and reply.get("text", "").startswith("Oi ")
          and reply.get("audio"), f"{st} {str(d)[:200]}")

    st, d = call("/api/internal/worker/inbound-result", {"log_id": reply.get("log_id"), "ok": True}, token)
    check("resultado da resposta registrado", st == 200 and d.get("status") == "sent", f"{st} {d}")

    st, d = call("/api/internal/worker/inbound", {"chat_id": chat_id, "phone": phone}, token)
    check("nao repete a resposta", st == 200 and not d.get("reply")
          and d.get("reason") in ("duplicate", "recent"), f"{st} {d}")

    st, d = call("/api/internal/worker/inbound", {"chat_id": "559900000000@c.us", "phone": "559900000000"}, token)
    check("ignora contato desconhecido", st == 200 and not d.get("reply"), f"{st} {d}")

    # ---------------------------------------------------------------- limpeza
    # sem isto a campanha do teste fica "running" e qualquer worker conectado
    # continua discando os contatos de mentira depois que o smoke termina
    if cid:
        st, _ = call(f"/api/app/campaigns/{cid}", token=token, method="DELETE")
        check("campanha de teste removida", st == 200, f"{st}")
    if list_id:
        call(f"/api/app/lists/{list_id}", token=token, method="DELETE")

    # ---------------------------------------------------------------- encerramento
    print(f"\n{G if fail_count == 0 else R}{ok_count} ok, {fail_count} falhas{X}")
    sys.exit(1 if fail_count else 0)


if __name__ == "__main__":
    main()
