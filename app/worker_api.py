"""API publica do worker (extensao): login, heartbeat, claim e ciclo da ligacao.

Nenhuma rota aqui usa cookie: a autenticacao e o token de sessao do usuario
(`Authorization: Bearer <token>`), aceito tambem como `x-ligzap-key`.
O painel cria campanhas; este modulo entrega a fila e fecha os jobs.
"""
from __future__ import annotations

import datetime as _dt
import json
import re

from . import core
from . import recording as rec_store

NUMBER_STATUS = ("offline", "qr", "connecting", "open", "blocked")
STALE_SECONDS = 180
MAX_ATTEMPTS = 3


# ---------------------------------------------------------------------------
# utilidades
# ---------------------------------------------------------------------------
def _auth(ctx) -> dict:
    user = core.user_from_token(ctx.token or "")
    if not user:
        raise core.HttpError(401, "Token invalido ou expirado", "unauthenticated")
    return user


def _loads(raw, default):
    try:
        value = json.loads(raw or "")
    except Exception:
        return default
    return value if isinstance(value, type(default)) else default


def _as_int(value, default: int = 0) -> int:
    try:
        return int(float(str(value).strip()))
    except Exception:
        return default


def _job_row(user_id: int, job_id: int) -> dict:
    row = core.q1("SELECT * FROM jobs WHERE id=? AND user_id=?", (job_id, user_id))
    if not row:
        raise core.HttpError(404, "Job nao encontrado", "not_found")
    return row


def _calls_left(user_id: int) -> int:
    """Sem plano: nao existe cota. -1 = ilimitado."""
    return -1


def _fmt_text(text: str, contact: dict, campaign: dict | None = None) -> str:
    """Substitui {nome}, {telefone}, {primeiro_nome}, {campanha} e vars do contato."""
    variables = _loads(contact.get("vars"), {})
    name = str(contact.get("name") or "")
    mapping = {
        "nome": name,
        "primeiro_nome": name.split(" ")[0] if name else "",
        "telefone": str(contact.get("phone") or ""),
        "campanha": str((campaign or {}).get("name") or ""),
    }
    for key, value in variables.items():
        mapping[str(key)] = str(value)

    def replace(match):
        key = match.group(1).strip()
        return str(mapping.get(key, match.group(0)))

    return re.sub(r"\{([^{}]+)\}", replace, text or "")


# ---------------------------------------------------------------------------
# reaper: devolve jobs presos e fecha campanhas sem fila
# ---------------------------------------------------------------------------
def _sweep_queue(user_id: int | None = None) -> None:
    """Limpa a fila antes de discar: avulsa com sobra, avulsa repetida, contato recente."""
    now = core.now_iso()
    scope = " AND user_id=?" if user_id is not None else ""
    tail = (user_id,) if user_id is not None else ()
    cutoff = (_dt.datetime.now(_dt.timezone.utc) - _dt.timedelta(hours=2)).replace(microsecond=0).isoformat()

    steps = [
        # 1. avulsa que ja fez a chamada nao mantem nada na fila
        (
            "UPDATE jobs SET status='skipped', result='skipped', ended_at=?,"
            " error='single_call_done' WHERE status='queued' AND campaign_id IN"
            " (SELECT c.id FROM campaigns c WHERE c.single_call=1 AND EXISTS"
            "  (SELECT 1 FROM jobs d WHERE d.campaign_id=c.id"
            "    AND d.status IN ('done','failed')))" + scope,
            (now, *tail),
        ),
        # 2. avulsa antiga com varios contatos: so o primeiro continua na fila
        (
            "UPDATE jobs SET status='skipped', result='skipped', ended_at=?,"
            " error='single_call_extra' WHERE status='queued' AND campaign_id IN"
            " (SELECT id FROM campaigns WHERE single_call=1)" + scope +
            " AND id NOT IN (SELECT MIN(j2.id) FROM jobs j2 WHERE j2.status='queued'"
            "   AND j2.campaign_id IN (SELECT id FROM campaigns WHERE single_call=1)"
            "   GROUP BY j2.campaign_id)",
            (now, *tail),
        ),
        # 3. contato que ja recebeu ligacao nas ultimas 2h sai da fila
        #    (so em campanha em lote: avulsa e uma discagem pedida na mao)
        (
            "UPDATE jobs SET status='skipped', result='skipped', ended_at=?,"
            " error='recent_call' WHERE status='queued' AND attempts=0"
            " AND campaign_id IN (SELECT id FROM campaigns WHERE single_call=0)"
            " AND EXISTS (SELECT 1 FROM calls c2 WHERE c2.user_id=jobs.user_id"
            "   AND c2.contact_id=jobs.contact_id AND c2.ended_at>=?)" + scope,
            (now, cutoff, *tail),
        ),
    ]
    for sql, params in steps:
        try:
            core.ex(sql, params)
        except Exception:
            pass


def _finish_idle_campaigns(user_id: int | None = None) -> int:
    _sweep_queue(user_id)
    sql = """
        SELECT c.id, c.user_id, c.name
          FROM campaigns c
         WHERE c.status='running'
           AND NOT EXISTS (
               SELECT 1 FROM jobs j
                WHERE j.campaign_id=c.id AND j.status IN ('queued','running')
           )
    """
    params: list = []
    if user_id is not None:
        sql += " AND c.user_id=?"
        params.append(user_id)
    rows = core.q(sql, params)
    if not rows:
        return 0
    now = core.now_iso()
    for row in rows:
        core.ex(
            "UPDATE campaigns SET status='done', finished_at=? WHERE id=?",
            (now, row["id"]),
        )
        core.log_event(
            row["user_id"],
            "campaign_finished",
            f"Campanha concluida: {row['name']}",
            campaign_id=row["id"],
        )
    return len(rows)


