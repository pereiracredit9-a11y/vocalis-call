"""Campanhas: CRUD, estatisticas, acoes de fila e exportacao CSV.

Todas as rotas exigem login. No start os contatos da lista viram linhas em
`jobs` (status queued, position sequencial); o worker consome a fila em
app/worker_api.py. Toda mudanca de estado grava um evento no log.
"""
from __future__ import annotations

import json
import re

from . import core

KINDS = ("audio", "live")
TIME_RE = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
RULE_KEYS = (
    "listened",
    "partial",
    "answered",
    "no_answer",
    "busy",
    "talked",
    "hangup_panel",
    "not_on_whatsapp",
)
EDITABLE = (
    "name",
    "kind",
    "list_id",
    "audio_id",
    "number_id",
    "ring_ms",
    "interval_min",
    "interval_max",
    "interval_sec",
    "window_start",
    "window_end",
    "days",
    "daily_cap",
    "retry_no_answer",
    "record_audio",
    "post_rules",
    "remarketing_campaign_id",
    "single_call",
    "single_contact_id",
    # aceito como apelido por sessoes antigas (nao e coluna)
    "contact_id",
)
DEFAULTS = {
    "name": "",
    "kind": "audio",
    "list_id": None,
    "audio_id": None,
    "number_id": None,
    "ring_ms": 25000,
    "interval_min": 20,
    "interval_max": 60,
    "interval_sec": 0,
    "window_start": "09:00",
    "window_end": "18:00",
    "days": [1, 2, 3, 4, 5],
    "daily_cap": 0,
    "retry_no_answer": 1,
    "record_audio": 1,
    "post_rules": {},
    "remarketing_campaign_id": None,
    "single_call": 0,
    "single_contact_id": None,
}

CAMPAIGN_SELECT = """
    SELECT c.*,
           l.name AS list_name,
           a.name AS audio_name,
           a.duration_ms AS audio_duration_ms,
           n.label AS number_label,
           n.phone AS number_phone,
           sc.name AS single_contact_name,
           sc.phone AS single_contact_phone,
           sc.photo_url AS single_contact_photo,
           r.name AS remarketing_name
      FROM campaigns c
      LEFT JOIN lists l ON l.id = c.list_id
      LEFT JOIN audios a ON a.id = c.audio_id
      LEFT JOIN numbers n ON n.id = c.number_id
      LEFT JOIN contacts sc ON sc.id = c.single_contact_id
      LEFT JOIN campaigns r ON r.id = c.remarketing_campaign_id
"""


# ---------------------------------------------------------------------------
# utilidades
# ---------------------------------------------------------------------------
def _loads(raw, default):
    """JSON tolerante: devolve `default` quando o valor esta vazio ou quebrado."""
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


def _bad(message: str, code: str):
    raise core.HttpError(400, message, code)


def _require_owner(table: str, pk: int, user_id: int, label: str) -> None:
    row = core.q1(f"SELECT id FROM {table} WHERE id=? AND user_id=?", (pk, user_id))
    if not row:
        raise core.HttpError(400, f"{label} nao encontrado", "invalid_" + table.rstrip("s"))


def _row_values(row: dict) -> dict:
    return {
        "name": row["name"],
        "kind": row["kind"],
        "list_id": row["list_id"],
        "audio_id": row["audio_id"],
        "number_id": row["number_id"],
        "ring_ms": row["ring_ms"],
        "interval_min": row["interval_min"],
        "interval_max": row["interval_max"],
        "interval_sec": int(row.get("interval_sec") or 0),
        "window_start": row["window_start"],
        "window_end": row["window_end"],
        "days": _loads(row["days"], []),
        "daily_cap": row["daily_cap"],
        "retry_no_answer": row["retry_no_answer"],
        "record_audio": row.get("record_audio", 1),
        "post_rules": _loads(row["post_rules"], {}),
        "remarketing_campaign_id": row.get("remarketing_campaign_id"),
    }


