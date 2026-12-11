"""Ligacoes: lista, detalhe, gravacao e transcricao.

As gravacoes chegam pela extensao em PCM int16 (ver app/recording.py) e ficam
como WAV em data/uploads/recordings. Aqui o painel lista as chamadas, toca o
audio (faixa misturada ou uma das pontas separadas) e transcreve quando existe
um provedor de fala configurado em Conta.

Rotas:

    GET    /api/app/calls                  lista com filtros e paginacao
    GET    /api/app/calls/<id>             detalhe da ligacao
    GET    /api/app/calls/<id>/recording   WAV (login por ?token=)
    GET    /api/app/calls/<id>/transcript  estado da transcricao
    POST   /api/app/calls/<id>/transcribe  inicia a transcricao
"""
from __future__ import annotations

import datetime as _dt
import json
import os
import threading
import urllib.error
import urllib.request
import uuid

from . import core
from . import recording as rec_store

RESULT_LABEL = {
    "listened": "Ouviu tudo",
    "partial": "Ouviu parte",
    "answered": "Atendeu",
    "no_answer": "Nao atendeu",
    "busy": "Ocupado",
    "not_on_whatsapp": "Sem WhatsApp",
    "talked": "Conversou",
    "hangup_panel": "Desligada",
    "error": "Erro",
}
MAX_PAGE = 200
STT_TIMEOUT = 180


# ---------------------------------------------------------------------------
# utilidades
# ---------------------------------------------------------------------------
def _int(value, default: int = 0) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def _loads(raw, fallback):
    if isinstance(raw, (dict, list)):
        return raw
    if not raw:
        return fallback
    try:
        return json.loads(raw)
    except (TypeError, ValueError):
        return fallback


def _recording(row: dict) -> dict:
    data = _loads(row.get("recording"), {})
    return data if isinstance(data, dict) else {}


def _transcript_state(raw) -> dict:
    data = _loads(raw, None)
    if isinstance(data, dict):
        return data
    if isinstance(data, str) and data.strip():
        return {"status": "done", "text": data, "segments": []}
    return {"status": "none", "segments": [], "text": ""}


def _public_call(row: dict, detailed: bool = False) -> dict:
    rec = _recording(row)
    descr = rec_store.describe(rec)
    state = _transcript_state(row.get("transcript"))
    out = {
        "id": row["id"],
        "job_id": row.get("job_id"),
        "result": row.get("result"),
        "result_label": RESULT_LABEL.get(row.get("result") or "", core.result_label(row.get("result") or "")),
        "ring_ms": _int(row.get("ring_ms")),
        "listened_ms": _int(row.get("listened_ms")),
        "audio_ms": _int(row.get("audio_ms")),
        "duration_ms": descr.get("duration_ms") or _int(row.get("listened_ms")),
        "started_at": row.get("started_at"),
        "ended_at": row.get("ended_at"),
        "contact": {
            "name": row.get("contact_name") or "",
            "phone": row.get("contact_phone") or "",
        },
        "campaign": {
            "id": row.get("campaign_id"),
            "name": row.get("campaign_name") or "",
        },
        "number": {"id": row.get("number_id"), "label": row.get("number_label") or ""},
        "recording": descr,
        "has_recording": bool(descr.get("available")),
        "transcript": {
            "status": state.get("status") or "none",
            "text": state.get("text") or "",
            "segments": state.get("segments") or [],
            "message": state.get("message") or "",
            "provider": state.get("provider") or "",
            "at": state.get("at"),
        },
        "has_transcript": (state.get("status") == "done" and bool((state.get("text") or "").strip())),
    }
    if detailed:
        out["recording"]["tracks"] = {
            "mixed": bool(rec.get("mixed")),
            "remote": bool(rec.get("remote")),
            "local": bool(rec.get("local")),
        }
    return out


def _select(user_id: int) -> str:
    return (
        "SELECT c.*, ct.name AS contact_name, ct.phone AS contact_phone,"
        " cp.name AS campaign_name, n.label AS number_label"
        " FROM calls c"
        " LEFT JOIN contacts ct ON ct.id=c.contact_id"
        " LEFT JOIN campaigns cp ON cp.id=c.campaign_id"
        " LEFT JOIN numbers n ON n.id=c.number_id"
        " WHERE c.user_id=?"
    )


def _call(user_id: int, call_id: int) -> dict:
    row = core.q1(_select(user_id) + " AND c.id=?", (user_id, call_id))
    if not row:
        raise core.HttpError(404, "Ligacao nao encontrada", "not_found")
    return row