def reap_stale_jobs(user_id: int | None = None) -> dict:
    """Recolhe jobs presos em `running` ha mais de STALE_SECONDS.

    attempts+1; no limite, o job vira `failed` com error `worker_timeout`.
    Depois fecha campanhas que nao tem mais nada na fila.
    """
    cutoff = (
        _dt.datetime.now(_dt.timezone.utc) - _dt.timedelta(seconds=STALE_SECONDS)
    ).replace(microsecond=0).isoformat()
    sql = "SELECT * FROM jobs WHERE status='running' AND claimed_at IS NOT NULL AND claimed_at < ?"
    params: list = [cutoff]
    if user_id is not None:
        sql += " AND user_id=?"
        params.append(user_id)
    rows = core.q(sql, params)
    now = core.now_iso()
    failed = 0
    if rows:
        with core.tx():
            for row in rows:
                attempts = int(row["attempts"] or 0) + 1
                # nunca redisca por conta propria: sessao que morreu nao pode
                # gerar ligacao repetida para o mesmo contato
                core.ex(
                    """
                    UPDATE jobs
                       SET status='failed', result='error', error='worker_timeout',
                           attempts=?, ended_at=?, claimed_by=NULL
                     WHERE id=?
                    """,
                    (attempts, now, row["id"]),
                )
                failed += 1
                core.log_event(
                    row["user_id"],
                    "job_timeout",
                    "Job encerrado: o worker parou no meio da ligacao",
                    job_id=row["id"],
                    campaign_id=row["campaign_id"],
                )
    finished = _finish_idle_campaigns(user_id)
    return {"requeued": 0, "failed": failed, "campaigns_done": finished}


# ---------------------------------------------------------------------------
# login da extensao
# ---------------------------------------------------------------------------
@core.post(r"/api/extension/login", login=False)
def extension_login(ctx):
    ctx.need("email", "password")
    email = str(ctx.body.get("email") or "").strip().lower()
    password = str(ctx.body.get("password") or "")
    user = core.q1("SELECT * FROM users WHERE lower(email)=?", (email,))
    if not user or not core.verify_password(password, user["pass"]):
        raise core.HttpError(401, "E-mail ou senha invalidos", "bad_credentials")

    number = core.q1(
        "SELECT * FROM numbers WHERE user_id=? AND status='open' ORDER BY id LIMIT 1",
        (user["id"],),
    )
    if not number:
        number = core.q1(
            "SELECT * FROM numbers WHERE user_id=? ORDER BY id LIMIT 1", (user["id"],)
        )
    if not number:
        nid = core.ex(
            "INSERT INTO numbers(user_id,label,phone,status,created_at) VALUES(?,?,'','offline',?)",
            (user["id"], "Meu WhatsApp", core.now_iso()),
        )
        number = core.q1("SELECT * FROM numbers WHERE id=?", (nid,))

    token = core.create_session(user["id"])
    core.log_event(
        user["id"],
        "extension_login",
        "Extensao conectada",
        number_id=number["id"],
        install_id=ctx.body.get("install_id"),
        browser=ctx.body.get("browser"),
        version=ctx.body.get("version"),
    )
    return 200, {
        "token": token,
        "number_id": number["id"],
        "user": {"id": user["id"], "email": user["email"], "name": user["name"]},
        "license": {
            "extension": True,
            "calls_left": _calls_left(user["id"]),
        },
    }


# ---------------------------------------------------------------------------
# mensagens pos-ligacao (outbox)
# ---------------------------------------------------------------------------
@core.post(r"/api/internal/worker/outbox/claim", login=False)
def outbox_claim(ctx):
    user = _auth(ctx)
    now = core.now_iso()
    stale = (
        _dt.datetime.now(_dt.timezone.utc) - _dt.timedelta(minutes=5)
    ).replace(microsecond=0).isoformat()

    with core.tx():
        core.ex(
            "UPDATE outbox SET status='pending', claimed_at=NULL"
            " WHERE user_id=? AND status='sending' AND claimed_at IS NOT NULL AND claimed_at<?",
            (user["id"], stale),
        )
        rows = core.q(
            """
            SELECT o.id, o.phone, o.text, o.job_id,
                   (SELECT j.chat_id FROM jobs j WHERE j.id=o.job_id) AS chat_id
              FROM outbox o
             WHERE o.user_id=? AND o.status='pending'
             ORDER BY o.id LIMIT 10
            """,
            (user["id"],),
        )
        messages = []
        for row in rows:
            core.ex(
                "UPDATE outbox SET status='sending', claimed_at=?, attempts=attempts+1"
                " WHERE id=? AND status='pending'",
                (now, row["id"]),
            )
            messages.append({
                "id": row["id"],
                "phone": core.normalize_phone(row["phone"] or ""),
                "chat_id": row.get("chat_id") or "",
                "text": row["text"] or "",
                "job_id": row.get("job_id"),
            })
    return 200, {"messages": messages}