def _prepare(body: dict, user_id: int, existing: dict | None = None) -> dict:
    """Mescla o corpo com o estado atual, normaliza e valida todos os campos."""
    base = dict(DEFAULTS)
    if existing:
        base.update(_row_values(existing))
    for key in EDITABLE:
        if key in body and body[key] is not None:
            base[key] = body[key]

    name = str(base.get("name") or "").strip()
    if not name:
        _bad("Informe o nome da campanha", "invalid_name")
    if len(name) > 120:
        _bad("O nome da campanha deve ter ate 120 caracteres", "invalid_name")

    kind = str(base.get("kind") or "audio").strip().lower()
    if kind not in KINDS:
        _bad("Tipo de campanha deve ser audio ou live", "invalid_kind")

    list_id = _as_int(base.get("list_id"))
    if list_id <= 0:
        _bad("Escolha a lista de contatos", "invalid_list_id")
    _require_owner("lists", list_id, user_id, "Lista")

    audio_id = _as_int(base.get("audio_id")) or None
    if kind == "audio":
        if not audio_id:
            _bad("Escolha o audio que sera tocado", "invalid_audio_id")
        _require_owner("audios", audio_id, user_id, "Audio")
    elif audio_id:
        _require_owner("audios", audio_id, user_id, "Audio")

    number_id = _as_int(base.get("number_id")) or None
    if number_id:
        _require_owner("numbers", number_id, user_id, "Numero")

    ring_ms = _as_int(base.get("ring_ms"), 25000)
    if not 15000 <= ring_ms <= 90000:
        _bad("O tempo de toque deve ficar entre 15 e 90 segundos", "invalid_ring_ms")

    interval_min = _as_int(base.get("interval_min"), 20)
    interval_max = _as_int(base.get("interval_max"), 60)
    if interval_min < 5:
        _bad("O intervalo minimo e de 5 minutos", "invalid_interval_min")
    if interval_max < interval_min:
        _bad("O intervalo maximo deve ser maior ou igual ao minimo", "invalid_interval_max")
    if interval_max > 1440:
        _bad("O intervalo maximo e de 1440 minutos", "invalid_interval_max")

    # intervalo fixo em segundos (campanha de ritmo curto, ex.: 30 s); 0 desliga
    interval_sec = max(0, _as_int(base.get("interval_sec"), 0))
    if interval_sec > 3600:
        _bad("O intervalo em segundos deve ser de no maximo 3600", "invalid_interval_sec")
    if interval_sec:
        interval_min = 0
        interval_max = 0

    window_start = str(base.get("window_start") or "").strip()
    window_end = str(base.get("window_end") or "").strip()
    if not TIME_RE.match(window_start) or not TIME_RE.match(window_end):
        _bad("A janela de discagem deve usar HH:MM", "invalid_window")

    days = base.get("days")
    if not isinstance(days, (list, tuple)):
        _bad("Os dias devem ser uma lista de 1 a 7", "invalid_days")
    clean_days: list[int] = []
    for item in days:
        text = str(item).strip()
        if text.isdigit() and 1 <= int(text) <= 7 and int(text) not in clean_days:
            clean_days.append(int(text))
    if not clean_days:
        _bad("Escolha ao menos um dia da semana", "invalid_days")
    clean_days.sort()

    daily_cap = max(0, _as_int(base.get("daily_cap"), 0))
    retry = min(3, max(0, _as_int(base.get("retry_no_answer"), 1)))
    record_audio = 1 if _as_int(base.get("record_audio"), 1) else 0

    remarketing_id = _as_int(base.get("remarketing_campaign_id")) or None
    if remarketing_id:
        _require_owner("campaigns", remarketing_id, user_id, "Campanha de remarketing")
        if existing and int(existing.get("id") or 0) == remarketing_id:
            _bad("Uma campanha nao pode enviar os nao atendidos para ela mesma", "invalid_remarketing")

    single_call = 1 if _as_int(base.get("single_call"), 0) else 0
    # sessoes 1.0.6 mandavam "contact_id"; aceita os dois nomes
    single_contact = _as_int(base.get("single_contact_id") or base.get("contact_id")) or None
    if single_contact:
        _require_owner("contacts", single_contact, user_id, "Contato da ligacao")
    if single_call:
        retry = 0

    rules = base.get("post_rules") or {}
    if not isinstance(rules, dict):
        _bad("As regras de mensagem devem ser um objeto", "invalid_post_rules")
    clean_rules = {}
    for key, value in rules.items():
        text = str(value or "").strip()
        if key in RULE_KEYS and text:
            clean_rules[key] = text

    return {
        "name": name,
        "kind": kind,
        "list_id": list_id,
        "audio_id": audio_id,
        "number_id": number_id,
        "ring_ms": ring_ms,
        "interval_min": interval_min,
        "interval_max": interval_max,
        "interval_sec": interval_sec,
        "window_start": window_start,
        "window_end": window_end,
        "days": clean_days,
        "daily_cap": daily_cap,
        "retry_no_answer": retry,
        "record_audio": record_audio,
        "post_rules": clean_rules,
        "remarketing_campaign_id": remarketing_id,
        "single_call": single_call,
        "single_contact_id": single_contact if single_call else None,
    }


