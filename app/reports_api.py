"""Relatorios, dashboard ao vivo e CRM do Vocalis Call.

Implementa as rotas do CONTRATO.md atribuidas ao agent D:

    GET /api/app/dashboard/summary
    GET /api/app/dashboard/live
    GET /api/app/reports?from=&to=&campaign_id=
    GET /api/app/crm?filter=&q=

Toda a agregacao acontece no SQLite; o Python apenas preenche as lacunas de
dias/horas da serie e monta os rotulos de resultado.
"""
from __future__ import annotations

import datetime as _dt
import json

from . import core

# Resultados que significam "a pessoa atendeu".
ANSWERED_RESULTS = ("listened", "partial", "answered", "talked")

# Os oito desfechos canonicos exibidos no relatorio.
REPORT_RESULTS = (
    "listened",
    "partial",
    "answered",
    "no_answer",
    "busy",
    "not_on_whatsapp",
    "talked",
    "hangup_panel",
)

# Filtros aceitos pelo CRM -> condicao SQL sobre contacts.last_result.
CRM_FILTERS = {
    "all": "",
    "listened": "last_result='listened'",
    "no_answer": "last_result='no_answer'",
    "busy": "last_result='busy'",
    "talked": "last_result='talked'",
    "partial": "last_result='partial'",
    "answered": "last_result='answered'",
}

_MAX_SERIES_DAYS = 400
_WORKER_WINDOW_SECONDS = 90


# ---------------------------------------------------------------------------
# Utilidades
# ---------------------------------------------------------------------------
def _int(value, default: int = 0) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def _pct(part, whole) -> float:
    """Percentual arredondado em uma casa, sem estourar com divisor zero."""
    whole = float(whole or 0)
    if whole <= 0:
        return 0.0
    return round((float(part or 0) / whole) * 100.0, 1)


def _date(value, fallback: str) -> str:
    try:
        return _dt.date.fromisoformat(str(value).strip()).isoformat()
    except (TypeError, ValueError):
        return fallback


def _days_between(start: str, end: str) -> list[str] | None:
    """Lista de dias ISO de start..end, ou None quando o intervalo e absurdo."""
    try:
        a = _dt.date.fromisoformat(start)
        b = _dt.date.fromisoformat(end)
    except ValueError:
        return None
    span = (b - a).days
    if span < 0 or span > _MAX_SERIES_DAYS:
        return None
    return [(a + _dt.timedelta(days=i)).isoformat() for i in range(span + 1)]


def _answered_case(column: str = "result") -> str:
    values = ",".join("'%s'" % r for r in ANSWERED_RESULTS)
    return f"CASE WHEN {column} IN ({values}) THEN 1 ELSE 0 END"


def _parse_json(raw) -> dict:
    try:
        data = json.loads(raw or "{}")
        return data if isinstance(data, dict) else {}
    except (TypeError, ValueError):
        return {}


def _parse_tags(raw) -> list[str]:
    if isinstance(raw, (list, tuple)):
        return [str(t).strip() for t in raw if str(t).strip()]
    return [t.strip() for t in str(raw or "").split(",") if t.strip()]


def _number_label(row: dict) -> str:
    return row.get("number_label") or row.get("number_phone") or ""