@core.post(r"/api/internal/worker/outbox/(?P<id>\d+)/result", login=False)
def outbox_result(ctx):
    user = _auth(ctx)
    body = ctx.body or {}
    oid = int(ctx.path_params["id"])
    row = core.q1("SELECT * FROM outbox WHERE id=? AND user_id=?", (oid, user["id"]))
    if not row:
        return 200, {"ok": False, "reason": "not_found"}

    ok = bool(body.get("ok"))
    error = "" if ok else str(body.get("error") or "Falha no envio")[:240]
    core.ex(
        "UPDATE outbox SET status=?, error=?, sent_at=? WHERE id=?",
        ("sent" if ok else "failed", error, core.now_iso(), oid),
    )
    if not ok:
        core.log_event(
            user["id"],
            "outbox_failed",
            f"Mensagem pos-ligacao nao saiu: {error}",
            job_id=row.get("job_id"),
            phone=row.get("phone"),
        )
    return 200, {"ok": True, "id": oid, "status": "sent" if ok else "failed"}


# ---------------------------------------------------------------------------
# heartbeat
# ---------------------------------------------------------------------------
@core.post(r"/api/internal/worker/heartbeat", login=False)
def worker_heartbeat(ctx):
    user = _auth(ctx)

    # antes de qualquer coisa: solta jobs presos e fecha campanhas sem fila
    reaped = reap_stale_jobs(user["id"])

    now = core.now_iso()
    items = ctx.body.get("numbers") or []
    if not isinstance(items, list):
        items = []
    rebound_id = None
    with core.tx():
        for item in items:
            if not isinstance(item, dict):
                continue
            nid = _as_int(item.get("id"))
            row = core.q1("SELECT * FROM numbers WHERE id=? AND user_id=?", (nid, user["id"]))
            if not row:
                # a extensao continua logada num numero que foi excluido no
                # painel: religa na mesma conta em vez de ficar invisivel
                phone_in = core.normalize_phone(str(item.get("phone") or ""))
                row = None
                if phone_in:
                    row = core.q1(
                        "SELECT * FROM numbers WHERE user_id=? AND phone=?"
                        " ORDER BY id DESC LIMIT 1",
                        (user["id"], phone_in),
                    )
                if not row:
                    row = core.q1(
                        "SELECT * FROM numbers WHERE user_id=? ORDER BY id DESC LIMIT 1",
                        (user["id"],),
                    )
                if not row:
                    nid = core.ex(
                        "INSERT INTO numbers(user_id,label,phone,status,created_at)"
                        " VALUES(?,?,?,'connecting',?)",
                        (user["id"], "Meu WhatsApp", phone_in, now),
                    )
                    row = core.q1("SELECT * FROM numbers WHERE id=?", (nid,))
                nid = int(row["id"])
                rebound_id = nid
                core.log_event(
                    user["id"],
                    "number_rebound",
                    "Extensao religada ao numero " + str(nid),
                    number_id=nid,
                )
            status = str(item.get("status") or row["status"]).strip().lower()
            if status not in NUMBER_STATUS:
                status = row["status"]
            qr = item.get("qr")
            qr = row["qr"] if qr is None else str(qr)
            phone = core.normalize_phone(str(item.get("phone") or "")) or row["phone"]
            wa_name = str(item.get("name") or "").strip()[:80] or (row["wa_name"] or "")
            wa_device = str(item.get("device") or "").strip()[:40] or (row["wa_device"] or "")
            wa_wid = str(item.get("wid") or "").strip()[:40] or (row["wa_wid"] or "")
            action = row["connect_action"]
            connected_at = row["connected_at"]
            if status == "open" and not connected_at:
                connected_at = now
            if status in ("open", "offline"):
                action = None
            inbound_hook = 1 if int(item.get("inbound_hook") or 0) else 0
            diag = str(item.get("diag") or "").strip()[:400]
            core.ex(
                """
                UPDATE numbers
                   SET status=?, qr=?, phone=?, last_seen=?, connect_action=?, connected_at=?,
                       wa_name=?, wa_device=?, wa_wid=?, inbound_hook=?, diag=?
                 WHERE id=? AND user_id=?
                """,
                (status, qr, phone, now, action, connected_at,
                 wa_name, wa_device, wa_wid, inbound_hook, diag, nid, user["id"]),
            )

    pending = core.q(
        """
        SELECT id, connect_action FROM numbers
         WHERE user_id=? AND connect_action IS NOT NULL AND connect_action<>''
         ORDER BY id
        """,
        (user["id"],),
    )
    numbers_state = core.q(
        """
        SELECT id, label, phone, status, qr, connected_at, last_seen,
               wa_name, wa_device, wa_wid
          FROM numbers WHERE user_id=? ORDER BY id
        """,
        (user["id"],),
    )
    return 200, {
        "numbers": [{"id": row["id"], "action": row["connect_action"]} for row in pending],
        "numbers_state": numbers_state,
        "number_id": rebound_id,
        "reaped": reaped,
    }


