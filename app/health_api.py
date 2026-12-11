"""Health check para hospedagem (Render, Fly, VPS, Docker).

GET /api/health -> 200 quando o processo responde e consegue gravar no disco.
Publico de proposito: o monitor da plataforma nao tem token. Nao expoe
caminho absoluto, chave ou conteudo do banco.
"""
from __future__ import annotations

import os
import time

from . import core

STARTED_AT = time.time()
VERSION = "1.0.0"


def _writable(path: str) -> bool:
    probe = os.path.join(path, ".health")
    try:
        os.makedirs(path, exist_ok=True)
        with open(probe, "wb") as fh:
            fh.write(b"1")
        os.remove(probe)
        return True
    except OSError:
        return False


@core.get(r"/api/health", login=False)
def health(ctx):
    data_ok = _writable(core.DATA_DIR)
    db_ok = False
    try:
        core.q1("SELECT 1")
        db_ok = True
    except Exception:
        db_ok = False

    ok = data_ok and db_ok
    from app import supabase_storage

    return (200 if ok else 503), {
        "status": "ok" if ok else "degraded",
        "version": VERSION,
        "env": os.environ.get("LIGZAP_ENV") or "dev",
        "storage": {
            "data": data_ok,
            "database": db_ok,
            "database_kind": "postgres" if core.USE_POSTGRES else "sqlite",
            "files": "supabase" if supabase_storage.enabled() else "local",
        },
        "routes": len(core.ROUTES),
        "uptime_s": int(time.time() - STARTED_AT),
        "secret_configured": bool(os.environ.get("LIGZAP_SECRET")),
        "time": core.now_iso(),
    }
