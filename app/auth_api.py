"""Autenticacao do Vocalis Call: registro, login, sessao e resumo da conta.

Registro e login sao publicos (`login=False`). O servidor injeta `ctx.user`
nas demais rotas. A coluna `pass` nunca sai daqui.
"""
from __future__ import annotations

import datetime as _dt
import re
import sqlite3

from . import core
from .billing_api import public_user, usage_summary, calls_used

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[A-Za-z]{2,}$")


def _license(user: dict) -> dict:
    """Licenca entregue a extensao e ao painel: sem plano, sem teto."""
    return {
        "extension": True,
        "calls_limit": -1,
        "calls_used": calls_used(int(user["id"])),
        "calls_left": -1,
    }


@core.post("/api/auth/register", login=False)
def register(ctx):
    ctx.need("email", "password")
    email = str(ctx.body.get("email") or "").strip().lower()
    password = str(ctx.body.get("password") or "")
    name = str(ctx.body.get("name") or "").strip()[:80]

    if len(email) > 160 or not EMAIL_RE.match(email):
        raise core.HttpError(400, "E-mail invalido", "invalid_email")
    if len(password) < 6:
        raise core.HttpError(
            400, "A senha precisa de pelo menos 6 caracteres", "weak_password"
        )
    if core.q1("SELECT id FROM users WHERE email=?", (email,)):
        raise core.HttpError(409, "E-mail ja cadastrado", "email_taken")

    if not name:
        name = email.split("@", 1)[0]

    now = core.now_iso()
    encoded = core.hash_password(password)

    try:
        with core.tx():
            user_id = core.ex(
                "INSERT INTO users(email,name,pass,created_at) VALUES(?,?,?,?)",
                (email, name, encoded, now),
            )
            core.ex(
                "INSERT INTO settings(user_id, tts_provider, tts_key, tts_voice, webhook,"
                " caller_id, updated_at) VALUES(?,?,?,?,?,?,?)",
                (user_id, "offline", "", "nova", "", "", now),
            )
    except sqlite3.IntegrityError:
        # Corrida entre duas requisicoes com o mesmo e-mail.
        raise core.HttpError(409, "E-mail ja cadastrado", "email_taken")

    token = core.create_session(user_id)
    core.log_event(user_id, "auth", "Conta criada")
    row = core.q1("SELECT * FROM users WHERE id=?", (user_id,))
    return 200, {"token": token, "user": public_user(row)}


@core.post("/api/auth/login", login=False)
def login(ctx):
    ctx.need("email", "password")
    email = str(ctx.body.get("email") or "").strip().lower()
    password = str(ctx.body.get("password") or "")

    row = core.q1("SELECT * FROM users WHERE email=?", (email,))
    # Sempre roda o scrypt: _DUMMY iguala o custo quando o e-mail nao existe.
    encoded = row["pass"] if row else core._DUMMY
    ok = core.verify_password(password, encoded)
    if not row or not ok:
        raise core.HttpError(401, "E-mail ou senha incorretos", "bad_credentials")

    user_id = int(row["id"])
    token = core.create_session(user_id)
    core.log_event(user_id, "auth", "Login no painel")
    return 200, {"token": token, "user": public_user(row)}


@core.get("/api/auth/me")
def me(ctx):
    user_id = ctx.user_id
    row = core.q1("SELECT * FROM users WHERE id=?", (user_id,))
    if not row:
        raise core.HttpError(401, "Sessao expirada. Entre de novo.", "unauthenticated")
    usage = usage_summary(user_id)
    data = {
        "user": public_user(row),
        "usage": usage,
        "license": _license(row),
    }
    return 200, data


@core.post("/api/auth/logout")
def logout(ctx):
    if ctx.token:
        core.ex("DELETE FROM sessions WHERE token=?", (ctx.token,))
    return 200, {"ok": True}