# ---------------------------------------------------------------------------
# claim
# ---------------------------------------------------------------------------
def _candidates(user_id: int, number_ids: list[int]) -> list[dict]:
    # ninguem e discado duas vezes em 2h por campanhas diferentes
    recent_cutoff = (
        _dt.datetime.now(_dt.timezone.utc) - _dt.timedelta(hours=2)
    ).replace(microsecond=0).isoformat()
    sql = """
        SELECT j.id, j.number_id, j.chat_id, j.attempts, j.position,
               c.id AS c_id, c.name AS c_name, c.kind AS c_kind, c.ring_ms AS c_ring_ms,
               c.post_rules AS c_rules, c.audio_id AS c_audio_id, c.days AS c_days,
               c.interval_sec AS c_interval_sec,
               c.window_start AS c_window_start, c.window_end AS c_window_end,
               c.daily_cap AS c_daily_cap, c.record_audio AS c_record_audio,
               c.single_call AS c_single_call,
               c.burst_size AS c_burst_size, c.burst_pause_sec AS c_burst_pause,
               c.burst_count AS c_burst_count, c.burst_until AS c_burst_until,
               c.audio_ids AS c_audio_ids,
               ct.name AS ct_name, ct.phone AS ct_phone, ct.vars AS ct_vars,
               ct.photo_url AS ct_photo,
               a.duration_ms AS audio_duration
          FROM jobs j
          JOIN campaigns c ON c.id = j.campaign_id
          JOIN contacts ct ON ct.id = j.contact_id
          LEFT JOIN audios a ON a.id = c.audio_id
         WHERE j.user_id=? AND j.status='queued' AND c.status='running'
           AND (
             j.attempts > 0
             OR c.single_call=1
             OR NOT EXISTS (
                 SELECT 1 FROM calls c2
                  WHERE c2.user_id=j.user_id AND c2.contact_id=j.contact_id
                    AND c2.ended_at >= ?
             )
           )
    """
    params: list = [user_id, recent_cutoff]
    if number_ids:
        marks = ",".join(["?"] * len(number_ids))
        sql += f" AND (j.number_id IS NULL OR j.number_id IN ({marks}))"
        params.extend(number_ids)
    sql += " ORDER BY c.id, j.position, j.id LIMIT 40"
    return core.q(sql, params)


def _campaign_open(camp: dict, now_local: _dt.datetime) -> bool:
    days = _loads(camp.get("c_days"), [])
    try:
        weekday_ok = now_local.isoweekday() in [int(d) for d in days]
    except Exception:
        weekday_ok = False
    if not weekday_ok:
        return False
    start = str(camp.get("c_window_start") or "00:00")
    end = str(camp.get("c_window_end") or "23:59")
    current = now_local.strftime("%H:%M")
    if start <= end:
        return start <= current <= end
    # janela que cruza a meia-noite
    return current >= start or current <= end


def _gap_wait_ms(camp: dict) -> int:
    """Quanto falta para o proximo job desta campanha poder sair (intervalo em segundos)."""
    try:
        gap = int(camp.get("c_interval_sec") or 0)
    except Exception:
        gap = 0
    if gap <= 0:
        return 0
    row = core.q1(
        "SELECT MAX(claimed_at) AS last FROM jobs WHERE campaign_id=? AND claimed_at IS NOT NULL",
        (camp["c_id"],),
    )
    raw = str((row or {}).get("last") or "")
    if not raw:
        return 0
    try:
        last = _dt.datetime.fromisoformat(raw.replace("Z", "+00:00"))
        if last.tzinfo is None:
            last = last.replace(tzinfo=_dt.timezone.utc)
        elapsed = (_dt.datetime.now(_dt.timezone.utc) - last).total_seconds()
    except Exception:
        return 0
    rest = gap - elapsed
    return int(rest * 1000) if rest > 0 else 0


def _burst_wait_ms(camp: dict) -> int:
    """Quebra de ritmo: quanto falta da pausa depois de N ligacoes.

    burst_size=0 desliga. Quando a pausa vence, zera o contador e libera.
    """
    if _as_int(camp.get("c_burst_size")) <= 0:
        return 0
    raw = str(camp.get("c_burst_until") or "").strip()
    if not raw:
        return 0
    try:
        until = _dt.datetime.fromisoformat(raw.replace("Z", "+00:00"))
        if until.tzinfo is None:
            until = until.replace(tzinfo=_dt.timezone.utc)
    except Exception:
        return 0
    left = (until - _dt.datetime.now(_dt.timezone.utc)).total_seconds()
    if left <= 0:
        core.ex(
            "UPDATE campaigns SET burst_until=NULL, burst_count=0 WHERE id=?",
            (camp["c_id"],),
        )
        return 0
    return int(left * 1000)


def _pick_audio(camp: dict) -> int:
    """Rodizio: escolhe o audio pela posicao do job na fila."""
    default = _as_int(camp.get("c_audio_id"))
    ids = [i for i in (_as_int(x) for x in _loads(camp.get("c_audio_ids"), [])) if i > 0]
    if len(ids) < 2:
        return default
    try:
        position = max(1, int(camp.get("position") or 1))
    except Exception:
        position = 1
    return ids[(position - 1) % len(ids)]


def _under_cap(campaign_id: int, cap) -> bool:
    limit = _as_int(cap)
    if limit <= 0:
        return True
    used = int(
        (
            core.q1(
                "SELECT COUNT(*) AS n FROM calls WHERE campaign_id=? AND "
                + core.local_date("ended_at") + "=?",
                (campaign_id, core.today()),
            )
            or {}
        ).get("n")
        or 0
    )
    return used < limit