# ---------------------------------------------------------------------------
# GET /api/app/dashboard/summary
# ---------------------------------------------------------------------------
@core.get(r"/api/app/dashboard/summary")
def dashboard_summary(ctx):
    uid = ctx.user_id
    today = core.today()

    # periodo do painel: hoje, ontem, 7 ou 30 dias
    today_date = _dt.date.fromisoformat(today)
    period = str(ctx.query.get("range") or ctx.query.get("periodo") or "hoje").strip().lower()
    windows = {
        "hoje": 1,
        "ontem": 1,
        "7d": 7,
        "30d": 30,
    }
    if period not in windows:
        period = "hoje"
    span = windows[period]
    if period == "hoje":
        start = end = today
        prev_start = prev_end = (today_date - _dt.timedelta(days=1)).isoformat()
        previous_label = "vs. ontem"
        range_label = "hoje"
    elif period == "ontem":
        end = (today_date - _dt.timedelta(days=1)).isoformat()
        start = end
        prev_end = (today_date - _dt.timedelta(days=2)).isoformat()
        prev_start = prev_end
        previous_label = "vs. anteontem"
        range_label = "ontem"
    else:
        start = (today_date - _dt.timedelta(days=span - 1)).isoformat()
        end = today
        prev_end = (today_date - _dt.timedelta(days=span)).isoformat()
        prev_start = (today_date - _dt.timedelta(days=span * 2 - 1)).isoformat()
        previous_label = f"vs. {span} dias anteriores"
        range_label = f"ultimos {span} dias"

    cutoff = (
        _dt.datetime.now(_dt.timezone.utc) - _dt.timedelta(seconds=_WORKER_WINDOW_SECONDS)
    ).replace(microsecond=0).isoformat()
    worker = core.q1(
        "SELECT COUNT(*) AS n FROM numbers WHERE user_id=? AND last_seen IS NOT NULL AND last_seen>=?",
        (uid, cutoff),
    ) or {}
    online = core.q1(
        "SELECT COUNT(*) AS n FROM numbers WHERE user_id=? AND status='open'",
        (uid,),
    ) or {}

    active = core.q1(
        "SELECT id,name,status,kind,list_id,audio_id,number_id,created_at "
        "FROM campaigns WHERE user_id=? AND status='running' AND single_call=0"
        " ORDER BY id DESC LIMIT 1",
        (uid,),
    )

    answered_case = _answered_case()
    # calls e jobs: a mesma ligacao pode estar registrada nos dois lugares
    kpi_sql = f"""
        WITH base AS (
            SELECT c.id, c.result, c.ring_ms
              FROM calls c
             WHERE c.user_id=? AND {core.local_date("c.ended_at")} BETWEEN ? AND ?
            UNION ALL
            SELECT j.id, j.result, j.ring_ms
              FROM jobs j
             WHERE j.user_id=? AND j.status='done'
               AND {core.local_date("j.ended_at")} BETWEEN ? AND ?
               AND NOT EXISTS (SELECT 1 FROM calls c2 WHERE c2.job_id=j.id AND c2.user_id=j.user_id)
        )
        SELECT COUNT(*) AS calls,
               COALESCE(SUM(%s),0) AS answered,
               COALESCE(SUM(CASE WHEN result='listened' THEN 1 ELSE 0 END),0) AS listened,
               AVG(CASE WHEN ring_ms>0 THEN ring_ms END) AS avg_ring
          FROM base
        """ % answered_case
    kpi_row = core.q1(kpi_sql, (uid, start, end, uid, start, end)) or {}
    prev_row = core.q1(kpi_sql, (uid, prev_start, prev_end, uid, prev_start, prev_end)) or {}
    total_row = core.q1("SELECT COUNT(*) AS n FROM calls WHERE user_id=?", (uid,)) or {}

    calls_today = _int(kpi_row.get("calls"))
    job_row = core.q1(
        "SELECT"
        " COALESCE(SUM(CASE WHEN status='done' THEN 1 ELSE 0 END),0) AS done,"
        " COALESCE(SUM(CASE WHEN status IN ('skipped','failed') THEN 1 ELSE 0 END),0) AS missed"
        " FROM jobs WHERE user_id=?"
        f" AND ({core.local_date('created_at')} BETWEEN ? AND ?"
        f" OR {core.local_date('ended_at')} BETWEEN ? AND ?)",
        (uid, start, end, start, end),
    ) or {}
    pending_row = core.q1(
        "SELECT COUNT(*) AS n FROM jobs WHERE user_id=? AND status IN ('queued','running')",
        (uid,),
    ) or {}
    made = _int(job_row.get("done"))
    missed = _int(job_row.get("missed"))
    pending = _int(pending_row.get("n"))
    not_made = missed + pending
    batch = made + not_made
    completion = _pct(made, batch) if batch else 0.0

    score = int(round(
        _pct(kpi_row.get("answered"), calls_today) * 0.5
        + _pct(kpi_row.get("listened"), calls_today) * 0.3
        + completion * 0.2
    )) if calls_today else 0
    if score >= 85:
        grade = "Excelente"
    elif score >= 70:
        grade = "Bom"
    elif score >= 50:
        grade = "Regular"
    else:
        grade = "Baixo"

    kpis = {
        "calls_today": calls_today,
        "answered_count": _int(kpi_row.get("answered")),
        "answered_rate": _pct(kpi_row.get("answered"), calls_today),
        "listened_rate": _pct(kpi_row.get("listened"), calls_today),
        "avg_ring_ms": int(round(float(kpi_row.get("avg_ring") or 0))),
        "calls_total": _int(total_row.get("n")),
        "calls_made": made,
        "calls_not_made": not_made,
        "queue_pending": pending,
        "completion_rate": completion,
        "score": score,
        "score_grade": grade,
    }

    # serie do ritmo: acompanha o periodo escolhido, com no minimo 7 dias
    chart_days = max(span, 7)
    first_day = (
        _dt.date.fromisoformat(end) - _dt.timedelta(days=chart_days - 1)
    ).isoformat()
    grouped = core.q(
        f"SELECT {core.local_date('ended_at')} AS day, COUNT(*) AS calls,"
        f" COALESCE(SUM({answered_case}),0) AS answered "
        f"FROM calls WHERE user_id=? AND {core.local_date('ended_at')} BETWEEN ? AND ? "
        "GROUP BY day ORDER BY day",
        (uid, first_day, end),
    )
    by_day = {r["day"]: r for r in grouped}
    series = []
    for day in _days_between(first_day, end) or []:
        row = by_day.get(day) or {}
        series.append({
            "day": day,
            "calls": _int(row.get("calls")),
            "answered": _int(row.get("answered")),
        })

    recent_rows = core.q(
        "SELECT c.id, c.result, c.ended_at,"
        " ct.name AS contact_name, ct.phone AS contact_phone, ct.photo_url AS contact_photo,"
        " cp.name AS campaign_name "
        "FROM calls c "
        "LEFT JOIN contacts ct ON ct.id=c.contact_id "
        "LEFT JOIN campaigns cp ON cp.id=c.campaign_id "
        "WHERE c.user_id=? AND " + core.local_date("c.ended_at") + " BETWEEN ? AND ?"
        " ORDER BY c.ended_at DESC, c.id DESC LIMIT 8",
        (uid, start, end),
    )
    token = (ctx.token or "").strip()
    recent = [{
        "id": r["id"],
        "contact": {
            "name": r.get("contact_name") or "",
            "phone": r.get("contact_phone") or "",
            "photo": (
                (r.get("contact_photo") or "")
                + ("&" if "?" in (r.get("contact_photo") or "") else "?")
                + "token=" + token
            ) if r.get("contact_photo") and token else "",
        },
        "result": r.get("result"),
        "ended_at": r.get("ended_at"),
        "campaign": {"name": r.get("campaign_name") or ""},
    } for r in recent_rows]

    result_rows = core.q(
        "SELECT COALESCE(result,'') AS result, COUNT(*) AS n FROM calls"
        " WHERE user_id=? AND " + core.local_date("ended_at") + " BETWEEN ? AND ?"
        " GROUP BY COALESCE(result,'') ORDER BY n DESC",
        (uid, start, end),
    )
    results = [{
        "result": r.get("result") or "",
        "label": core.result_label(r.get("result") or ""),
        "count": _int(r.get("n")),
    } for r in result_rows]

    campaign_rows = core.q(
        "SELECT cp.id, cp.name, cp.status, cp.created_at, cp.single_call,"
        " COUNT(j.id) AS total,"
        " COALESCE(SUM(CASE WHEN j.ended_at IS NOT NULL"
        "   OR j.status NOT IN ('queued','running') THEN 1 ELSE 0 END),0) AS done "
        "FROM campaigns cp LEFT JOIN jobs j ON j.campaign_id=cp.id "
        "WHERE cp.user_id=? AND cp.single_call=0 GROUP BY cp.id ORDER BY cp.id DESC LIMIT 14",
        (uid,),
    )
    campaigns = []
    for r in campaign_rows:
        total = _int(r.get("total"))
        done = _int(r.get("done"))
        campaigns.append({
            "id": r["id"],
            "name": r.get("name") or "",
            "status": r.get("status") or "draft",
            "single_call": _int(r.get("single_call")),
            "total": total,
            "done": done,
            "progress": int(round(done / total * 100)) if total else 0,
        })

    return 200, {
        "worker_online": _int(worker.get("n")) > 0,
        "numbers_online": _int(online.get("n")),
        "active_campaign": active,
        "range": period,
        "range_label": range_label,
        "chart_days": chart_days,
        "previous_label": previous_label,
        "period": {"start": start, "end": end, "previous_start": prev_start, "previous_end": prev_end},
        "previous": {
            "calls": _int(prev_row.get("calls")),
            "answered": _int(prev_row.get("answered")),
            "answered_rate": _pct(prev_row.get("answered"), _int(prev_row.get("calls")) or 0),
        },
        "kpis": kpis,
        "series": series,
        "results": results,
        "recent": recent,
        "campaigns": campaigns,
    }


