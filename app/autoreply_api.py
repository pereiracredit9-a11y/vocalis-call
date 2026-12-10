"""Resposta automatica para quem ligou: mensagem, audio e PDF.

Fluxo:
  1. o painel configura texto, audio, documento, atraso e intervalo;
  2. a extensao avisa quando chega mensagem de um contato;
  3. este modulo decide se aquele contato ja foi chamado por voce e se ja
     recebeu a resposta recentemente;
  4. devolve o conteudo pronto para a extensao enviar no WhatsApp Web.
"""
from __future__ import annotations

import mimetypes
import os

from . import core

MAX_TEXT = 1200
AUDIO_MIME = {
    ".mp3": "audio/mpeg",
    ".ogg": "audio/ogg",
    ".opus": "audio/ogg",
    ".wav": "audio/wav",
    ".m4a": "audio/mp4",
    ".mp4": "audio/mp4",
    ".webm": "audio/webm",
    ".aac": "audio/aac",
}


def _auth(ctx) -> dict:
    user = core.user_from_token(ctx.token or "")
    if not user:
        raise core.HttpError(401, "Sessao expirada. Entre de novo.", "unauthenticated")
    return user


def _as_int(value, default: int = 0) -> int:
    try:
        return int(float(str(value).strip()))
    except Exception:
        return default


def _config(user_id: int) -> dict:
    row = core.q1("SELECT * FROM auto_replies WHERE user_id=?", (user_id,))
    if not row:
        row = {
            "enabled": 0, "text": "", "audio_id": None, "document_id": None,
            "delay_seconds": 15, "repeat_hours": 24, "only_called": 1,
            "updated_at": None,
        }
    return row


def _audio(user_id: int, audio_id) -> dict | None:
    if not audio_id:
        return None
    row = core.q1("SELECT id, name, path FROM audios WHERE id=? AND user_id=?", (int(audio_id), user_id))
    if not row:
        return None
    ext = os.path.splitext(row.get("path") or "")[1].lower()
    return {
        "id": row["id"],
        "name": row["name"] or "Audio",
        "mime": AUDIO_MIME.get(ext, "audio/mpeg"),
        "url": f"/api/app/audios/{row['id']}/file",
    }


def _document(user_id: int, document_id) -> dict | None:
    if not document_id:
        return None
    row = core.q1(
        "SELECT id, name, path, mime, size_bytes FROM documents WHERE id=? AND user_id=?",
        (int(document_id), user_id),
    )
    if not row:
        return None
    mime = row.get("mime") or mimetypes.guess_type(row.get("path") or "")[0] or "application/pdf"
    return {
        "id": row["id"],
        "name": row["name"] or "Documento",
        "mime": mime,
        "size_bytes": int(row.get("size_bytes") or 0),
        "url": f"/api/app/documents/{row['id']}/file",
    }


def _public(user_id: int) -> dict:
    cfg = _config(user_id)
    log = core.q(
        """
        SELECT r.id, r.contact_id, r.chat_id, r.phone, r.sent_at,
               COALESCE(c.name, '') AS contact_name
          FROM auto_reply_log r
          LEFT JOIN contacts c ON c.id = r.contact_id
         WHERE r.user_id=?
         ORDER BY r.id DESC LIMIT 20
        """,
        (user_id,),
    )
    return {
        "config": {
            "enabled": bool(cfg["enabled"]),
            "text": cfg["text"] or "",
            "audio_id": cfg["audio_id"],
            "document_id": cfg["document_id"],
            "delay_seconds": int(cfg["delay_seconds"] or 0),
            "repeat_hours": int(cfg["repeat_hours"] or 0),
            "only_called": bool(cfg["only_called"]),
            "updated_at": cfg.get("updated_at"),
        },
        "audio": _audio(user_id, cfg["audio_id"]),
        "document": _document(user_id, cfg["document_id"]),
        "log": [
            {
                "id": r["id"],
                "contact_id": r["contact_id"],
                "contact_name": r["contact_name"],
                "phone": core.normalize_phone(r["phone"] or ""),
                "sent_at": r["sent_at"],
                "status": r.get("status") or "sent",
                "error": r.get("error") or "",
            }
            for r in log
        ],
    }


@core.get(r"/api/app/autoreply")
def get_autoreply(ctx):
    return 200, _public(ctx.user_id)