def _queue_info(campaign_id: int, current_job_id: int) -> dict:
    """Posicao da ligacao atual, quanto falta e quem e o proximo da fila."""
    total = int(
        (core.q1("SELECT COUNT(*) AS n FROM jobs WHERE campaign_id=?", (campaign_id,)) or {}).get("n")
        or 0
    )
    queued = int(
        (
            core.q1(
                "SELECT COUNT(*) AS n FROM jobs WHERE campaign_id=? AND status='queued'",
                (campaign_id,),
            )
            or {}
        ).get("n")
        or 0
    )
    done = int(
        (
            core.q1(
                "SELECT COUNT(*) AS n FROM jobs WHERE campaign_id=?"
                " AND status IN ('done','skipped','failed')",
                (campaign_id,),
            )
            or {}
        ).get("n")
        or 0
    )
    nxt = core.q1(
        "SELECT ct.name AS name, ct.phone AS phone FROM jobs j"
        " JOIN contacts ct ON ct.id = j.contact_id"
        " WHERE j.campaign_id=? AND j.status='queued' AND j.id<>?"
        " ORDER BY j.position, j.id LIMIT 1",
        (campaign_id, current_job_id),
    )
    return {
        "total": total,
        "remaining": queued,
        "position": min(total, done + 1) if total else 1,
        "finished": done,
        "next": (
            {
                "name": (nxt.get("name") or ""),
                "phone": core.normalize_phone(nxt.get("phone") or ""),
            }
            if nxt
            else None
        ),
    }


def _stale_running(stamp) -> bool:
    """Job 'running' antigo demais e lixo de extensao fechada, nao chamada viva."""
    try:
        when = _dt.datetime.fromisoformat(str(stamp))
        if when.tzinfo is None:
            when = when.replace(tzinfo=_dt.timezone.utc)
        return (_dt.datetime.now(_dt.timezone.utc) - when).total_seconds() > 240
    except Exception:
        return True


@core.post(r"/api/internal/worker/claim", login=False)
def worker_claim(ctx):
    user = _auth(ctx)
    worker_id = str((ctx.body or {}).get("worker_id") or "")[:120]
    raw_numbers = (ctx.body or {}).get("number_ids") or []
    number_ids = []
    if isinstance(raw_numbers, list):
        for item in raw_numbers:
            nid = _as_int(item)
            if nid > 0 and nid not in number_ids:
                number_ids.append(nid)
    now_local = core.local_now()

    with core.tx():
        # trava por conta: dois navegadores logados no mesmo numero nao podem
        # discar ao mesmo tempo (o WhatsApp so atende uma chamada por vez)
        busy = core.q1(
            "SELECT id, COALESCE(started_at, claimed_at) AS stamp FROM jobs"
            " WHERE user_id=? AND status='running' ORDER BY id DESC LIMIT 1",
            (user["id"],),
        )
        if busy and not _stale_running(busy.get("stamp")):
            return 200, {
                "job": None,
                "next_dial_in_ms": 4000,
                "busy_job_id": int(busy["id"]),
            }

        choice = None
        wait_ms = 0
        gated: set[int] = set()
        for row in _candidates(user["id"], number_ids):
            if not _campaign_open(row, now_local):
                continue
            if not _under_cap(row["c_id"], row["c_daily_cap"]):
                continue
            # intervalo fixo: a campanha espera o tempo entre uma ligacao e outra
            if int(row["c_id"]) not in gated:
                gap_left = _gap_wait_ms(row)
                if gap_left > 0:
                    gated.add(int(row["c_id"]))
                    wait_ms = max(wait_ms, min(gap_left, 60000))
                    continue
                # quebra de ritmo: a cada N ligacoes a campanha descansa
                burst_left = _burst_wait_ms(row)
                if burst_left > 0:
                    gated.add(int(row["c_id"]))
                    wait_ms = max(wait_ms, min(burst_left, 60000))
                    continue
            choice = row
            break
        if not choice:
            return 200, {"job": None, "next_dial_in_ms": wait_ms}

        number_id = choice["number_id"]
        if number_id is None and number_ids:
            number_id = number_ids[0]
        core.ex(
            """
            UPDATE jobs
               SET status='running', claimed_by=?, claimed_at=?, number_id=?,
                   attempts=attempts+1, started_at=NULL, error=NULL
             WHERE id=? AND status='queued'
            """,
            (worker_id, core.now_iso(), number_id, choice["id"]),
        )

    # payload exatamente no formato do CONTRATO
    proto = (ctx.headers.get("x-forwarded-proto") or "http").split(",")[0].strip().lower()
    if proto not in ("http", "https"):
        proto = "http"
    host = ctx.headers.get("host") or ""
    base = f"{proto}://{host}" if host else ""
    audio_id = _pick_audio(choice)
    audio_ms = int(choice["audio_duration"] or 0)
    if audio_id and audio_id != _as_int(choice["c_audio_id"]):
        picked = core.q1("SELECT duration_ms FROM audios WHERE id=?", (audio_id,)) or {}
        audio_ms = int(picked.get("duration_ms") or 0) or audio_ms
    audio_url = f"{base}/api/app/audios/{audio_id}/file" if audio_id else None
    contact = {
        "name": choice["ct_name"] or "",
        "phone": core.normalize_phone(choice["ct_phone"] or ""),
        "photo": choice["ct_photo"] or "",
        "vars": _loads(choice["ct_vars"], {}),
    }
    job = {
        "id": choice["id"],
        "number_id": number_id,
        "chat_id": choice["chat_id"],
        "live": choice["c_kind"] == "live",
        "record": choice["c_record_audio"] is None or bool(int(choice["c_record_audio"] or 0)),
        "ring_ms": int(choice["c_ring_ms"] or 25000),
        "contact": contact,
        "campaign": {
            "id": choice["c_id"],
            "name": choice["c_name"],
            "kind": choice["c_kind"],
            "interval_sec": int(choice["c_interval_sec"] or 0),
            "single_call": int(choice.get("c_single_call") or 0),
        },
        "queue": _queue_info(int(choice["c_id"]), int(choice["id"])),
        "audio": {
            "url": audio_url,
            "duration_ms": audio_ms,
        },
        "post_rules": _loads(choice["c_rules"], {}),
    }
    return 200, {"job": job}


