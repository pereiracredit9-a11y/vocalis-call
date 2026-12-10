"""Conta e consumo do Vocalis Call.

Sem planos: a plataforma nao limita volume. Este modulo concentra os helpers
publicos de usuario/conta (`public_user`, `usage_summary`, `calls_used`) para
que auth e numeros nao dupliquem SQL.

Rotas:
    GET   /api/app/conta
    PATCH /api/app/conta
"""
from __future__ import annotations

import datetime as _dt
import re

from . import core

# Provedores de voz aceitos pelo painel e pelo worker.
PROVIDERS = ("offline", "openai", "elevenlabs", "fish")

_WEBHOOK_RE = re.compile(r"^https?://[^\s]+$", re.IGNORECASE)


# ---------------------------------------------------------------------------
# Helpers de conta (usados por auth_api)
# ---------------------------------------------------------------------------
def public_user(row: dict) -> dict:
    """Usuario seguro para o cliente: nunca inclui `pass`."""
    return {
        "id": row["id"],
        "email": row["email"],
        "name": row["name"] or "",
        "created_at": row["created_at"],
    }


def _iso_days_ago(days: int) -> str:
    return (_dt.datetime.now(_dt.timezone.utc) - _dt.timedelta(days=days)).replace(
        microsecond=0
    ).isoformat()


def _count(sql: str, params: tuple) -> int:
    row = core.q1(sql, params)
    return int(row["c"]) if row else 0


def usage_summary(user_id: int) -> dict:
    since = _iso_days_ago(30)
    return {
        "numbers": _count("SELECT COUNT(*) AS c FROM numbers WHERE user_id=?", (user_id,)),
        "contacts": _count("SELECT COUNT(*) AS c FROM contacts WHERE user_id=?", (user_id,)),
        "campaigns": _count("SELECT COUNT(*) AS c FROM campaigns WHERE user_id=?", (user_id,)),
        "calls_30d": _count(
            "SELECT COUNT(*) AS c FROM calls WHERE user_id=? AND COALESCE(ended_at, started_at)>=?",
            (user_id, since),
        ),
    }


def calls_used(user_id: int) -> int:
    """Ligacoes concluidas nos ultimos 30 dias."""
    return _count(
        "SELECT COUNT(*) AS c FROM calls WHERE user_id=? AND COALESCE(ended_at, started_at)>=?",
        (user_id, _iso_days_ago(30)),
    )


# ---------------------------------------------------------------------------
# Settings
# ---------------------------------------------------------------------------
def _settings_row(user_id: int) -> dict:
    row = core.q1("SELECT * FROM settings WHERE user_id=?", (user_id,))
    if row:
        return row
    core.ex(
        "INSERT INTO settings(user_id, tts_provider, tts_key, tts_voice, webhook, caller_id,"
        " stt_url, stt_key, stt_model, updated_at)"
        " VALUES(?,?,?,?,?,?,?,?,?,?)",
        (user_id, "offline", "", "nova", "", "", "", "", "whisper-1", core.now_iso()),
    )
    return core.q1("SELECT * FROM settings WHERE user_id=?", (user_id,)) or {}


def _public_settings(row: dict) -> dict:
    """Chave de TTS nunca sai do servidor: devolvemos apenas se existe."""
    return {
        "tts_provider": row.get("tts_provider") or "offline",
        "tts_voice": row.get("tts_voice") or "",
        "webhook": row.get("webhook") or "",
        "caller_id": row.get("caller_id") or "",
        "tts_key_set": bool((row.get("tts_key") or "").strip()),
        "stt_url": row.get("stt_url") or "",
        "stt_model": row.get("stt_model") or "whisper-1",
        "stt_key_set": bool((row.get("stt_key") or "").strip()),
        "stt_ready": bool((row.get("stt_url") or "").strip()),
    }


def _payload(user: dict) -> dict:
    user_id = int(user["id"])
    return {
        "user": public_user(user),
        "usage": usage_summary(user_id),
        "settings": _public_settings(_settings_row(user_id)),
    }


# ---------------------------------------------------------------------------
# Rotas
# ---------------------------------------------------------------------------
@core.get("/api/app/conta")
def conta_get(ctx):
    user = core.q1("SELECT * FROM users WHERE id=?", (ctx.user_id,))
    if not user:
        raise core.HttpError(401, "Sessao expirada. Entre de novo.", "unauthenticated")
    return 200, _payload(user)


@core.patch("/api/app/conta")
def conta_patch(ctx):
    body = ctx.body if isinstance(ctx.body, dict) else {}
    user_id = ctx.user_id
    name = None
    fields: list[tuple[str, str]] = []

    if "name" in body:
        name = str(body.get("name") or "").strip()[:80]
        if not name:
            raise core.HttpError(400, "Informe seu nome", "invalid_name")

    if "tts_provider" in body:
        provider = str(body.get("tts_provider") or "").strip().lower()
        if provider not in PROVIDERS:
            raise core.HttpError(
                400,
                "Provedor de voz invalido. Use offline, openai, elevenlabs ou fish.",
                "invalid_provider",
            )
        fields.append(("tts_provider", provider))

    if "tts_key" in body:
        raw_key = body.get("tts_key")
        # null limpa a chave; string vazia (campo em branco no painel) mantem a atual.
        if raw_key is None:
            fields.append(("tts_key", ""))
        else:
            key = str(raw_key).strip()
            if key:
                fields.append(("tts_key", key[:400]))

    if "tts_voice" in body:
        fields.append(("tts_voice", str(body.get("tts_voice") or "").strip()[:60]))

    if "webhook" in body:
        webhook = str(body.get("webhook") or "").strip()
        if webhook and not _WEBHOOK_RE.match(webhook):
            raise core.HttpError(400, "Webhook precisa ser uma URL http(s)", "invalid_webhook")
        fields.append(("webhook", webhook[:500]))

    if "stt_url" in body:
        stt_url = str(body.get("stt_url") or "").strip()
        if stt_url and not _WEBHOOK_RE.match(stt_url):
            raise core.HttpError(400, "A URL de transcricao precisa ser http(s)", "invalid_stt_url")
        fields.append(("stt_url", stt_url[:500]))

    if "stt_key" in body:
        raw_stt = body.get("stt_key")
        if raw_stt is None:
            fields.append(("stt_key", ""))
        else:
            stt_key = str(raw_stt).strip()
            if stt_key:
                fields.append(("stt_key", stt_key[:400]))

    if "stt_model" in body:
        fields.append(("stt_model", str(body.get("stt_model") or "").strip()[:60] or "whisper-1"))

    settings = _settings_row(user_id)
    if name is not None or fields:
        with core.tx():
            if name is not None:
                core.ex("UPDATE users SET name=? WHERE id=?", (name, user_id))
            if fields:
                sets = ", ".join(f"{col}=?" for col, _ in fields)
                core.ex(
                    f"UPDATE settings SET {sets}, updated_at=? WHERE user_id=?",
                    tuple(value for _, value in fields) + (core.now_iso(), settings["user_id"]),
                )
        core.log_event(user_id, "account", "Preferencias da conta atualizadas")

    user = core.q1("SELECT * FROM users WHERE id=?", (user_id,))
    if not user:
        raise core.HttpError(401, "Sessao expirada. Entre de novo.", "unauthenticated")
    data = _payload(user)
    data["ok"] = True
    return 200, data

