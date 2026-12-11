"""Servidor HTTP do LigZap Clone.

Uso:
    py server.py            # http://127.0.0.1:8787
    py server.py 9000

Sem dependencias externas. APIs ficam em app/*_api.py e se registram ao importar.
"""
from __future__ import annotations

import json
import mimetypes
import os
import re
import sys
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from app import core  # noqa: E402

# Modulos de API. Falha de import nao derruba o servidor: reporta no boot.
API_MODULES = [
    "health_api",
    "auth_api",
    "billing_api",
    "numbers_api",
    "contacts_api",
    "audios_api",
    "documents_api",
    "campaigns_api",
    "worker_api",
    "autoreply_api",
    "extension_api",
    "reports_api",
    "calls_api",
]

LOAD_ERRORS: dict[str, str] = {}


def load_modules() -> None:
    import importlib

    for name in API_MODULES:
        try:
            importlib.import_module(f"app.{name}")
            print(f"  ok   app.{name}")
        except Exception as exc:  # health: boot resiliente, o painel mostra o erro
            LOAD_ERRORS[name] = f"{type(exc).__name__}: {exc}"
            print(f"  ERRO app.{name}: {exc}")


class Handler(BaseHTTPRequestHandler):
    server_version = "LigZap/1.0"
    protocol_version = "HTTP/1.1"

    # ---------- infra ----------
    def log_message(self, fmt, *args):  # silencio no console
        if os.environ.get("LIGZAP_VERBOSE"):
            super().log_message(fmt, *args)

    def _send(self, status: int, body: bytes, content_type: str, extra: dict | None = None) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "same-origin")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _json(self, status: int, payload) -> None:
        body = json.dumps(payload, ensure_ascii=False, default=str).encode("utf-8")
        self._send(status, body, "application/json; charset=utf-8")

    def _cors(self) -> None:
        self.send_header("Access-Control-Allow-Origin", self.headers.get("Origin") or "*")
        self.send_header("Access-Control-Allow-Credentials", "true")
        self.send_header("Access-Control-Allow-Headers", "content-type,authorization,x-ligzap-key")
        self.send_header("Access-Control-Allow-Methods", "GET,POST,PATCH,DELETE,OPTIONS")

    # ---------- verbos ----------
    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        self._dispatch("GET")

    def do_HEAD(self):
        self._dispatch("GET")

    def do_POST(self):
        self._dispatch("POST")

    def do_PATCH(self):
        self._dispatch("PATCH")

    def do_DELETE(self):
        self._dispatch("DELETE")

    # ---------- dispatch ----------
    def _dispatch(self, method: str) -> None:
        core.db_checkout()
        try:
            self._route(method)
        except Exception as exc:  # nunca derrubar a conexao sem resposta
            traceback.print_exc()
            try:
                self._json(500, {"error": f"Erro interno: {exc}", "code": "internal"})
            except Exception:
                pass
        finally:
            core.db_checkin()

    def _route(self, method: str) -> None:
        parsed = urlparse(self.path)
        path = unquote(parsed.path)
        query = {k: v[-1] for k, v in parse_qs(parsed.query).items()}

        # estatico do painel
        if not path.startswith("/api/"):
            self._static(path)
            return

        raw = b""
        length = int(self.headers.get("Content-Length") or 0)
        if length:
            raw = self.rfile.read(length)

        ctype = (self.headers.get("Content-Type") or "").lower()
        body: dict = {}
        files: dict = {}
        if raw and "multipart/form-data" in ctype:
            files = core.parse_multipart(ctype, raw)
        elif raw and "json" in ctype:
            try:
                body = json.loads(raw.decode("utf-8"))
            except Exception:
                self._json(400, {"error": "JSON invalido", "code": "bad_json"})
                return
        elif raw and "x-www-form-urlencoded" in ctype:
            body = {k: v[-1] for k, v in parse_qs(raw.decode("utf-8", "replace")).items()}

        headers = {k.lower(): v for k, v in self.headers.items()}
        token = None
        auth = headers.get("authorization") or ""
        if auth.lower().startswith("bearer "):
            token = auth[7:].strip()
        if not token:
            token = headers.get("x-ligzap-key") or None

        for m, pattern, fn, login, in core.ROUTES:
            if m != method:
                continue
            match = pattern.match(path)
            if not match:
                continue
            params = {k: match.group(k) for k in match.groupdict()}
            ctx = core.Ctx(method, path, query, headers, raw, body, files, params, token)
            if login:
                user = core.user_from_token(token or "")
                if not user:
                    self._json(401, {
                        "error": "Sessao expirada. Entre de novo.",
                        "code": "unauthenticated",
                        "login_url": "/login",
                    })
                    return
                ctx.user = user
            try:
                status, payload = fn(ctx)
            except core.HttpError as exc:
                data = {"error": exc.message, "code": exc.code}
                data.update(exc.extra)
                self._json(exc.status, data)
                return
            except Exception as exc:  # health: 500 com trilha no log, corpo curto no cliente
                traceback.print_exc()
                self._json(500, {"error": f"Erro interno: {exc}", "code": "internal"})
                return
            if isinstance(payload, core.Raw):
                headers_out = dict(payload.headers or {})
                self._send(status, payload.body, payload.content_type, headers_out)
            elif payload is None:
                self._send(status, b"", "text/plain")
            else:
                self._json(status, payload)
            return

        self._json(404, {"error": "Rota nao encontrada", "code": "not_found", "path": path})

    # ---------- estatico ----------
    def _static(self, path: str) -> None:
        if path in ("/", ""):
            path = "/index.html"
        # SPA: rotas do painel caem no index
        if not os.path.splitext(path)[1] and not path.startswith("/static/"):
            path = "/index.html"

        full = os.path.normpath(os.path.join(core.WEB_DIR, path.lstrip("/")))
        if not full.startswith(core.WEB_DIR) or not os.path.isfile(full):
            self._json(404, {"error": "Arquivo nao encontrado", "code": "not_found"})
            return
        ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
        with open(full, "rb") as fh:
            data = fh.read()
        extra = {}
        if path.endswith(".html"):
            extra["Cache-Control"] = "no-store"
        if path.startswith("/api/"):
            extra["Content-Type"] = "application/json"
        self._send(200, data, ctype + ("; charset=utf-8" if ctype.startswith("text/") or ctype.endswith("javascript") or ctype.endswith("json") or ctype.endswith("svg") else ""), extra)