# ---------------------------------------------------------------------------
# estado da ligacao em andamento
# ---------------------------------------------------------------------------
@core.post(r"/api/internal/worker/jobs/(?P<id>\d+)/state", login=False)
def job_state(ctx):
    user = _auth(ctx)
    job = _job_row(user["id"], int(ctx.path_params["id"]))

    # painel pediu para desligar
    if (job.get("error") or "") == "campaign_hangup":
        return 200, {"hangup": True}
    # protecao: job que ja esgotou as tentativas nao continua no ar
    if int(job.get("attempts") or 0) >= MAX_ATTEMPTS:
        return 200, {"hangup": True}

    body = ctx.body or {}
    phase = str(body.get("phase") or "").strip().lower()

    started_at = job["started_at"]
    if not started_at and phase in ("answered", "audio", "live", "talked"):
        started_at = str(body.get("answeredAt") or core.now_iso())

    ring_ms = int(job["ring_ms"] or 0)
    ring = _as_int(body.get("ring_ms"), -1)
    if ring >= 0:
        ring_ms = max(ring_ms, ring)

    audio_ms = int(job["audio_ms"] or 0)
    position = _as_int(body.get("audioPosMs"), -1)
    delta = _as_int(body.get("audioMs"), -1)
    if position >= 0:
        audio_ms = max(audio_ms, position)
    elif delta > 0:
        audio_ms += delta

    core.ex(
        "UPDATE jobs SET started_at=?, ring_ms=?, audio_ms=? WHERE id=?",
        (started_at, ring_ms, audio_ms, job["id"]),
    )
    return 200, {"hangup": False}


