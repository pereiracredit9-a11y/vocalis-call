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
               r.status, r.error,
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


def _phone_variants(raw: str) -> set[str]:
    """Formas comuns do mesmo numero: com/sem 55 e com/sem o nono digito."""
    digits = core.normalize_phone(raw or "")
    out = {digits} if digits else set()
    for d in list(out):
        if d.startswith("55") and len(d) >= 12:
            out.add(d[2:])
    for d in list(out):
        if len(d) == 11:
            out.add(d[:2] + d[3:])
        elif len(d) == 10:
            out.add(d[:2] + "9" + d[2:])
        elif len(d) == 13 and d.startswith("55"):
            out.add(d[:4] + d[5:])
        elif len(d) == 12 and d.startswith("55"):
            out.add(d[:4] + "9" + d[4:])
    return {v for v in out if v}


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

    variants = sorted(_phone_variants(phone) | _phone_variants(chat_id.split("@", 1)[0] if chat_id else ""))
    if variants:
        marks = ",".join("?" for _ in variants)
        row = core.q1(
            f"SELECT * FROM contacts WHERE user_id=? AND phone IN ({marks}) ORDER BY id LIMIT 1",
            (user_id, *variants),
        )
        if row:
            return row

    digits = core.normalize_phone(phone or (chat_id.split("@", 1)[0] if chat_id else ""))
    if digits:
        tail = digits[-8:]
        row = core.q1(
            "SELECT * FROM contacts WHERE user_id=? AND phone LIKE ? ORDER BY id LIMIT 1",
            (user_id, "%" + tail),
        )
        if row:
            return row
    return None


def _was_called(user_id: int, contact: dict) -> bool:
    contact_id = int(contact["id"])
    if core.q1("SELECT 1 FROM calls WHERE user_id=? AND contact_id=? LIMIT 1", (user_id, contact_id)):
        return True
    # job na fila nao e ligacao: so conta quem foi discado de fato
    if core.q1(
        "SELECT 1 FROM jobs WHERE user_id=? AND contact_id=?"
        " AND (status IN ('running','done') OR started_at IS NOT NULL) LIMIT 1",
        (user_id, contact_id),
    ):
        return True

    # ligacao manual ou job antigo sem contact_id: casa pelo telefone
    variants = sorted(_phone_variants(contact.get("phone") or ""))
    if variants:
        marks = ",".join("?" for _ in variants)
        if core.q1(
            f"SELECT 1 FROM calls c JOIN contacts ct ON ct.id=c.contact_id "
            f"WHERE c.user_id=? AND ct.phone IN ({marks}) LIMIT 1",
            (user_id, *variants),
        ):
            return True
        if core.q1(
            f"SELECT 1 FROM jobs j JOIN contacts c ON c.id=j.contact_id "
            f"WHERE j.user_id=? AND c.phone IN ({marks})"
            " AND (j.status IN ('running','done') OR j.started_at IS NOT NULL) LIMIT 1",
            (user_id, *variants),
        ):
            return True
    return False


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


def _log_skip(uid: int, contact: dict | None, chat_id: str, phone: str, reason: str) -> None:
    """Guarda por que uma mensagem nao foi respondida (aparece no painel)."""
    from datetime import datetime, timedelta, timezone

    now = datetime.now(timezone.utc)
    cid = int(contact["id"]) if contact else None
    digits = core.normalize_phone(
        phone or (chat_id.split("@", 1)[0] if chat_id else "")
    )
    # o WhatsApp emite varios eventos por mensagem: nao enche a lista com o mesmo motivo
    since = (now - timedelta(minutes=10)).replace(microsecond=0).isoformat()
    if cid is not None:
        same = core.q1(
            "SELECT id FROM auto_reply_log WHERE user_id=? AND contact_id=?"
            " AND status='skipped' AND error=? AND sent_at>? LIMIT 1",
            (uid, cid, reason, since),
        )
    else:
        same = core.q1(
            "SELECT id FROM auto_reply_log WHERE user_id=? AND contact_id IS NULL"
            " AND phone=? AND status='skipped' AND error=? AND sent_at>? LIMIT 1",
            (uid, digits, reason, since),
        )
    if same:
        return
    try:
        core.ex(
            "INSERT INTO auto_reply_log(user_id,contact_id,chat_id,phone,sent_at,status,error)"
            " VALUES(?,?,?,?,?,'skipped',?)",
            (
                uid,
                cid,
                chat_id,
                digits,
                now.replace(microsecond=0).isoformat(),
                reason,
            ),
        )
    except Exception:
        pass


