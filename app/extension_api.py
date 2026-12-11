"""Distribuicao da extensao pelo proprio painel.

O painel monta o zip na hora com o endereco deste servidor gravado em
`config.js`: quem baixa em https://ligzap.vercel.app ja recebe a extensao
apontando para producao, e quem baixa em 127.0.0.1:8787 recebe apontando
para o servidor local. Assim nao existe o caso de instalar e nao saber
para onde os dados estao indo.
"""
from __future__ import annotations

import io
import json
import os
import re
import zipfile

from . import core

EXT_DIR = os.path.join(core.BASE_DIR, "extension")
SKIP = {".zip", ".crx", ".pem", ".map"}


def _version() -> str:
    try:
        with open(os.path.join(EXT_DIR, "manifest.json"), "r", encoding="utf-8") as fh:
            return str(json.load(fh).get("version") or "0.0.0")
    except Exception:
        return "0.0.0"


def _origin(ctx) -> str:
    raw_host = ctx.headers.get("x-forwarded-host") or ctx.headers.get("host") or "127.0.0.1:8787"
    host = raw_host.split(",")[0].strip()
    proto = (ctx.headers.get("x-forwarded-proto") or "").split(",")[0].strip()
    if not proto:
        local = re.match(r"^(127\.0\.0\.1|localhost|\[::1\]|0\.0\.0\.0)(:\d+)?$", host, re.I)
        proto = "http" if local else "https"
    return f"{proto}://{host}"


def _config_js(origin: str) -> str:
    return (
        '"use strict";\n\n'
        "/* Gravado pelo painel no momento do download. */\n"
        f'window.VOCALIS_SERVER = {json.dumps(origin)};\n'
    )


def _build_zip(origin: str) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for root, dirs, files in os.walk(EXT_DIR):
            dirs[:] = [d for d in dirs if d not in ("node_modules", ".git")]
            for name in files:
                full = os.path.join(root, name)
                rel = os.path.relpath(full, EXT_DIR).replace(os.sep, "/")
                if os.path.splitext(name)[1].lower() in SKIP:
                    continue
                if rel == "config.js":
                    zf.writestr("config.js", _config_js(origin))
                    continue
                zf.write(full, rel)
        if "config.js" not in zf.namelist():
            zf.writestr("config.js", _config_js(origin))
    return buffer.getvalue()


@core.get(r"/api/app/extension/download", login=False)
def download_extension(ctx):
    version = _version()
    body = _build_zip(_origin(ctx))
    return 200, core.Raw(
        body,
        content_type="application/zip",
        headers={
            "Content-Disposition": f'attachment; filename="vocalis-call-{version}.zip"',
            "Cache-Control": "no-store",
        },
    )


@core.get(r"/api/app/extension/info")
def extension_info(ctx):
    origin = _origin(ctx)
    numbers = core.q(
        """
        SELECT id, label, phone, status, last_seen, wa_name, inbound_hook
          FROM numbers WHERE user_id=? ORDER BY id
        """,
        (ctx.user_id,),
    )
    from . import supabase_storage

    return 200, {
        "version": _version(),
        "server_url": origin,
        "download_url": "/api/app/extension/download",
        # com Postgres os dados sobrevivem ao reinicio da instancia (Vercel)
        "persistent_disk": not bool(os.environ.get("VERCEL")),
        "persistent_data": bool(core.USE_POSTGRES),
        "database": "postgres" if core.USE_POSTGRES else "sqlite",
        "files": "supabase" if supabase_storage.enabled() else "local",
        "numbers": [
            {
                "id": n["id"],
                "label": n["label"] or "Meu WhatsApp",
                "phone": core.normalize_phone(n["phone"] or ""),
                "status": n["status"],
                "last_seen": n["last_seen"],
                "wa_name": n["wa_name"] or "",
                "inbound_hook": bool(n.get("inbound_hook")),
            }
            for n in numbers
        ],
    }