# ---------------------------------------------------------------------------
# resultado (fecha o job)
# ---------------------------------------------------------------------------
@core.post(r"/api/internal/worker/jobs/(?P<id>\d+)/result", login=False)
def job_result(ctx):
    user = _auth(ctx)
    job = _job_row(user["id"], int(ctx.path_params["id"]))
    body = ctx.body or {}

    result = str(body.get("result") or "").strip().lower()[:40]
    if not result:
        result = "error" if body.get("error") else "answered"
    attempts = int(job.get("attempts") or 0)
    campaign = core.q1("SELECT * FROM campaigns WHERE id=?", (job["campaign_id"],)) or {}

    if bool(body.get("requeue")) and result in ("no_answer", "busy") \
            and attempts < MAX_ATTEMPTS \
            and not int(campaign.get("single_call") or 0) \
            and int(campaign.get("retry_no_answer") or 0):
        with core.tx():
            core.ex(
                """
                UPDATE jobs
                   SET status='queued', claimed_by=NULL, claimed_at=NULL, started_at=NULL,
                       result=NULL, error=NULL, chat_id=NULL
                 WHERE id=?
                """,
                (job["id"],),
            )
        core.log_event(
            user["id"],
            "call_requeued",
            f"Ligacao devolvida para a fila (tentativa {attempts}): {result}",
            job_id=job["id"],
            campaign_id=job["campaign_id"],
            result=result,
        )
        return 200, {"ok": True, "requeued": True}

    now = core.now_iso()
    ring_ms = max(0, _as_int(body.get("ring_ms"), int(job["ring_ms"] or 0)))
    listened_ms = max(0, _as_int(body.get("listened_ms"), int(job["listened_ms"] or 0)))
    audio_ms = max(0, _as_int(body.get("audio_ms"), int(job["audio_ms"] or 0)))
    chat_id = body.get("chat_id") or job["chat_id"]
    error = str(body.get("error") or "").strip()[:200] or None
    started_at = job["started_at"] or job["claimed_at"]

    campaign = core.q1("SELECT * FROM campaigns WHERE id=?", (job["campaign_id"],)) or {}
    contact = core.q1("SELECT * FROM contacts WHERE id=?", (job["contact_id"],)) or {}

    recording = body.get("recording")
    recording_json = None
    if isinstance(recording, dict) and (recording.get("remote") or recording.get("local")):
        recording_json = json.dumps(
            {
                "remote": str(recording.get("remote") or ""),
                "local": str(recording.get("local") or ""),
            },
            ensure_ascii=False,
        )

    call_id = 0
    with core.tx():
        core.ex(
            """
            UPDATE jobs
               SET status='done', result=?, ring_ms=?, listened_ms=?, audio_ms=?,
                   ended_at=?, error=?, chat_id=?
             WHERE id=?
            """,
            (result, ring_ms, listened_ms, audio_ms, now, error, chat_id, job["id"]),
        )
        existing = core.q1(
            "SELECT id FROM calls WHERE job_id=? AND user_id=? ORDER BY id ASC LIMIT 1",
            (job["id"], user["id"]),
        )
        if existing:
            # a gravacao chegou antes do resultado: completa a mesma linha
            call_id = existing["id"]
            core.ex(
                """
                UPDATE calls
                   SET campaign_id=?, contact_id=?, number_id=?, result=?, ring_ms=?,
                       listened_ms=?, audio_ms=?, started_at=?, ended_at=?,
                       recording=COALESCE(recording, ?)
                 WHERE id=?
                """,
                (
                    job["campaign_id"], job["contact_id"], job["number_id"], result,
                    ring_ms, listened_ms, audio_ms, started_at, now, recording_json,
                    call_id,
                ),
            )
        else:
            call_id = core.ex(
                """
                INSERT INTO calls(job_id, campaign_id, user_id, contact_id, number_id,
                                  result, ring_ms, listened_ms, audio_ms, recording,
                                  started_at, ended_at)
                VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
                """,
                (
                    job["id"], job["campaign_id"], user["id"], job["contact_id"],
                    job["number_id"], result, ring_ms, listened_ms, audio_ms,
                    recording_json, started_at, now,
                ),
            )
        if contact:
            core.ex(
                "UPDATE contacts SET last_result=?, last_called=? WHERE id=?",
                (result, now, job["contact_id"]),
            )

        # ligacao avulsa: uma chamada e a campanha fecha, sem sobras na fila
        if int(campaign.get("single_call") or 0):
            core.ex(
                "UPDATE jobs SET status='skipped', result='skipped', ended_at=?,"
                " error='single_call_done' WHERE campaign_id=? AND status IN ('queued','running')"
                " AND id<>?",
                (now, job["campaign_id"], job["id"]),
            )
            core.ex(
                "UPDATE campaigns SET status='done', finished_at=? WHERE id=? AND user_id=?",
                (now, job["campaign_id"], user["id"]),
            )

        # nao atendidos seguem para a campanha de remarketing, se configurada
        retry_id = int(campaign.get("remarketing_campaign_id") or 0)
        if retry_id and result in ("no_answer", "busy"):
            target = core.q1("SELECT id, name, status FROM campaigns WHERE id=? AND user_id=?",
                             (retry_id, user["id"]))
            already = core.q1(
                "SELECT id FROM jobs WHERE campaign_id=? AND contact_id=?"
                " AND status IN ('queued','running') LIMIT 1",
                (retry_id, job["contact_id"]),
            )
            if target and not already:
                nxt = core.q1(
                    "SELECT COALESCE(MAX(position),0)+1 AS p FROM jobs WHERE campaign_id=?",
                    (retry_id,),
                ) or {}
                core.ex(
                    """
                    INSERT INTO jobs(campaign_id, user_id, contact_id, number_id,
                                     position, status, created_at)
                    VALUES(?,?,?,?,?,'queued',?)
                    """,
                    (retry_id, user["id"], job["contact_id"], job["number_id"],
                     int(nxt.get("p") or 1), now),
                )
                core.log_event(
                    user["id"],
                    "remarketing",
                    f"Contato enviado para {target['name']}: {core.result_label(result)}",
                    job_id=job["id"],
                    campaign_id=retry_id,
                    origin_campaign_id=job["campaign_id"],
                    contact_id=job["contact_id"],
                )

        # regras de mensagem por resultado
        messages: list[tuple[str, str]] = []
        rules = _loads(campaign.get("post_rules"), {})
        rule_text = str(rules.get(result) or "").strip()
        phone = str(contact.get("phone") or "")
        if rule_text and phone and contact:
            messages.append((phone, _fmt_text(rule_text, contact, campaign)))

        actions = body.get("post_actions")
        if isinstance(actions, list):
            for item in actions:
                if isinstance(item, str):
                    text, target = item.strip(), phone
                elif isinstance(item, dict):
                    text = str(item.get("text") or item.get("message") or "").strip()
                    target = core.normalize_phone(str(item.get("phone") or "")) or phone
                else:
                    continue
                if text and target:
                    messages.append((target, _fmt_text(text, contact, campaign)))

        seen = set()
        for target, text in messages:
            key = (target, text)
            if key in seen:
                continue
            seen.add(key)
            core.ex(
                """
                INSERT INTO outbox(user_id, job_id, phone, text, status, created_at)
                VALUES(?,?,?,?,'pending',?)
                """,
                (user["id"], job["id"], target, text, now),
            )

        # quebra de ritmo: conta a ligacao e, ao chegar no limite, marca a pausa
        burst_size = _as_int(campaign.get("burst_size"))
        if burst_size > 0:
            used = _as_int(campaign.get("burst_count")) + 1
            if used >= burst_size:
                pause = max(60, _as_int(campaign.get("burst_pause_sec")) or 300)
                until = (
                    _dt.datetime.now(_dt.timezone.utc) + _dt.timedelta(seconds=pause)
                ).replace(microsecond=0).isoformat()
                core.ex(
                    "UPDATE campaigns SET burst_count=0, burst_until=? WHERE id=?",
                    (until, job["campaign_id"]),
                )
                core.log_event(
                    user["id"],
                    "burst_pause",
                    f"Pausa de ritmo: {burst_size} ligacoes feitas, {pause // 60} min de descanso",
                    campaign_id=job["campaign_id"],
                )
            else:
                core.ex(
                    "UPDATE campaigns SET burst_count=? WHERE id=?",
                    (used, job["campaign_id"]),
                )

    core.log_event(
        user["id"],
        "call_result",
        f"Ligacao concluida: {core.result_label(result)}",
        job_id=job["id"],
        campaign_id=job["campaign_id"],
        contact_id=job["contact_id"],
        result=result,
        ring_ms=ring_ms,
        listened_ms=listened_ms,
        call_id=call_id,
    )
    return 200, {"ok": True, "call_id": call_id, "requeued": False}