def main() -> None:
    # Em hospedagem o processo precisa ouvir fora do loopback e na porta
    # que a plataforma injeta (PORT). Localmente continua 127.0.0.1:8787.
    port = int(sys.argv[1]) if len(sys.argv) > 1 else int(
        os.environ.get("PORT") or os.environ.get("LIGZAP_PORT") or "8787"
    )
    host = os.environ.get("LIGZAP_HOST") or "127.0.0.1"

    core.init_db()
    print("Vocalis Call")
    print(
        "  banco: "
        + (
            "postgres (" + core.DATABASE_URL.split("@")[-1] + ")"
            if core.USE_POSTGRES
            else core.DB_PATH
        )
    )
    load_modules()
    if LOAD_ERRORS:
        print(f"  modulos com erro: {', '.join(LOAD_ERRORS)}")
    print(f"  rotas: {len(core.ROUTES)}")

    if (os.environ.get("LIGZAP_ENV") or "").lower() == "production" and not os.environ.get("LIGZAP_SECRET"):
        print("  AVISO: LIGZAP_SECRET nao definido. Sessoes usam a chave padrao — defina uma aleatoria.")

    srv = ThreadingHTTPServer((host, port), Handler)
    srv.daemon_threads = True
    shown = "127.0.0.1" if host in ("0.0.0.0", "::") else host
    print(f"  ouvindo: {host}:{port}")
    print(f"  painel: http://{shown}:{port}/")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nencerrado")


if __name__ == "__main__":
    main()