def _stats_rows(campaign_ids) -> dict:
    ids = [int(i) for i in campaign_ids]
    if not ids:
        return {}
    marks = ",".join(["?"] * len(ids))
    rows = core.q(
        f"""
        SELECT campaign_id,
               COUNT(*) AS total,
               COALESCE(SUM(status='queued'), 0) AS queued,
               COALESCE(SUM(status='running'), 0) AS running,
               COALESCE(SUM(status='done'), 0) AS done,
               COALESCE(SUM(status='skipped'), 0) AS skipped,
               COALESCE(SUM(status='failed'), 0) AS failed,
               COALESCE(SUM(result IN ('listened','partial','answered','talked')), 0) AS answered,
               COALESCE(SUM(result = 'listened'), 0) AS listened
          FROM jobs
         WHERE campaign_id IN ({marks})
         GROUP BY campaign_id
        """,
        ids,
    )
    return {int(r["campaign_id"]): r for r in rows}


def _stats(campaign_id: int) -> dict:
    return _stats_rows([campaign_id]).get(int(campaign_id), {})


def _public(row: dict, stats: dict | None = None) -> dict:
    st = stats or {}
    return {
        "id": row["id"],
        "name": row["name"],
        "kind": row["kind"],
        "list_id": row["list_id"],
        "audio_id": row["audio_id"],
        "number_id": row["number_id"],
        "ring_ms": row["ring_ms"],
        "interval_min": row["interval_min"],
        "interval_max": row["interval_max"],
        "interval_sec": int(row.get("interval_sec") or 0),
        "window_start": row["window_start"],
        "window_end": row["window_end"],
        "days": _loads(row["days"], []),
        "daily_cap": row["daily_cap"],
        "retry_no_answer": row["retry_no_answer"],
        "record_audio": int(row.get("record_audio") if row.get("record_audio") is not None else 1),
        "status": row["status"],
        "post_rules": _loads(row["post_rules"], {}),
        "remarketing_campaign_id": row.get("remarketing_campaign_id"),
        "remarketing_name": row.get("remarketing_name"),
        "single_call": int(row.get("single_call") or 0),
        "single_contact_id": row.get("single_contact_id"),
        "contact": (
            {
                "id": row.get("single_contact_id"),
                "name": row.get("single_contact_name") or "",
                "phone": row.get("single_contact_phone") or "",
                "photo": row.get("single_contact_photo") or "",
            }
            if int(row.get("single_call") or 0)
            else None
        ),
        "created_at": row["created_at"],
        "started_at": row["started_at"],
        "finished_at": row["finished_at"],
        "list_name": row.get("list_name"),
        "audio_name": row.get("audio_name"),
        "audio_duration_ms": row.get("audio_duration_ms") or 0,
        "number_label": row.get("number_label"),
        "number_phone": row.get("number_phone"),
        "stats": {
            "total": int(st.get("total") or 0),
            "queued": int(st.get("queued") or 0),
            "running": int(st.get("running") or 0),
            "done": int(st.get("done") or 0),
            "skipped": int(st.get("skipped") or 0),
            "failed": int(st.get("failed") or 0),
            "answered": int(st.get("answered") or 0),
            "listened": int(st.get("listened") or 0),
        },
    }


def _campaign_row(user_id: int, campaign_id: int) -> dict:
    row = core.q1(CAMPAIGN_SELECT + " WHERE c.id=? AND c.user_id=?", (campaign_id, user_id))
    if not row:
        raise core.HttpError(404, "Campanha nao encontrada", "not_found")
    return row


