"""Entrada do Vercel: o mesmo roteador do server.py como funcao Python.

O Vercel entrega cada requisicao a classe `handler` (subclasse de
BaseHTTPRequestHandler). O rewrite de `vercel.json` manda /api/* para esta
funcao e repassa o caminho original em `__p`, porque o roteador do painel
trabalha com o caminho real (`/api/auth/login`, `/api/app/campanhas`, ...).

Como /tmp e o unico diretorio gravavel, cada instancia tem seu proprio banco.
Duas providencias deixam isso transparente para quem usa:

1. o token de sessao e assinado (HMAC) e vale em qualquer instancia;
2. a primeira requisicao de uma instancia nova popula o banco com a conta e os
   dados de demonstracao (`seed.py`), em vez de aparecer vazio.

Para dados permanentes, suba `server.py` numa maquina com disco e aponte o
rewrite de /api para ela.
"""
from __future__ import annotations

import os
import sys
from urllib.parse import parse_qsl, urlencode, urlparse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

os.environ.setdefault("LIGZAP_DATA", "/tmp/vocalis")
os.environ.setdefault("LIGZAP_DB", os.path.join(os.environ["LIGZAP_DATA"], "ligzap.db"))

from app import core  # noqa: E402
import server as _server  # noqa: E402


def _seed() -> None:
    """Conta + dados de demonstracao numa instancia recem-criada."""
    try:
        import seed

        seed.main()
    except Exception:
        try:
            with core.tx():
                core.ex(
                    "INSERT INTO users(email,name,pass,created_at) VALUES(?,?,?,?)",
                    ("demo@vocalis.app", "Equipe Vocalis Call", core.hash_password("demo123"), core.now_iso()),
                )
        except Exception:
            pass


def _bootstrap() -> None:
    _server.load_modules()
    core.init_db()
    if core.q1("SELECT id FROM users LIMIT 1"):
        _ensure_owner()
        return
    _seed()
    _ensure_owner()


def _ensure_owner() -> None:
    """A conta do dono precisa existir mesmo em instancia ja populada."""
    try:
        import seed

        seed.ensure_owner()
    except Exception:
        pass
    try:
        from app import owner_setup

        owner_setup.ensure()
    except Exception:
        pass


_bootstrap()


class handler(_server.Handler):
    server_version = "VocalisCall/1.0"

    def log_message(self, fmt, *args):
        pass

    def _dispatch(self, method: str) -> None:
        parsed = urlparse(self.path)
        pairs = parse_qsl(parsed.query, keep_blank_values=True)
        forwarded = [v for k, v in pairs if k == "__p"]
        if forwarded or parsed.path == "/api/index":
            rest = forwarded[-1] if forwarded else ""
            rest = rest.lstrip("/")
            query = urlencode([(k, v) for k, v in pairs if k != "__p"])
            self.path = "/api/" + rest + (("?" + query) if query else "")
        super()._dispatch(method)