def _decide(uid: int, cfg: dict, chat_id: str, phone: str, *, consume: bool) -> dict:
    """Decide se esta mensagem merece resposta. `consume` grava o log e trava a duplicata."""
    if not int(cfg["enabled"] or 0):
        return {"reply": None, "reason": "disabled"}

    if chat_id and ("@g.us" in chat_id or "status@" in chat_id or "broadcast" in chat_id):
        return {"reply": None, "reason": "group"}

    contact = _find_contact(uid, chat_id, phone)
    if not contact:
        if consume:
            _log_skip(uid, None, chat_id, phone, "unknown_contact")
        return {"reply": None, "reason": "unknown_contact"}

    called = _was_called(uid, contact)
    if int(cfg["only_called"] or 0) and not called:
        if consume:
            _log_skip(uid, contact, chat_id, phone, "not_called")
        return {"reply": None, "reason": "not_called", "contact": contact}

    from datetime import datetime, timedelta, timezone

    now = datetime.now(timezone.utc)
    # o WhatsApp emite mais de um evento por mensagem; 90s seguram a duplicata
    cooldown = (now - timedelta(seconds=90)).replace(microsecond=0).isoformat()
    if core.q1(
        "SELECT id FROM auto_reply_log WHERE user_id=? AND contact_id=? AND sent_at>? "
        "AND status IN ('pending','sent') LIMIT 1",
        (uid, int(contact["id"]), cooldown),
    ):
        return {"reply": None, "reason": "duplicate", "contact": contact}

    repeat = int(cfg["repeat_hours"] or 0)
    if repeat > 0:
        limit = (now - timedelta(hours=repeat)).replace(microsecond=0).isoformat()
        recent = core.q1(
            "SELECT id FROM auto_reply_log WHERE user_id=? AND contact_id=? AND sent_at>? "
            "AND status IN ('pending','sent') LIMIT 1",
            (uid, int(contact["id"]), limit),
        )
        if recent:
            if consume:
                _log_skip(uid, contact, chat_id, phone, "recent")
            return {"reply": None, "reason": "recent", "contact": contact}

    audio = _audio(uid, cfg["audio_id"])
    document = _document(uid, cfg["document_id"])
    text = _render(str(cfg["text"] or ""), contact)
    if not text and not audio and not document:
        if consume:
            _log_skip(uid, contact, chat_id, phone, "empty")
        return {"reply": None, "reason": "empty", "contact": contact}

    log_id = None
    if consume:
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

    return {
        "reason": "ok",
        "contact": contact,
        "reply": {
            "log_id": log_id,
            "contact_id": int(contact["id"]),
            "name": contact.get("name") or "",
            "text": text,
            "delay_ms": int(cfg["delay_seconds"] or 0) * 1000,
            "audio": audio,
            "document": document,
        },
    }


@core.post(r"/api/internal/worker/inbound", login=False)
def worker_inbound(ctx):
    """Chamado pela extensao quando chega mensagem de um contato."""
    user = _auth(ctx)
    uid = int(user["id"])
    body = ctx.body or {}
    out = _decide(
        uid,
        _config(uid),
        str(body.get("chat_id") or "").strip(),
        str(body.get("phone") or "").strip(),
        consume=True,
    )
    return 200, {"reply": out["reply"], "reason": out["reason"]}


@core.delete(r"/api/app/autoreply/log/(?P<id>\d+)")
def delete_autoreply_log(ctx):
    """Remove uma linha do historico de respostas (enviadas ou puladas)."""
    uid = ctx.user_id
    row = core.q1(
        "SELECT id FROM auto_reply_log WHERE id=? AND user_id=?",
        (int(ctx.path_params["id"]), uid),
    )
    if not row:
        raise core.HttpError(404, "Registro nao encontrado.", "not_found")
    core.ex("DELETE FROM auto_reply_log WHERE id=? AND user_id=?", (row["id"], uid))
    return 200, {"ok": True}


@core.delete(r"/api/app/autoreply/log")
def clear_autoreply_log(ctx):
    """Limpa o historico inteiro de respostas automaticas."""
    uid = ctx.user_id
    core.ex("DELETE FROM auto_reply_log WHERE user_id=?", (uid,))
    return 200, {"ok": True}


@core.post(r"/api/app/autoreply/test")
def test_autoreply(ctx):
    """Teste seco: responde se este contato receberia a mensagem agora."""
    uid = ctx.user_id
    body = ctx.body or {}
    phone = str(body.get("phone") or "").strip()
    chat_id = str(body.get("chat_id") or "").strip()
    if not phone and not chat_id:
        raise core.HttpError(400, "Informe o telefone para testar.", "missing_phone")

    cfg = _config(uid)
    out = _decide(uid, cfg, chat_id, phone, consume=False)
    contact = out.get("contact") or {}
    reasons = {
        "ok": "Vai responder este contato.",
        "disabled": "A resposta automatica esta desligada.",
        "group": "Grupos nao recebem resposta.",
        "unknown_contact": "Contato nao esta na base. Importe a lista ou ligue para ele por uma campanha.",
        "not_called": "Contato existe, mas nao tem ligacao registrada.",
        "duplicate": "Ja respondeu este contato nos ultimos 90 segundos.",
        "recent": "Ja respondeu dentro do intervalo configurado.",
        "empty": "Sem mensagem, audio ou PDF para enviar.",
    }
    return 200, {
        "would_reply": out["reason"] == "ok",
        "reason": out["reason"],
        "message": reasons.get(out["reason"], out["reason"]),
        "contact": (
            {
                "id": contact.get("id"),
                "name": contact.get("name") or "",
                "phone": core.normalize_phone(contact.get("phone") or ""),
            }
            if contact
            else None
        ),
        "called": bool(contact) and _was_called(uid, contact),
        "enabled": bool(cfg["enabled"]),
        "only_called": bool(cfg["only_called"]),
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