@core.post(r"/api/app/autoreply")
def save_autoreply(ctx):
    """Aceita o PUT do navegador (POST tambem, por causa do roteador)."""
    uid = ctx.user_id
    body = ctx.body or {}
    cfg = _config(uid)

    enabled = 1 if body.get("enabled", cfg["enabled"]) in (True, 1, "1", "true", "on") else 0
    text = str(body.get("text", cfg["text"]) or "").strip()[:MAX_TEXT]

    if "audio_id" in body:
        audio_id = _as_int(body.get("audio_id")) or None
        if audio_id:
            _validate("audios", audio_id, uid, "Audio")
    else:
        audio_id = cfg["audio_id"]

    if "document_id" in body:
        document_id = _as_int(body.get("document_id")) or None
        if document_id:
            _validate("documents", document_id, uid, "Documento")
    else:
        document_id = cfg["document_id"]

    delay = min(120, max(0, _as_int(body.get("delay_seconds", cfg["delay_seconds"]), 15)))
    repeat = min(720, max(0, _as_int(body.get("repeat_hours", cfg["repeat_hours"]), 24)))
    only_called = 1 if body.get("only_called", cfg["only_called"]) in (True, 1, "1", "true", "on") else 0

    if enabled and not text and not audio_id and not document_id:
        raise core.HttpError(
            400, "Escreva a mensagem ou escolha um audio/documento antes de ativar.", "empty_reply"
        )

    core.ex(
        """
        INSERT INTO auto_replies(user_id,enabled,text,audio_id,document_id,delay_seconds,repeat_hours,only_called,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?)
        ON CONFLICT(user_id) DO UPDATE SET
            enabled=excluded.enabled, text=excluded.text, audio_id=excluded.audio_id,
            document_id=excluded.document_id, delay_seconds=excluded.delay_seconds,
            repeat_hours=excluded.repeat_hours, only_called=excluded.only_called,
            updated_at=excluded.updated_at
        """,
        (uid, enabled, text, audio_id, document_id, delay, repeat, only_called, core.now_iso()),
    )
    core.log_event(uid, "autoreply", "Resposta automatica " + ("ativada" if enabled else "desativada"))
    return 200, _public(uid)


def _validate(table: str, pk: int, user_id: int, label: str) -> None:
    if not core.q1(f"SELECT id FROM {table} WHERE id=? AND user_id=?", (pk, user_id)):
        raise core.HttpError(400, f"{label} nao encontrado", "invalid_" + table.rstrip("s"))


def _find_contact(user_id: int, chat_id: str, phone: str) -> dict | None:
    if chat_id:
        row = core.q1(
            """
            SELECT c.* FROM jobs j JOIN contacts c ON c.id = j.contact_id
             WHERE j.user_id=? AND j.chat_id=? LIMIT 1
            """,
            (user_id, chat_id),
        )
        if row:
            return row

    digits = core.normalize_phone(phone or "")
    if digits:
        row = core.q1("SELECT * FROM contacts WHERE user_id=? AND phone=?", (user_id, digits))
        if row:
            return row
        tail = digits[-8:]
        row = core.q1(
            "SELECT * FROM contacts WHERE user_id=? AND phone LIKE ? ORDER BY id LIMIT 1",
            (user_id, "%" + tail),
        )
        if row:
            return row

    if chat_id:
        digits = core.normalize_phone(chat_id.split("@", 1)[0])
        if digits:
            return core.q1("SELECT * FROM contacts WHERE user_id=? AND phone=?", (user_id, digits))
    return None


def _was_called(user_id: int, contact_id: int) -> bool:
    if core.q1("SELECT 1 FROM calls WHERE user_id=? AND contact_id=? LIMIT 1", (user_id, contact_id)):
        return True
    return bool(core.q1("SELECT 1 FROM jobs WHERE user_id=? AND contact_id=? LIMIT 1", (user_id, contact_id)))


def _render(text: str, contact: dict) -> str:
    """{nome}, {telefone} e {primeiro_nome} viram dados do contato."""
    name = str(contact.get("name") or "").strip()
    phone = core.normalize_phone(contact.get("phone") or "")
    first = name.split(" ")[0] if name else ""
    values = {
        "nome": name or phone,
        "primeiro_nome": first or name or phone,
        "telefone": phone,
    }
    out = text
    for key, value in values.items():
        out = out.replace("{" + key + "}", value)
    return out.strip()