# ---------------------------------------------------------------------------
# GET /api/app/calls
# ---------------------------------------------------------------------------
@core.get(r"/api/app/calls")
def list_calls(ctx):
    uid = ctx.user_id
    today = core.today()
    default_from = (_dt.date.fromisoformat(today) - _dt.timedelta(days=29)).isoformat()

    date_from = str(ctx.query.get("from") or default_from)[:10]
    date_to = str(ctx.query.get("to") or today)[:10]
    if date_from > date_to:
        date_from, date_to = date_to, date_from

    where = " AND " + core.local_date("c.ended_at") + " BETWEEN ? AND ?"
    params: list = [uid, date_from, date_to]

    campaign = str(ctx.query.get("campaign_id") or "").strip()
    if campaign.isdigit():
        where += " AND c.campaign_id=?"
        params.append(int(campaign))

    result = str(ctx.query.get("result") or "").strip()
    if result:
        where += " AND c.result=?"
        params.append(result)

    if str(ctx.query.get("recorded") or "") in ("1", "true"):
        where += " AND c.recording IS NOT NULL AND c.recording NOT IN ('','{}')"

    q = str(ctx.query.get("q") or "").strip()
    if q:
        like = "%" + q.replace("%", "") + "%"
        where += " AND (ct.name LIKE ? OR ct.phone LIKE ?)"
        params.extend([like, like])

    limit = min(MAX_PAGE, max(1, _int(ctx.query.get("limit"), 40)))
    offset = max(0, _int(ctx.query.get("offset"), 0))

    rows = core.q(
        _select(uid) + where + " ORDER BY c.ended_at DESC, c.id DESC LIMIT ? OFFSET ?",
        tuple(params) + (limit + 1, offset),
    )
    has_more = len(rows) > limit
    items = [_public_call(row) for row in rows[:limit]]

    totals_row = core.q1(
        "SELECT COUNT(*) AS calls,"
        " COALESCE(SUM(CASE WHEN c.recording IS NOT NULL AND c.recording NOT IN ('','{}')"
        "   THEN 1 ELSE 0 END),0) AS recorded,"
        " COALESCE(SUM(CASE WHEN c.transcript IS NOT NULL AND c.transcript<>''"
        "   THEN 1 ELSE 0 END),0) AS transcribed"
        " FROM calls c LEFT JOIN contacts ct ON ct.id=c.contact_id WHERE c.user_id=?"
        + where,
        tuple(params),
    ) or {}

    return 200, {
        "from": date_from,
        "to": date_to,
        "calls": items,
        "totals": {
            "calls": _int(totals_row.get("calls")),
            "recorded": _int(totals_row.get("recorded")),
            "transcribed": _int(totals_row.get("transcribed")),
        },
        "offset": offset,
        "limit": limit,
        "has_more": has_more,
    }


# ---------------------------------------------------------------------------
# GET /api/app/calls/<id>
# ---------------------------------------------------------------------------
@core.get(r"/api/app/calls/(?P<id>\d+)")
def call_detail(ctx):
    row = _call(ctx.user_id, int(ctx.path_params["id"]))
    return 200, {"call": _public_call(row, detailed=True)}


# ---------------------------------------------------------------------------
# GET /api/app/calls/<id>/recording
# ---------------------------------------------------------------------------
@core.get(r"/api/app/calls/(?P<id>\d+)/recording", login=False)
def call_recording(ctx):
    token = (ctx.query.get("token") or ctx.token or "").strip()
    user = core.user_from_token(token)
    if not user:
        raise core.HttpError(401, "Sessao expirada. Entre de novo.", "unauthenticated")

    row = _call(int(user["id"]), int(ctx.path_params["id"]))
    rec = _loads(row.get("recording"), {})
    kind = str(ctx.query.get("track") or "mixed").strip().lower()
    if kind not in ("mixed", "remote", "local"):
        kind = "mixed"

    full = rec_store.absolute(kind, rec)
    if not full and kind != "mixed":
        full = rec_store.absolute("mixed", rec)
    if not full:
        raise core.HttpError(404, "Esta ligacao nao tem gravacao.", "no_recording")

    with open(full, "rb") as fh:
        data = fh.read()
    name = f"ligacao-{row['id']}-{kind}.wav"
    return 200, core.Raw(
        data,
        "audio/wav",
        {
            "Content-Disposition": f'inline; filename="{name}"',
            "Cache-Control": "private, max-age=600",
            "Accept-Ranges": "none",
        },
    )


# ---------------------------------------------------------------------------
# transcricao
# ---------------------------------------------------------------------------
def _settings(user_id: int) -> dict:
    return core.q1("SELECT * FROM settings WHERE user_id=?", (user_id,)) or {}


def _multipart(fields: dict, file_field: str, filename: str, data: bytes, ctype: str):
    boundary = "----vocalis" + uuid.uuid4().hex
    out = bytearray()
    for key, value in fields.items():
        if value is None or value == "":
            continue
        out += f"--{boundary}\r\n".encode()
        out += f'Content-Disposition: form-data; name="{key}"\r\n\r\n'.encode()
        out += str(value).encode("utf-8") + b"\r\n"
    out += f"--{boundary}\r\n".encode()
    out += (
        f'Content-Disposition: form-data; name="{file_field}"; filename="{filename}"\r\n'
        f"Content-Type: {ctype}\r\n\r\n"
    ).encode()
    out += data + b"\r\n"
    out += f"--{boundary}--\r\n".encode()
    return bytes(out), "multipart/form-data; boundary=" + boundary