# ---------------------------------------------------------------------------
# gravacao
# ---------------------------------------------------------------------------
@core.post(r"/api/internal/worker/jobs/(?P<id>\d+)/recording", login=False)
def job_recording(ctx):
    user = _auth(ctx)
    job = _job_row(user["id"], int(ctx.path_params["id"]))

    stored = None

    if ctx.files:
        # caminho antigo: a extensao mandava o arquivo pronto (multipart)
        upload = ctx.files.get("file")
        if upload is None or not getattr(upload, "filename", ""):
            upload = next(
                (f for f in ctx.files.values() if getattr(f, "filename", "")), None
            )
        if upload is not None and upload.data:
            rel = upload.save("recordings").replace("\\", "/")
            stored = {
                "mixed": rel,
                "remote": rel,
                "local": None,
                "rate": rec_store.RATE_DEFAULT,
                "duration_ms": _as_int(core.form_value(ctx.files, "duration_ms")),
                "capture": "upload",
            }
    else:
        body = ctx.body or {}
        # o corpo pode vir direto ({rate, remote, local}) ou embrulhado em {"recording": {...}}
        payload = body.get("recording") if isinstance(body.get("recording"), dict) else body
        stored = rec_store.store(job["id"], payload if isinstance(payload, dict) else {})

    if not stored:
        return 400, {"ok": False, "error": "Gravacao vazia: nenhuma faixa de audio recebida."}

    recording = json.dumps(stored, ensure_ascii=False)

    call = core.q1(
        "SELECT id FROM calls WHERE job_id=? AND user_id=? ORDER BY id DESC LIMIT 1",
        (job["id"], user["id"]),
    )
    if call:
        core.ex("UPDATE calls SET recording=? WHERE id=?", (recording, call["id"]))
        call_id = call["id"]
    else:
        # chamada ainda nao registrada (worker mandou a gravacao antes do result)
        call_id = core.ex(
            """
            INSERT INTO calls(job_id, campaign_id, user_id, contact_id, number_id,
                              result, ring_ms, listened_ms, audio_ms, recording,
                              started_at, ended_at)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
            """,
            (
                job["id"], job["campaign_id"], user["id"], job["contact_id"],
                job["number_id"], job["result"], job["ring_ms"], job["listened_ms"],
                job["audio_ms"], recording, job["started_at"], job["ended_at"],
            ),
        )
    core.log_event(
        user["id"],
        "call_recording",
        "Gravacao recebida",
        job_id=job["id"],
        call_id=call_id,
        duration_ms=stored.get("duration_ms"),
    )
    return 200, {"ok": True, "stored": True, "call_id": call_id, "recording": stored}


# ---------------------------------------------------------------------------
# foto de perfil do contato
# ---------------------------------------------------------------------------
PHOTO_MAX_BYTES = 400 * 1024


def _download_photo(url: str) -> tuple[bytes, str] | None:
    """Baixa a foto que a extensao viu no WhatsApp Web (o link da pps expira)."""
    import urllib.request

    request = urllib.request.Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 (Vocalis Call)",
            "Accept": "image/avif,image/webp,image/*,*/*;q=0.8",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=8) as response:
            ctype = (response.headers.get("content-type") or "").split(";")[0].strip().lower()
            data = response.read(PHOTO_MAX_BYTES + 1)
    except Exception:
        return None
    if not data or len(data) > PHOTO_MAX_BYTES:
        return None
    if not ctype.startswith("image/"):
        ctype = core.sniff_image_mime(data)
    if not ctype:
        return None
    return data, ctype


@core.post(r"/api/internal/worker/photo", login=False)
def worker_photo(ctx):
    """Guarda a foto do contato que esta sendo discado (ou acabou de ser)."""
    user = _auth(ctx)
    body = ctx.body or {}
    url = str(body.get("url") or "").strip()
    if not url.lower().startswith(("http://", "https://")):
        return 200, {"ok": False, "error": "endereco da foto invalido"}

    contact = None
    job_id = _as_int(body.get("jobId"))
    if job_id:
        job = core.q1(
            "SELECT contact_id FROM jobs WHERE id=? AND user_id=?",
            (job_id, user["id"]),
        )
        if job and job.get("contact_id"):
            contact = core.q1(
                "SELECT id, photo_url FROM contacts WHERE id=? AND user_id=?",
                (job["contact_id"], user["id"]),
            )
    if contact is None:
        phone = core.normalize_phone(str(body.get("phone") or ""))
        if phone:
            contact = core.q1(
                "SELECT id, photo_url FROM contacts WHERE user_id=? AND phone=?"
                " ORDER BY id DESC LIMIT 1",
                (user["id"], phone),
            )
    if not contact:
        return 200, {"ok": False, "error": "contato nao encontrado"}

    got = _download_photo(url)
    if not got:
        return 200, {"ok": False, "error": "imagem indisponivel"}
    data, ctype = got

    rel = f"photos/{user['id']}/{contact['id']}"
    try:
        core.file_put(rel, data, ctype)
    except Exception as exc:
        return 200, {"ok": False, "error": f"falha ao guardar a foto: {exc}"}

    public = f"/api/app/contacts/{contact['id']}/photo"
    core.ex(
        "UPDATE contacts SET photo_url=? WHERE id=? AND user_id=?",
        (public, contact["id"], user["id"]),
    )
    return 200, {"ok": True, "photo": public}