def _job_payload(row: dict) -> dict:
    return {
        "id": row["id"],
        "position": row["position"],
        "status": row["status"],
        "result": row["result"],
        "ring_ms": row["ring_ms"],
        "listened_ms": row["listened_ms"],
        "audio_ms": row["audio_ms"],
        "attempts": row["attempts"],
        "error": row["error"],
        "number_id": row["number_id"],
        "started_at": row["started_at"],
        "ended_at": row["ended_at"],
        "contact": {
            "id": row.get("contact_id"),
            "name": row.get("contact_name") or "",
            "phone": core.normalize_phone(row.get("contact_phone") or ""),
        },
    }


# ---------------------------------------------------------------------------
# CRUD
# ---------------------------------------------------------------------------
@core.get(r"/api/app/campaigns")
def list_campaigns(ctx):
    # avulsas (um contato so) nao sao campanha: ficam na aba Avulsos
    tipo = str(ctx.query.get("tipo") or "").strip().lower()
    sql = CAMPAIGN_SELECT + " WHERE c.user_id=?"
    if tipo in ("avulsas", "avulsa", "single", "1"):
        sql += " AND c.single_call=1"
    else:
        sql += " AND c.single_call=0"
    rows = core.q(sql + " ORDER BY c.id DESC", (ctx.user_id,))
    stats = _stats_rows([r["id"] for r in rows])
    return 200, {"campaigns": [_public(r, stats.get(int(r["id"]))) for r in rows]}


@core.post(r"/api/app/campaigns")
def create_campaign(ctx):
    body = ctx.body or {}
    data = _prepare(body, ctx.user_id)
    now = core.now_iso()
    cid = core.ex(
        """
        INSERT INTO campaigns(user_id, name, kind, list_id, audio_id, number_id,
                              ring_ms, interval_min, interval_max, interval_sec, window_start,
                              window_end, days, daily_cap, retry_no_answer, record_audio,
                              status, post_rules, remarketing_campaign_id, single_call,
                              single_contact_id, created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'draft',?,?,?,?,?)
        """,
        (
            ctx.user_id, data["name"], data["kind"], data["list_id"], data["audio_id"],
            data["number_id"], data["ring_ms"], data["interval_min"], data["interval_max"],
            data["interval_sec"], data["window_start"], data["window_end"], json.dumps(data["days"]),
            data["daily_cap"], data["retry_no_answer"], data["record_audio"],
            json.dumps(data["post_rules"], ensure_ascii=False),
            data["remarketing_campaign_id"], data["single_call"], data["single_contact_id"], now,
        ),
    )

    # "Criar campanha de remarketing": monta a campanha que vai receber os
    # contatos nao atendidos desta, com a mesma lista, audio e numero.
    if str(body.get("remarketing_mode") or "").lower() == "new":
        retry_data = dict(data)
        retry_data["name"] = ("Remarketing - " + data["name"])[:120]
        retry_data["retry_no_answer"] = 0
        retry_data["remarketing_campaign_id"] = None
        retry_data["record_audio"] = data["record_audio"]
        retry_data["single_call"] = 0
        retry_id = core.ex(
            """
            INSERT INTO campaigns(user_id, name, kind, list_id, audio_id, number_id,
                                  ring_ms, interval_min, interval_max, interval_sec, window_start,
                                  window_end, days, daily_cap, retry_no_answer, record_audio,
                                  status, post_rules, remarketing_campaign_id, created_at)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'draft',?,NULL,?)
            """,
            (
                ctx.user_id, retry_data["name"], retry_data["kind"], retry_data["list_id"],
                retry_data["audio_id"], retry_data["number_id"], retry_data["ring_ms"],
                retry_data["interval_min"], retry_data["interval_max"],
                retry_data["interval_sec"],
                retry_data["window_start"], retry_data["window_end"],
                json.dumps(retry_data["days"]), retry_data["daily_cap"],
                retry_data["retry_no_answer"], retry_data["record_audio"],
                json.dumps(retry_data["post_rules"], ensure_ascii=False), now,
            ),
        )
        core.ex(
            "UPDATE campaigns SET remarketing_campaign_id=? WHERE id=? AND user_id=?",
            (retry_id, cid, ctx.user_id),
        )
        core.log_event(
            ctx.user_id,
            "campaign_created",
            f"Campanha de remarketing criada: {retry_data['name']}",
            campaign_id=retry_id,
            origin_campaign_id=cid,
        )

    core.log_event(
        ctx.user_id,
        "campaign_created",
        f"Campanha criada: {data['name']}",
        campaign_id=cid,
        kind=data["kind"],
        list_id=data["list_id"],
    )
    return 200, {"campaign": _public(_campaign_row(ctx.user_id, cid))}