def _stt(url: str, key: str, model: str, path: str) -> str:
    """Chama um endpoint compativel com /audio/transcriptions (OpenAI/Whisper)."""
    with open(path, "rb") as fh:
        audio = fh.read()
    if len(audio) > 24 * 1024 * 1024:
        raise RuntimeError("faixa grande demais para transcrever")
    body, ctype = _multipart(
        {"model": model, "language": "pt", "response_format": "json", "temperature": "0"},
        "file",
        os.path.basename(path),
        audio,
        "audio/wav",
    )
    headers = {"Content-Type": ctype, "Accept": "application/json"}
    if key:
        headers["Authorization"] = "Bearer " + key
    req = urllib.request.Request(url, data=body, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=STT_TIMEOUT) as res:
            raw = res.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as exc:
        detail = ""
        try:
            detail = exc.read().decode("utf-8", "replace")[:200]
        except Exception:
            detail = ""
        raise RuntimeError(f"provedor respondeu {exc.code} {detail}".strip())
    except Exception as exc:
        raise RuntimeError(str(exc)[:200])
    try:
        data = json.loads(raw)
    except ValueError:
        return raw.strip()[:20000]
    if isinstance(data, dict):
        text = data.get("text") or data.get("transcription") or ""
        if not text and isinstance(data.get("segments"), list):
            text = " ".join(str(s.get("text") or "").strip() for s in data["segments"]).strip()
        return str(text).strip()[:20000]
    return str(data)[:20000]


def _save_transcript(call_id: int, state: dict) -> None:
    state["at"] = core.now_iso()
    core.ex(
        "UPDATE calls SET transcript=? WHERE id=?",
        (json.dumps(state, ensure_ascii=False), call_id),
    )


def _run_transcription(call_id: int, user_id: int, row: dict, cfg: dict) -> None:
    rec = _loads(row.get("recording"), {})
    segments: list[dict] = []
    used: list[str] = []
    try:
        tracks = [("client", "remote"), ("agent", "local")]
        for speaker, kind in tracks:
            path = rec_store.absolute(kind, rec)
            if not path:
                continue
            text = _stt(cfg["url"], cfg["key"], cfg["model"], path)
            used.append(kind)
            if text:
                segments.append({"speaker": speaker, "text": text, "start_ms": 0})
        if not segments:
            path = rec_store.absolute("mixed", rec)
            if not path:
                raise RuntimeError("gravacao indisponivel")
            text = _stt(cfg["url"], cfg["key"], cfg["model"], path)
            used.append("mixed")
            if text:
                segments.append({"speaker": "call", "text": text, "start_ms": 0})
        text = " ".join(s["text"] for s in segments).strip()
        _save_transcript(call_id, {
            "status": "done",
            "text": text,
            "segments": segments,
            "message": "" if text else "O provedor nao devolveu texto.",
            "provider": cfg["url"],
            "tracks": used,
        })
        core.log_event(user_id, "call_transcript", "Gravacao transcrita", call_id=call_id, chars=len(text))
    except Exception as exc:
        _save_transcript(call_id, {
            "status": "error",
            "text": "",
            "segments": [],
            "message": str(exc)[:300],
            "provider": cfg["url"],
        })
        core.log_event(user_id, "call_transcript", "Falha na transcricao", call_id=call_id, error=str(exc)[:200])


@core.post(r"/api/app/calls/(?P<id>\d+)/transcribe")
def transcribe(ctx):
    uid = ctx.user_id
    row = _call(uid, int(ctx.path_params["id"]))
    rec = _loads(row.get("recording"), {})
    if not rec_store.describe(rec).get("available"):
        raise core.HttpError(400, "Esta ligacao nao tem gravacao para transcrever.", "no_recording")

    settings = _settings(uid)
    url = str(settings.get("stt_url") or "").strip()
    if not url:
        raise core.HttpError(
            400,
            "Configure a transcricao em Conta (URL compativel com /audio/transcriptions).",
            "stt_not_configured",
        )

    state = _transcript_state(row.get("transcript"))
    if state.get("status") == "running":
        return 200, {"ok": True, "call": _public_call(row), "started": False}

    _save_transcript(row["id"], {
        "status": "running",
        "text": state.get("text") or "",
        "segments": state.get("segments") or [],
        "message": "Transcrevendo…",
        "provider": url,
    })
    cfg = {
        "url": url,
        "key": str(settings.get("stt_key") or "").strip(),
        "model": str(settings.get("stt_model") or "whisper-1").strip() or "whisper-1",
    }
    thread = threading.Thread(
        target=_run_transcription,
        args=(row["id"], uid, row, cfg),
        name=f"stt-call-{row['id']}",
        daemon=True,
    )
    thread.start()
    fresh = _call(uid, row["id"])
    return 202, {"ok": True, "call": _public_call(fresh), "started": True}


@core.get(r"/api/app/calls/(?P<id>\d+)/transcript")
def transcript(ctx):
    row = _call(ctx.user_id, int(ctx.path_params["id"]))
    state = _transcript_state(row.get("transcript"))
    return 200, {
        "id": row["id"],
        "has_recording": rec_store.describe(_loads(row.get("recording"), {})).get("available", False),
        "transcript": state,
    }