# ---------------------------------------------------------------------------
# GET /api/app/dashboard/live
# ---------------------------------------------------------------------------
@core.get(r"/api/app/dashboard/live")
def dashboard_live(ctx):
    uid = ctx.user_id
    token = (ctx.token or "").strip()
    campaign = core.q1(
        "SELECT id,name FROM campaigns WHERE user_id=? AND status='running' ORDER BY id DESC LIMIT 1",
        (uid,),
    )
    if not campaign:
        return 200, {"calls": [], "next": None, "queue": {"queued": 0}}

    rows = core.q(
        "SELECT j.id AS job_id, j.started_at, j.listened_ms, j.audio_ms, j.ring_ms,"
        " ct.id AS contact_id, ct.name AS contact_name, ct.phone AS contact_phone,"
        " ct.photo_url AS contact_photo,"
        " n.label AS number_label, n.phone AS number_phone,"
        " cp.id AS campaign_id, cp.name AS campaign_name "
        "FROM jobs j "
        "JOIN contacts ct ON ct.id=j.contact_id "
        "LEFT JOIN campaigns cp ON cp.id=j.campaign_id "
        "LEFT JOIN numbers n ON n.id=COALESCE(j.number_id, cp.number_id) "
        "WHERE j.user_id=? AND j.campaign_id=? AND j.status='running' "
        "ORDER BY j.started_at ASC, j.id ASC",
        (uid, campaign["id"]),
    )

    def photo_with_token(raw: str) -> str:
        raw = str(raw or "").strip()
        if not raw or not token:
            return ""
        return raw + ("&" if "?" in raw else "?") + "token=" + token

    calls = []
    for r in rows:
        listened = _int(r.get("listened_ms"))
        audio = _int(r.get("audio_ms"))
        answered = listened > 0 or audio > 0
        calls.append({
            "job_id": r["job_id"],
            "contact": {
                "id": r.get("contact_id"),
                "name": r.get("contact_name") or "",
                "phone": r.get("contact_phone") or "",
                "photo": photo_with_token(r.get("contact_photo")),
            },
            "campaign": {
                "id": r.get("campaign_id") or campaign["id"],
                "name": r.get("campaign_name") or campaign.get("name") or "",
            },
            "number": {
                "label": r.get("number_label") or "",
                "phone": r.get("number_phone") or "",
            },
            "phase": "answered" if answered else "ringing",
            "answered_at": r.get("started_at") if answered else None,
            "audio_ms": audio,
            "position_ms": listened,
        })

    next_row = core.q1(
        "SELECT j.id, ct.id AS contact_id, ct.name AS contact_name,"
        " ct.phone AS contact_phone, ct.photo_url AS contact_photo,"
        " (SELECT COUNT(*) FROM jobs j2 WHERE j2.campaign_id=j.campaign_id"
        "   AND j2.status='queued' AND j2.id<j.id) AS ahead"
        " FROM jobs j JOIN contacts ct ON ct.id=j.contact_id"
        " WHERE j.campaign_id=? AND j.status='queued' ORDER BY j.id ASC LIMIT 1",
        (campaign["id"],),
    )
    queued_row = core.q1(
        "SELECT COUNT(*) AS n FROM jobs WHERE campaign_id=? AND status='queued'",
        (campaign["id"],),
    )
    next_up = None
    if next_row:
        next_up = {
            "job_id": next_row["id"],
            "contact": {
                "id": next_row.get("contact_id"),
                "name": next_row.get("contact_name") or "",
                "phone": next_row.get("contact_phone") or "",
                "photo": photo_with_token(next_row.get("contact_photo")),
            },
            "position": _int(next_row.get("ahead")) + 1,
        }

    return 200, {
        "calls": calls,
        "campaign": {"id": campaign["id"], "name": campaign.get("name") or ""},
        "queue": {"queued": _int(queued_row.get("n") if queued_row else 0)},
        "next": next_up,
    }