@core.get(r"/api/app/campaigns/(?P<id>\d+)")
def get_campaign(ctx):
    cid = int(ctx.path_params["id"])
    row = _campaign_row(ctx.user_id, cid)
    page = max(1, _as_int(ctx.query.get("page"), 1))
    page_size = min(200, max(1, _as_int(ctx.query.get("page_size"), 50)))
    total = int(
        (core.q1("SELECT COUNT(*) AS n FROM jobs WHERE campaign_id=?", (cid,)) or {}).get("n") or 0
    )
    jobs = core.q(
        """
        SELECT j.*, ct.name AS contact_name, ct.phone AS contact_phone
          FROM jobs j
          LEFT JOIN contacts ct ON ct.id = j.contact_id
         WHERE j.campaign_id=?
         ORDER BY j.position, j.id
         LIMIT ? OFFSET ?
        """,
        (cid, page_size, (page - 1) * page_size),
    )
    pages = max(1, (total + page_size - 1) // page_size)
    stats = _stats(cid)
    public = _public(row, stats)
    return 200, {
        "campaign": public,
        "stats": public["stats"],
        "jobs": [_job_payload(j) for j in jobs],
        "page": page,
        "pages": pages,
        "page_size": page_size,
        "total": total,
    }


@core.patch(r"/api/app/campaigns/(?P<id>\d+)")
def update_campaign(ctx):
    cid = int(ctx.path_params["id"])
    row = _campaign_row(ctx.user_id, cid)
    if row["status"] == "done":
        raise core.HttpError(
            409,
            "Campanha encerrada nao pode ser editada. Crie uma nova.",
            "campaign_locked",
        )
    data = _prepare(ctx.body or {}, ctx.user_id, existing=row)
    core.ex(
        """
        UPDATE campaigns
           SET name=?, kind=?, list_id=?, audio_id=?, number_id=?, ring_ms=?,
               interval_min=?, interval_max=?, interval_sec=?, window_start=?, window_end=?,
               days=?, daily_cap=?, retry_no_answer=?, record_audio=?, post_rules=?,
               remarketing_campaign_id=?, single_call=?, single_contact_id=?
         WHERE id=? AND user_id=?
        """,
        (
            data["name"], data["kind"], data["list_id"], data["audio_id"], data["number_id"],
            data["ring_ms"], data["interval_min"], data["interval_max"], data["interval_sec"],
            data["window_start"],
            data["window_end"], json.dumps(data["days"]), data["daily_cap"],
            data["retry_no_answer"], data["record_audio"],
            json.dumps(data["post_rules"], ensure_ascii=False),
            data["remarketing_campaign_id"], data["single_call"], data["single_contact_id"],
            cid, ctx.user_id,
        ),
    )
    core.log_event(
        ctx.user_id,
        "campaign_updated",
        f"Campanha atualizada: {data['name']}",
        campaign_id=cid,
    )
    return 200, {"campaign": _public(_campaign_row(ctx.user_id, cid))}


@core.delete(r"/api/app/campaigns/(?P<id>\d+)")
def delete_campaign(ctx):
    cid = int(ctx.path_params["id"])
    row = _campaign_row(ctx.user_id, cid)
    core.ex("DELETE FROM campaigns WHERE id=? AND user_id=?", (cid, ctx.user_id))
    core.log_event(
        ctx.user_id,
        "campaign_deleted",
        f"Campanha removida: {row['name']}",
        campaign_id=cid,
    )
    return 200, {"ok": True}


# ---------------------------------------------------------------------------
# acoes de fila
# ---------------------------------------------------------------------------
@core.post(r"/api/app/campaigns/(?P<id>\d+)/start")
def start_campaign(ctx):
    cid = int(ctx.path_params["id"])
    camp = _campaign_row(ctx.user_id, cid)
    now = core.now_iso()
    with core.tx():
        materialized = int(
            (core.q1("SELECT COUNT(*) AS n FROM jobs WHERE campaign_id=?", (cid,)) or {}).get("n") or 0
        )
        if not materialized:
            if not camp["list_id"]:
                raise core.HttpError(400, "A campanha nao tem lista de contatos", "invalid_list_id")
            if int(camp.get("single_call") or 0):
                # ligacao avulsa disca UM contato, nunca a lista "Avulsos" inteira
                target_id = camp.get("single_contact_id")
                if not target_id:
                    raise core.HttpError(
                        400,
                        "Ligacao avulsa sem contato definido. Atualize a extensao e tente de novo.",
                        "missing_contact",
                    )
                contacts = core.q(
                    "SELECT id FROM contacts WHERE user_id=? AND id=?",
                    (ctx.user_id, int(target_id)),
                )
                # a mesma pessoa nao pode estar em duas avulsas ao mesmo tempo
                core.ex(
                    "UPDATE jobs SET status='skipped', result='skipped', ended_at=?,"
                    " error='single_call_replaced' WHERE user_id=? AND status='queued'"
                    " AND campaign_id IN (SELECT id FROM campaigns WHERE user_id=?"
                    "   AND single_call=1 AND id<>?)",
                    (now, ctx.user_id, ctx.user_id, cid),
                )
            else:
                contacts = core.q(
                    "SELECT id FROM contacts WHERE user_id=? AND list_id=? ORDER BY id",
                    (ctx.user_id, camp["list_id"]),
                )
            if not contacts:
                raise core.HttpError(400, "A lista escolhida nao tem contatos", "empty_list")
            for position, contact in enumerate(contacts, 1):
                core.ex(
                    """
                    INSERT INTO jobs(campaign_id, user_id, contact_id, number_id,
                                     position, status, attempts, created_at)
                    VALUES(?,?,?,?,?,'queued',0,?)
                    """,
                    (cid, ctx.user_id, contact["id"], camp["number_id"], position, now),
                )
        core.ex(
            """
            UPDATE campaigns
               SET status='running', started_at=COALESCE(started_at, ?), finished_at=NULL
             WHERE id=? AND user_id=?
            """,
            (now, cid, ctx.user_id),
        )
        # reiniciar devolve para a fila o que ficou para tras: avulsa sempre
        # disca de novo o mesmo contato; campanha em lote retoma os pulados
        reset = (
            "UPDATE jobs SET status='queued', result=NULL, error=NULL, started_at=NULL,"
            " ended_at=NULL, claimed_by=NULL, claimed_at=NULL, attempts=0,"
            " ring_ms=0, listened_ms=0, audio_ms=0"
        )
        if int(camp.get("single_call") or 0):
            core.ex(
                reset + " WHERE campaign_id=? AND user_id=?"
                " AND status IN ('done','skipped','failed')",
                (cid, ctx.user_id),
            )
        else:
            core.ex(
                reset + " WHERE campaign_id=? AND user_id=? AND status='skipped'",
                (cid, ctx.user_id),
            )
    stats = _stats(cid)
    core.log_event(
        ctx.user_id,
        "campaign_started",
        f"Campanha iniciada: {camp['name']}",
        campaign_id=cid,
        jobs=int(stats.get("total") or 0),
    )
    return 200, {"campaign": _public(_campaign_row(ctx.user_id, cid), stats)}


@core.post(r"/api/app/campaigns/(?P<id>\d+)/pause")
def pause_campaign(ctx):
    cid = int(ctx.path_params["id"])
    camp = _campaign_row(ctx.user_id, cid)
    if camp["status"] != "running":
        raise core.HttpError(409, "A campanha nao esta rodando", "not_running")
    core.ex("UPDATE campaigns SET status='paused' WHERE id=? AND user_id=?", (cid, ctx.user_id))
    core.log_event(
        ctx.user_id, "campaign_paused", f"Campanha pausada: {camp['name']}", campaign_id=cid
    )
    return 200, {"campaign": _public(_campaign_row(ctx.user_id, cid))}


@core.post(r"/api/app/campaigns/(?P<id>\d+)/resume")
def resume_campaign(ctx):
    cid = int(ctx.path_params["id"])
    camp = _campaign_row(ctx.user_id, cid)
    if camp["status"] != "paused":
        raise core.HttpError(409, "A campanha nao esta pausada", "not_paused")
    core.ex(
        "UPDATE campaigns SET status='running', finished_at=NULL WHERE id=? AND user_id=?",
        (cid, ctx.user_id),
    )
    core.log_event(
        ctx.user_id, "campaign_resumed", f"Campanha retomada: {camp['name']}", campaign_id=cid
    )
    return 200, {"campaign": _public(_campaign_row(ctx.user_id, cid))}


@core.post(r"/api/app/campaigns/(?P<id>\d+)/stop")
def stop_campaign(ctx):
    cid = int(ctx.path_params["id"])
    camp = _campaign_row(ctx.user_id, cid)
    now = core.now_iso()
    with core.tx():
        pending = int(
            (
                core.q1(
                    "SELECT COUNT(*) AS n FROM jobs WHERE campaign_id=? AND status='queued'", (cid,)
                )
                or {}
            ).get("n")
            or 0
        )
        core.ex(
            "UPDATE jobs SET status='skipped' WHERE campaign_id=? AND status='queued'", (cid,)
        )
        core.ex(
            "UPDATE campaigns SET status='done', finished_at=? WHERE id=? AND user_id=?",
            (now, cid, ctx.user_id),
        )
    core.log_event(
        ctx.user_id,
        "campaign_stopped",
        f"Campanha encerrada: {camp['name']}",
        campaign_id=cid,
        skipped=pending,
    )
    return 200, {"campaign": _public(_campaign_row(ctx.user_id, cid), _stats(cid))}


@core.post(r"/api/app/campaigns/(?P<id>\d+)/hangup")
def hangup_job(ctx):
    cid = int(ctx.path_params["id"])
    _campaign_row(ctx.user_id, cid)
    job_id = _as_int((ctx.body or {}).get("job_id"))
    job = core.q1(
        "SELECT * FROM jobs WHERE id=? AND campaign_id=? AND user_id=?",
        (job_id, cid, ctx.user_id),
    )
    if not job:
        raise core.HttpError(404, "Ligacao nao encontrada nesta campanha", "not_found")
    core.ex("UPDATE jobs SET error='campaign_hangup' WHERE id=?", (job_id,))
    core.log_event(
        ctx.user_id,
        "campaign_hangup",
        "Desligar solicitado pelo painel",
        campaign_id=cid,
        job_id=job_id,
        contact_id=job["contact_id"],
    )
    return 200, {"ok": True}


# ---------------------------------------------------------------------------
# exportacao
# ---------------------------------------------------------------------------
@core.get(r"/api/app/campaigns/(?P<id>\d+)/export\.csv")
def export_csv(ctx):
    cid = int(ctx.path_params["id"])
    camp = _campaign_row(ctx.user_id, cid)
    rows = core.q(
        """
        SELECT ct.name          AS contato,
               ct.phone         AS telefone,
               j.result         AS resultado,
               j.ring_ms        AS toque_ms,
               j.listened_ms    AS ouviu_ms,
               j.ended_at       AS terminou_em
          FROM jobs j
          LEFT JOIN contacts ct ON ct.id = j.contact_id
         WHERE j.campaign_id=? AND j.user_id=?
         ORDER BY j.position, j.id
        """,
        (cid, ctx.user_id),
    )
    for row in rows:
        row["resultado"] = core.result_label(row["resultado"]) if row["resultado"] else ""
        row["telefone"] = core.normalize_phone(row.get("telefone") or "")
    csv = core.to_csv(
        rows,
        ["contato", "telefone", "resultado", "toque_ms", "ouviu_ms", "terminou_em"],
    )
    filename = "campanha-%d.csv" % cid
    core.log_event(
        ctx.user_id, "campaign_export", f"CSV exportado: {camp['name']}", campaign_id=cid
    )
    return 200, core.Raw(
        csv.encode("utf-8"),
        "text/csv; charset=utf-8",
        {"Content-Disposition": f'attachment; filename="{filename}"'},
    )