@core.post(r"/api/internal/worker/inbound", login=False)
def worker_inbound(ctx):
    """Chamado pela extensao quando chega mensagem de um contato."""
    user = _auth(ctx)
    uid = int(user["id"])
    cfg = _config(uid)
    if not int(cfg["enabled"] or 0):
        return 200, {"reply": None, "reason": "disabled"}

    body = ctx.body or {}
    chat_id = str(body.get("chat_id") or "").strip()
    phone = str(body.get("phone") or "").strip()
    if chat_id and ("@g.us" in chat_id or "status@" in chat_id or "broadcast" in chat_id):
        return 200, {"reply": None, "reason": "group"}

    contact = _find_contact(uid, chat_id, phone)
    if not contact:
        return 200, {"reply": None, "reason": "unknown_contact"}

    if int(cfg["only_called"] or 0) and not _was_called(uid, int(contact["id"])):
        return 200, {"reply": None, "reason": "not_called"}

    from datetime import datetime, timedelta, timezone

    now = datetime.now(timezone.utc)
    # o WhatsApp emite mais de um evento por mensagem; 90s seguram a duplicata
    cooldown = (now - timedelta(seconds=90)).replace(microsecond=0).isoformat()
    if core.q1(
        "SELECT id FROM auto_reply_log WHERE user_id=? AND contact_id=? AND sent_at>? "
        "AND status != 'failed' LIMIT 1",
        (uid, int(contact["id"]), cooldown),
    ):
        return 200, {"reply": None, "reason": "duplicate"}

    repeat = int(cfg["repeat_hours"] or 0)
    if repeat > 0:
        limit = (now - timedelta(hours=repeat)).replace(microsecond=0).isoformat()
        recent = core.q1(
            "SELECT id FROM auto_reply_log WHERE user_id=? AND contact_id=? AND sent_at>? "
            "AND status != 'failed' LIMIT 1",
            (uid, int(contact["id"]), limit),
        )
        if recent:
            return 200, {"reply": None, "reason": "recent"}

    audio = _audio(uid, cfg["audio_id"])
    document = _document(uid, cfg["document_id"])
    text = _render(str(cfg["text"] or ""), contact)
    if not text and not audio and not document:
        return 200, {"reply": None, "reason": "empty"}

    log_id = core.ex(
        "INSERT INTO auto_reply_log(user_id,contact_id,chat_id,phone,sent_at,status,error) "
        "VALUES(?,?,?,?,?,'pending','')",
        (
            uid,
            int(contact["id"]),
            chat_id,
            core.normalize_phone(phone or chat_id.split("@", 1)[0]),
            core.now_iso(),
        ),
    )
    core.log_event(
        uid,
        "autoreply_sent",
        f"Resposta automatica para {contact.get('name') or contact.get('phone')}",
        contact_id=int(contact["id"]),
        chat_id=chat_id,
        log_id=log_id,
    )

    return 200, {
        "reply": {
            "log_id": log_id,
            "contact_id": int(contact["id"]),
            "name": contact.get("name") or "",
            "text": text,
            "delay_ms": int(cfg["delay_seconds"] or 0) * 1000,
            "audio": audio,
            "document": document,
        }
    }


@core.post(r"/api/internal/worker/inbound-result", login=False)
def worker_inbound_result(ctx):
    """A extensao avisa se a resposta saiu ou falhou."""
    user = _auth(ctx)
    body = ctx.body or {}
    log_id = _as_int(body.get("log_id"))
    if not log_id:
        return 200, {"ok": False, "reason": "missing_log"}
    row = core.q1("SELECT * FROM auto_reply_log WHERE id=? AND user_id=?", (log_id, int(user["id"])))
    if not row:
        return 200, {"ok": False, "reason": "not_found"}

    ok = bool(body.get("ok"))
    error = "" if ok else str(body.get("error") or "Falha no envio")[:240]
    core.ex(
        "UPDATE auto_reply_log SET status=?, error=? WHERE id=?",
        ("sent" if ok else "failed", error, log_id),
    )
    return 200, {"ok": True, "log_id": log_id, "status": "sent" if ok else "failed"}