# ---------------------------------------------------------------------------
# GET /api/app/dashboard/mirror
# Espelho do celular: o que a extensao esta fazendo agora, quanto falta e
# em quanto tempo termina. Uma consulta so para o painel nao pesar.
# ---------------------------------------------------------------------------
@core.get(r"/api/app/dashboard/mirror")
def dashboard_mirror(ctx):
    uid = ctx.user_id
    token = (ctx.token or "").strip()

    def photo_url(raw) -> str:
        raw = str(raw or "").strip()
        if not raw or not token:
            return ""
        return raw + ("&" if "?" in raw else "?") + "token=" + token

    number = core.q1(
        "SELECT id, label, phone, status, last_seen, inbound_hook, wa_name, diag"
        " FROM numbers WHERE user_id=?"
        " ORDER BY CASE WHEN status='open' THEN 0 ELSE 1 END, id DESC LIMIT 1",
        (uid,),
    ) or {}

    campaign = core.q1(
        "SELECT id, name, status, audio_id, interval_sec, ring_ms,"
        " burst_size, burst_pause_sec, burst_count, burst_until"
        " FROM campaigns WHERE user_id=?"
        " ORDER BY CASE status WHEN 'running' THEN 0 WHEN 'paused' THEN 1"
        " WHEN 'draft' THEN 2 ELSE 3 END, id DESC LIMIT 1",
        (uid,),
    )

    version = ""
    try:
        diag_raw = str(number.get("diag") or "").strip()
        if diag_raw.startswith("{"):
            version = str((json.loads(diag_raw.split("|")[0].strip()) or {}).get("v") or "")
    except Exception:
        version = ""

    result = {
        "number": {
            "label": number.get("label") or "",
            "phone": core.normalize_phone(str(number.get("phone") or "")),
            "status": number.get("status") or "offline",
            "last_seen": number.get("last_seen"),
            "hook": _int(number.get("inbound_hook")),
            "version": version,
        },
        "campaign": None,
        "counts": {"total": 0, "done": 0, "queued": 0, "answered": 0, "listened": 0, "missed": 0},
        "progress": 0,
        "interval_seconds": 0,
        "avg_seconds": 0,
        "cycle_seconds": 0,
        "eta_seconds": None,
        "eta_100_seconds": None,
        "to_hundred": None,
        "burst": {"size": 0, "pause_seconds": 0, "left_seconds": 0, "count": 0},
        "current": None,
        "next": None,
        "recent": [],
        "generated_at": core.now_iso(),
    }
    if not campaign:
        return 200, result

    cid = campaign["id"]
    counts = core.q1(
        "SELECT COUNT(*) AS total,"
        " COALESCE(SUM(CASE WHEN status='done' THEN 1 ELSE 0 END),0) AS done,"
        " COALESCE(SUM(CASE WHEN status='queued' THEN 1 ELSE 0 END),0) AS queued,"
        " COALESCE(SUM(CASE WHEN status='done' AND result IN"
        "   ('listened','partial','answered','talked') THEN 1 ELSE 0 END),0) AS answered,"
        " COALESCE(SUM(CASE WHEN status='done' AND result='listened' THEN 1 ELSE 0 END),0) AS listened,"
        " COALESCE(SUM(CASE WHEN status IN ('skipped','failed') THEN 1 ELSE 0 END),0) AS missed"
        " FROM jobs WHERE user_id=? AND campaign_id=?",
        (uid, cid),
    ) or {}
    total = _int(counts.get("total"))
    done = _int(counts.get("done"))
    queued = _int(counts.get("queued"))
    answered = _int(counts.get("answered"))
    listened = _int(counts.get("listened"))
    missed = _int(counts.get("missed"))

    avg_row = core.q1(
        "SELECT AVG(COALESCE(ring_ms,0) + COALESCE(listened_ms,0)) AS ms"
        " FROM jobs WHERE user_id=? AND campaign_id=? AND status='done'",
        (uid, cid),
    ) or {}
    avg_seconds = int(round(_int(avg_row.get("ms")) / 1000.0))
    if avg_seconds <= 0:
        avg_seconds = int(round(_int(campaign.get("ring_ms")) / 1000.0)) or 25
    interval_seconds = _int(campaign.get("interval_sec"))
    cycle_seconds = interval_seconds + avg_seconds
    burst_size = _int(campaign.get("burst_size"))
    burst_pause = _int(campaign.get("burst_pause_sec"))
    if burst_size <= 0:
        burst_pause = 0

    def with_breaks(count: int) -> int:
        """Ligacoes x ciclo + as pausas de ritmo no meio do caminho."""
        total = count * cycle_seconds
        if burst_size > 0 and burst_pause > 0 and count:
            total += (count // burst_size) * burst_pause
        return total

    eta = with_breaks(queued) if queued else None
    # quanto falta para o 100o contato: 100 menos os ja concluidos
    to_hundred = max(0, 100 - done)
    eta_100 = with_breaks(to_hundred) if to_hundred else 0

    burst_left = 0
    until_raw = str(campaign.get("burst_until") or "").strip()
    if until_raw:
        try:
            until = _dt.datetime.fromisoformat(until_raw.replace("Z", "+00:00"))
            if until.tzinfo is None:
                until = until.replace(tzinfo=_dt.timezone.utc)
            burst_left = max(0, int((until - _dt.datetime.now(_dt.timezone.utc)).total_seconds()))
        except Exception:
            burst_left = 0

    current_row = core.q1(
        "SELECT j.id AS job_id, j.started_at, j.listened_ms, j.audio_ms,"
        " ct.id AS contact_id, ct.name AS contact_name, ct.phone AS contact_phone,"
        " ct.photo_url AS contact_photo"
        " FROM jobs j LEFT JOIN contacts ct ON ct.id=j.contact_id"
        " WHERE j.user_id=? AND j.campaign_id=? AND j.status='running'"
        " ORDER BY j.id DESC LIMIT 1",
        (uid, cid),
    )
    current = None
    if current_row:
        heard = _int(current_row.get("listened_ms")) or _int(current_row.get("audio_ms"))
        current = {
            "job_id": current_row["job_id"],
            "contact": {
                "id": current_row.get("contact_id"),
                "name": current_row.get("contact_name") or "",
                "phone": current_row.get("contact_phone") or "",
                "photo": photo_url(current_row.get("contact_photo")),
            },
            "answered": heard > 0,
            "started_at": current_row.get("started_at"),
        }

    next_row = core.q1(
        "SELECT ct.name AS contact_name, ct.phone AS contact_phone"
        " FROM jobs j LEFT JOIN contacts ct ON ct.id=j.contact_id"
        " WHERE j.user_id=? AND j.campaign_id=? AND j.status='queued'"
        " ORDER BY j.id ASC LIMIT 1",
        (uid, cid),
    )

    recent_rows = core.q(
        "SELECT j.result, j.ended_at, ct.name AS contact_name, ct.phone AS contact_phone"
        " FROM jobs j LEFT JOIN contacts ct ON ct.id=j.contact_id"
        " WHERE j.user_id=? AND j.campaign_id=? AND j.status='done' AND j.ended_at IS NOT NULL"
        " ORDER BY j.ended_at DESC, j.id DESC LIMIT 4",
        (uid, cid),
    )

    result.update({
        "campaign": {
            "id": cid,
            "name": campaign.get("name") or "",
            "status": campaign.get("status") or "draft",
        },
        "counts": {
            "total": total,
            "done": done,
            "queued": queued,
            "answered": answered,
            "listened": listened,
            "missed": missed,
        },
        "progress": int(round(done / total * 100)) if total else 0,
        "interval_seconds": interval_seconds,
        "avg_seconds": avg_seconds,
        "cycle_seconds": cycle_seconds,
        "eta_seconds": eta,
        "eta_100_seconds": eta_100,
        "to_hundred": to_hundred,
        "burst": {
            "size": burst_size,
            "pause_seconds": burst_pause,
            "left_seconds": burst_left,
            "count": _int(campaign.get("burst_count")),
        },
        "current": current,
        "next": {
            "name": (next_row or {}).get("contact_name") or "",
            "phone": core.normalize_phone(str((next_row or {}).get("contact_phone") or "")),
        } if next_row else None,
        "recent": [{
            "result": r.get("result") or "",
            "label": core.result_label(r.get("result") or ""),
            "name": r.get("contact_name") or "",
            "phone": core.normalize_phone(str(r.get("contact_phone") or "")),
            "ended_at": r.get("ended_at"),
        } for r in recent_rows],
    })
    return 200, result


# ---------------------------------------------------------------------------
# GET /api/app/reports
# ---------------------------------------------------------------------------
@core.get(r"/api/app/reports")
def reports(ctx):
    uid = ctx.user_id
    today = core.today()
    default_from = (_dt.date.fromisoformat(today) - _dt.timedelta(days=29)).isoformat()

    date_from = _date(ctx.query.get("from"), default_from)
    date_to = _date(ctx.query.get("to"), today)
    if date_from > date_to:
        date_from, date_to = date_to, date_from

    campaign_id = None
    raw_campaign = str(ctx.query.get("campaign_id") or "").strip()
    if raw_campaign:
        if not raw_campaign.isdigit():
            raise core.HttpError(400, "campanha invalida", "bad_campaign")
        campaign_id = int(raw_campaign)

    where = "user_id=? AND " + core.local_date("ended_at") + " BETWEEN ? AND ?"
    params: list = [uid, date_from, date_to]
    if campaign_id is not None:
        where += " AND campaign_id=?"
        params.append(campaign_id)

    answered_case = _answered_case()
    totals_row = core.q1(
        "SELECT COUNT(*) AS calls,"
        f" COALESCE(SUM({answered_case}),0) AS answered,"
        " COALESCE(SUM(CASE WHEN result='listened' THEN 1 ELSE 0 END),0) AS listened,"
        " AVG(CASE WHEN ring_ms>0 THEN ring_ms END) AS avg_ring,"
        " AVG(CASE WHEN listened_ms>0 THEN listened_ms END) AS avg_listened "
        f"FROM calls WHERE {where}",
        params,
    ) or {}
    totals = {
        "calls": _int(totals_row.get("calls")),
        "answered": _int(totals_row.get("answered")),
        "listened": _int(totals_row.get("listened")),
        "avg_ring_ms": int(round(float(totals_row.get("avg_ring") or 0))),
        "avg_listened_ms": int(round(float(totals_row.get("avg_listened") or 0))),
    }

    # por resultado: os oito canonicos + qualquer outro desfecho gravado
    result_rows = core.q(
        f"SELECT COALESCE(result,'') AS result, COUNT(*) AS count "
        f"FROM calls WHERE {where} GROUP BY result",
        params,
    )
    counts = {r["result"]: _int(r.get("count")) for r in result_rows}
    by_result = [
        {"result": key, "label": core.result_label(key), "count": counts.get(key, 0)}
        for key in REPORT_RESULTS
    ]
    for key, count in sorted(counts.items(), key=lambda kv: kv[1], reverse=True):
        if key and key not in REPORT_RESULTS:
            by_result.append({"result": key, "label": core.result_label(key), "count": count})

    # por dia, preenchendo zeros
    day_rows = core.q(
        f"SELECT {core.local_date('ended_at')} AS day, COUNT(*) AS calls,"
        f" COALESCE(SUM({answered_case}),0) AS answered "
        f"FROM calls WHERE {where} GROUP BY day ORDER BY day",
        params,
    )
    day_map = {r["day"]: r for r in day_rows}
    by_day = []
    filled_days = _days_between(date_from, date_to)
    if filled_days:
        for day in filled_days:
            row = day_map.get(day) or {}
            by_day.append({
                "day": day,
                "calls": _int(row.get("calls")),
                "answered": _int(row.get("answered")),
            })
    else:
        # intervalo longo demais para preencher: devolve apenas os dias com movimento
        by_day = [{
            "day": r["day"],
            "calls": _int(r.get("calls")),
            "answered": _int(r.get("answered")),
        } for r in day_rows]

    # por campanha
    campaign_rows = core.q(
        "SELECT cp.id, cp.name, COUNT(*) AS calls,"
        f" COALESCE(SUM({answered_case.replace('result', 'c.result')}),0) AS answered "
        "FROM calls c JOIN campaigns cp ON cp.id=c.campaign_id "
        f"WHERE c.user_id=? AND {core.local_date('c.ended_at')} BETWEEN ? AND ?"
        + (" AND c.campaign_id=?" if campaign_id is not None else "")
        + " GROUP BY cp.id ORDER BY calls DESC, cp.id DESC",
        params,
    )
    by_campaign = [{
        "id": r["id"],
        "name": r.get("name") or "",
        "calls": _int(r.get("calls")),
        "answered": _int(r.get("answered")),
    } for r in campaign_rows]

    # por hora (0..23), preenchendo zeros
    hour_rows = core.q(
        f"SELECT {core.local_hour('ended_at')} AS hour,"
        " COUNT(*) AS calls "
        f"FROM calls WHERE {where} GROUP BY hour ORDER BY hour",
        params,
    )
    hour_map = {_int(r.get("hour")): _int(r.get("calls")) for r in hour_rows}
    by_hour = [{"hour": h, "calls": hour_map.get(h, 0)} for h in range(24)]

    return 200, {
        "from": date_from,
        "to": date_to,
        "campaign_id": campaign_id,
        "totals": totals,
        "by_result": by_result,
        "by_day": by_day,
        "by_campaign": by_campaign,
        "by_hour": by_hour,
    }


# ---------------------------------------------------------------------------
# GET /api/app/crm
# ---------------------------------------------------------------------------
@core.get(r"/api/app/crm")
def crm(ctx):
    uid = ctx.user_id
    wanted = str(ctx.query.get("filter") or "all").strip().lower()
    if wanted not in CRM_FILTERS:
        raise core.HttpError(400, "filtro invalido", "bad_filter")

    term = str(ctx.query.get("q") or "").strip()
    clauses = ["user_id=?"]
    params: list = [uid]
    condition = CRM_FILTERS[wanted]
    if condition:
        clauses.append(condition)
    if term:
        like = "%" + term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
        digits = "".join(ch for ch in term if ch.isdigit())
        clauses.append(
            "(name LIKE ? ESCAPE '\\' OR phone LIKE ? ESCAPE '\\' OR phone LIKE ? ESCAPE '\\')"
        )
        params.extend([like, like, "%" + digits + "%" if digits else like])

    rows = core.q(
        "SELECT id, name, phone, list_id, last_result, last_called, tags, vars "
        "FROM contacts WHERE " + " AND ".join(clauses) +
        " ORDER BY (last_called IS NULL), last_called DESC, id DESC LIMIT 200",
        params,
    )
    contacts = [{
        "id": r["id"],
        "name": r.get("name") or "",
        "phone": r.get("phone") or "",
        "list_id": r.get("list_id"),
        "last_result": r.get("last_result"),
        "last_called": r.get("last_called"),
        "tags": _parse_tags(r.get("tags")),
        "vars": _parse_json(r.get("vars")),
    } for r in rows]

    counter_row = core.q1(
        "SELECT COUNT(*) AS all_count,"
        " COALESCE(SUM(CASE WHEN last_result='listened' THEN 1 ELSE 0 END),0) AS listened,"
        " COALESCE(SUM(CASE WHEN last_result='no_answer' THEN 1 ELSE 0 END),0) AS no_answer,"
        " COALESCE(SUM(CASE WHEN last_result='busy' THEN 1 ELSE 0 END),0) AS busy,"
        " COALESCE(SUM(CASE WHEN last_result='talked' THEN 1 ELSE 0 END),0) AS talked,"
        " COALESCE(SUM(CASE WHEN last_result='partial' THEN 1 ELSE 0 END),0) AS partial,"
        " COALESCE(SUM(CASE WHEN last_result='answered' THEN 1 ELSE 0 END),0) AS answered "
        "FROM contacts WHERE user_id=?",
        (uid,),
    ) or {}
    counters = {
        "all": _int(counter_row.get("all_count")),
        "listened": _int(counter_row.get("listened")),
        "no_answer": _int(counter_row.get("no_answer")),
        "busy": _int(counter_row.get("busy")),
        "talked": _int(counter_row.get("talked")),
        "partial": _int(counter_row.get("partial")),
        "answered": _int(counter_row.get("answered")),
    }

    return 200, {"contacts": contacts, "counters": counters, "filter": wanted, "q": term}
