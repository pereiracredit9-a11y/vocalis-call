"""Nucleo do LigZap Clone: banco, autenticacao, roteamento e utilidades HTTP.

Sem dependencias externas de proposito: roda com o Python da maquina, sem pip.
Todas as APIs do projeto importam deste modulo.

Contrato de um handler:

    def handler(ctx) -> tuple[int, Any]
        ctx.path_params   dict (vindos do regex da rota)
        ctx.query         dict[str, str]
        ctx.body          dict (JSON) - pode ser {} se nao houver corpo
        ctx.raw           bytes do corpo
        ctx.files         dict[str, UploadedFile] quando multipart
        ctx.headers       dict[str, str] (chaves em minusculo)
        ctx.user          dict do usuario autenticado (apenas com @login)
        ctx.method / ctx.path

    retorno: (status, dict|list)  -> JSON
             (status, Raw(bytes, content_type)) -> resposta crua
"""
from __future__ import annotations

import datetime as _dt
import base64
import hashlib
import hmac
import json
import mimetypes
import os
import re
import secrets
import sqlite3
import threading
import time
from dataclasses import dataclass
from typing import Any, Callable

# ---------------------------------------------------------------------------
# Caminhos
# ---------------------------------------------------------------------------
BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _load_env_file(name: str) -> None:
    """Le KEY=VALOR de um arquivo .env sem sobrescrever o ambiente real."""
    path = os.path.join(BASE_DIR, name)
    if not os.path.isfile(path):
        return
    try:
        with open(path, "r", encoding="utf-8") as fh:
            for line in fh:
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                key, value = line.split("=", 1)
                key = key.strip()
                value = value.strip().strip('"').strip("'")
                if key and value and key not in os.environ:
                    os.environ[key] = value
    except OSError:
        pass


_load_env_file(".env.supabase")
_load_env_file(".env")

# LIGZAP_DATA permite apontar dados para outro disco (no Vercel, /tmp).
DATA_DIR = os.environ.get("LIGZAP_DATA") or os.path.join(BASE_DIR, "data")
UPLOAD_DIR = os.path.join(DATA_DIR, "uploads")
WEB_DIR = os.path.join(BASE_DIR, "web")
DB_PATH = os.environ.get("LIGZAP_DB", os.path.join(DATA_DIR, "ligzap.db"))

# Com uma URL de Postgres o banco deixa de ser o arquivo local: os dados
# sobrevivem a reinicio de instancia (Vercel) e ficam num so lugar.
DATABASE_URL = (
    os.environ.get("LIGZAP_DATABASE_URL") or os.environ.get("DATABASE_URL") or ""
).strip()
USE_POSTGRES = DATABASE_URL.startswith(("postgres://", "postgresql://"))

for _d in (DATA_DIR, UPLOAD_DIR):
    os.makedirs(_d, exist_ok=True)

# ---------------------------------------------------------------------------
# Erros e resposta crua
# ---------------------------------------------------------------------------


class HttpError(Exception):
    def __init__(self, status: int, message: str, code: str = "error", extra: dict | None = None):
        super().__init__(message)
        self.status = status
        self.message = message
        self.code = code
        self.extra = extra or {}


@dataclass
class Raw:
    body: bytes
    content_type: str = "application/octet-stream"
    headers: dict | None = None


@dataclass
class UploadedFile:
    filename: str
    content_type: str
    data: bytes

    def save(self, subdir: str = "") -> str:
        ext = os.path.splitext(self.filename)[1].lower() or ".bin"
        ext = re.sub(r"[^a-z0-9.]", "", ext)[:8]
        name = secrets.token_hex(12) + ext
        rel = (subdir + "/" + name) if subdir else name
        return file_put(rel, self.data, self.content_type)


# ---------------------------------------------------------------------------
# Arquivos: disco local + Supabase Storage
# ---------------------------------------------------------------------------
def _rel_path(path: str) -> str:
    return str(path or "").replace("\\", "/").lstrip("/")


def _full_path(rel: str) -> str:
    full = os.path.normpath(os.path.join(UPLOAD_DIR, rel))
    root = os.path.normpath(UPLOAD_DIR)
    if not full.startswith(root + os.sep):
        return ""
    return full


def file_put(rel: str, data: bytes, content_type: str = "") -> str:
    """Grava no disco e espelha no Storage (quando configurado)."""
    rel = _rel_path(rel)
    full = _full_path(rel)
    if not full:
        raise ValueError("caminho de arquivo invalido")
    os.makedirs(os.path.dirname(full), exist_ok=True)
    with open(full, "wb") as fh:
        fh.write(data)
    try:
        from app import supabase_storage

        supabase_storage.upload(rel, data, content_type)
    except Exception:
        pass
    return rel


def file_path(rel: str) -> str:
    """Caminho absoluto do arquivo; baixa do Storage se nao estiver no disco."""
    rel = _rel_path(rel)
    full = _full_path(rel)
    if not full:
        return ""
    if os.path.isfile(full):
        return full
    try:
        from app import supabase_storage

        data = supabase_storage.download(rel)
    except Exception:
        data = None
    if data is None:
        return ""
    try:
        os.makedirs(os.path.dirname(full), exist_ok=True)
        with open(full, "wb") as fh:
            fh.write(data)
    except OSError:
        return ""
    return full


def file_exists(rel: str) -> bool:
    return bool(file_path(rel))


def file_get(rel: str) -> bytes | None:
    full = file_path(rel)
    if not full:
        return None
    try:
        with open(full, "rb") as fh:
            return fh.read()
    except OSError:
        return None


def file_remove(rel: str) -> None:
    rel = _rel_path(rel)
    full = _full_path(rel)
    if full and os.path.isfile(full):
        try:
            os.remove(full)
        except OSError:
            pass
    try:
        from app import supabase_storage

        supabase_storage.remove(rel)
    except Exception:
        pass


def sniff_image_mime(data: bytes) -> str:
    """Descobre o tipo real de uma imagem pelos primeiros bytes."""
    if not data:
        return ""
    if data[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    if data[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif"
    return ""


# ---------------------------------------------------------------------------
# Banco
# ---------------------------------------------------------------------------
_local = threading.local()


def now_iso() -> str:
    return _dt.datetime.now(_dt.timezone.utc).replace(microsecond=0).isoformat()


def tz_offset_hours() -> float:
    """Fuso do painel. O host pode estar em UTC (Vercel), o cliente nao."""
    try:
        return float(os.environ.get("LIGZAP_TZ_OFFSET") or -3)
    except Exception:
        return -3.0


def tz_modifier() -> str:
    hours = tz_offset_hours()
    return f"{hours:+g} hours"


def local_date(column: str) -> str:
    """Expressao SQL da data local para uma coluna de timestamp ISO."""
    if USE_POSTGRES:
        return (
            "to_char((%s::timestamptz + interval '%s'), 'YYYY-MM-DD')"
            % (column, tz_modifier())
        )
    return f"date({column}, '{tz_modifier()}')"


def local_hour(column: str) -> str:
    """Hora local (0-23) de uma coluna de timestamp ISO."""
    if USE_POSTGRES:
        return (
            "CAST(EXTRACT(HOUR FROM (%s::timestamptz + interval '%s')) AS INTEGER)"
            % (column, tz_modifier())
        )
    return f"CAST(strftime('%H', {column}, '{tz_modifier()}') AS INTEGER)"


def today() -> str:
    # data local: as ligacoes da noite (21h em Brasilia) caem no dia certo,
    # mesmo quando o servidor roda em UTC
    return (
        _dt.datetime.now(_dt.timezone.utc) + _dt.timedelta(hours=tz_offset_hours())
    ).date().isoformat()


def local_now() -> _dt.datetime:
    """Agora no fuso do painel, sem tzinfo (o host pode estar em UTC)."""
    return (
        _dt.datetime.now(_dt.timezone.utc) + _dt.timedelta(hours=tz_offset_hours())
    ).replace(tzinfo=None)


def db():
    """Conexao por thread (o servidor e multi-thread).

    SQLite por padrao; Postgres quando `LIGZAP_DATABASE_URL` esta definida.
    """
    conn = getattr(_local, "conn", None)
    if conn is not None:
        return conn
    if USE_POSTGRES:
        from app import pgdb

        conn = pgdb.connect(DATABASE_URL)
    else:
        conn = sqlite3.connect(DB_PATH, timeout=30, isolation_level=None)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA foreign_keys=ON")
        conn.execute("PRAGMA busy_timeout=8000")
    _local.conn = conn
    return conn


def reset_db() -> None:
    """Descarta a conexao da thread (troca de banco ou conexao morta)."""
    conn = getattr(_local, "conn", None)
    if conn is not None:
        try:
            conn.close()
        except Exception:
            pass
    _local.conn = None


# ---------------------------------------------------------------------------
# Pool de conexoes (Postgres)
# ---------------------------------------------------------------------------
# O servidor abre uma thread por requisicao: sem pool cada requisicao deixaria
# uma conexao aberta ate o coletor passar, e o Postgres (15 conexoes no plano
# free) estourava. O pool devolve a conexao para a proxima requisicao.
_POOL: list = []
_POOL_LOCK = threading.Lock()
try:
    _POOL_SIZE = max(1, int(os.environ.get("LIGZAP_POOL") or 6))
except ValueError:
    _POOL_SIZE = 6


def db_checkout() -> None:
    if not USE_POSTGRES or getattr(_local, "conn", None) is not None:
        return
    pooled = None
    with _POOL_LOCK:
        if _POOL:
            pooled = _POOL.pop()
    if pooled is not None and pooled.ping():
        _local.conn = pooled
        return
    if pooled is not None:
        try:
            pooled.close()
        except Exception:
            pass
    from app import pgdb

    _local.conn = pgdb.connect(DATABASE_URL)


def db_checkin() -> None:
    if not USE_POSTGRES:
        return
    conn = getattr(_local, "conn", None)
    if conn is None:
        return
    _local.conn = None
    try:
        conn.reset()
    except Exception:
        try:
            conn.close()
        except Exception:
            pass
        return
    with _POOL_LOCK:
        if len(_POOL) < _POOL_SIZE:
            _POOL.append(conn)
            return
    try:
        conn.close()
    except Exception:
        pass




def q(sql: str, params: tuple | list = ()) -> list[dict]:
    cur = db().execute(sql, params)
    raw = cur.fetchall()
    if USE_POSTGRES:
        names = [col[0] for col in (cur.description or [])]
        rows = [dict(zip(names, row)) for row in raw]
    else:
        rows = [dict(r) for r in raw]
    cur.close()
    return rows


def q1(sql: str, params: tuple | list = ()) -> dict | None:
    rows = q(sql, params)
    return rows[0] if rows else None


def ex(sql: str, params: tuple | list = ()) -> int:
    cur = db().execute(sql, params)
    rid = cur.lastrowid
    cur.close()
    return rid or 0


def tx():
    """Contexto simples de transacao: `with tx(): ...`"""
    class _Tx:
        def __enter__(self):
            db().execute("BEGIN IMMEDIATE")
            return self

        def __exit__(self, exc_type, exc, tb):
            if exc_type:
                db().execute("ROLLBACK")
            else:
                db().execute("COMMIT")
            return False

    return _Tx()


SCHEMA = """
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL DEFAULT '',
  pass TEXT NOT NULL,
  plan TEXT NOT NULL DEFAULT 'pro',
  plan_status TEXT NOT NULL DEFAULT 'active',
  role TEXT NOT NULL DEFAULT 'user',
  created_at TEXT NOT NULL DEFAULT '',
  trial_ends TEXT
);
CREATE TABLE IF NOT EXISTS sessions(
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS numbers(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'offline',
  qr TEXT,
  connect_action TEXT,
  connected_at TEXT,
  last_seen TEXT,
  wa_name TEXT NOT NULL DEFAULT '',
  wa_device TEXT NOT NULL DEFAULT '',
  wa_wid TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS lists(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS contacts(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  list_id INTEGER REFERENCES lists(id) ON DELETE SET NULL,
  name TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL,
  vars TEXT NOT NULL DEFAULT '{}',
  tags TEXT NOT NULL DEFAULT '',
  last_result TEXT,
  last_called TEXT,
  photo_url TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_contacts_user ON contacts(user_id, list_id);
CREATE TABLE IF NOT EXISTS audios(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'upload',
  path TEXT NOT NULL DEFAULT '',
  duration_ms INTEGER NOT NULL DEFAULT 0,
  voice TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL DEFAULT '',
  size_bytes INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS campaigns(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'audio',
  list_id INTEGER REFERENCES lists(id) ON DELETE SET NULL,
  audio_id INTEGER REFERENCES audios(id) ON DELETE SET NULL,
  number_id INTEGER REFERENCES numbers(id) ON DELETE SET NULL,
  ring_ms INTEGER NOT NULL DEFAULT 25000,
  interval_min INTEGER NOT NULL DEFAULT 20,
  interval_max INTEGER NOT NULL DEFAULT 60,
  interval_sec INTEGER NOT NULL DEFAULT 0,
  window_start TEXT NOT NULL DEFAULT '09:00',
  window_end TEXT NOT NULL DEFAULT '18:00',
  days TEXT NOT NULL DEFAULT '[1,2,3,4,5]',
  daily_cap INTEGER NOT NULL DEFAULT 0,
  retry_no_answer INTEGER NOT NULL DEFAULT 1,
  record_audio INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'draft',
  post_rules TEXT NOT NULL DEFAULT '{}',
  remarketing_campaign_id INTEGER,
  single_call INTEGER NOT NULL DEFAULT 0,
  single_contact_id INTEGER,
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT
);
CREATE TABLE IF NOT EXISTS jobs(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL,
  contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  number_id INTEGER,
  position INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'queued',
  attempts INTEGER NOT NULL DEFAULT 0,
  claimed_by TEXT,
  claimed_at TEXT,
  started_at TEXT,
  ended_at TEXT,
  result TEXT,
  ring_ms INTEGER NOT NULL DEFAULT 0,
  listened_ms INTEGER NOT NULL DEFAULT 0,
  audio_ms INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  chat_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_jobs_campaign ON jobs(campaign_id, status);
CREATE INDEX IF NOT EXISTS idx_jobs_queue ON jobs(status, number_id);
CREATE TABLE IF NOT EXISTS calls(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER,
  campaign_id INTEGER,
  user_id INTEGER NOT NULL,
  contact_id INTEGER,
  number_id INTEGER,
  result TEXT,
  ring_ms INTEGER NOT NULL DEFAULT 0,
  listened_ms INTEGER NOT NULL DEFAULT 0,
  audio_ms INTEGER NOT NULL DEFAULT 0,
  recording TEXT,
  transcript TEXT,
  started_at TEXT,
  ended_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_calls_user ON calls(user_id, ended_at);
CREATE TABLE IF NOT EXISTS outbox(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  job_id INTEGER,
  phone TEXT NOT NULL,
  text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL,
  sent_at TEXT
);
CREATE TABLE IF NOT EXISTS events(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  type TEXT NOT NULL,
  message TEXT NOT NULL DEFAULT '',
  payload TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_user ON events(user_id, id);
CREATE TABLE IF NOT EXISTS settings(
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  tts_provider TEXT NOT NULL DEFAULT 'offline',
  tts_key TEXT NOT NULL DEFAULT '',
  tts_voice TEXT NOT NULL DEFAULT 'nova',
  webhook TEXT NOT NULL DEFAULT '',
  caller_id TEXT NOT NULL DEFAULT '',
  stt_url TEXT NOT NULL DEFAULT '',
  stt_key TEXT NOT NULL DEFAULT '',
  stt_model TEXT NOT NULL DEFAULT 'whisper-1',
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS documents(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  path TEXT NOT NULL DEFAULT '',
  mime TEXT NOT NULL DEFAULT 'application/pdf',
  size_bytes INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS auto_replies(
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 0,
  text TEXT NOT NULL DEFAULT '',
  audio_id INTEGER REFERENCES audios(id) ON DELETE SET NULL,
  document_id INTEGER REFERENCES documents(id) ON DELETE SET NULL,
  delay_seconds INTEGER NOT NULL DEFAULT 15,
  repeat_hours INTEGER NOT NULL DEFAULT 24,
  only_called INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS auto_reply_log(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  contact_id INTEGER,
  chat_id TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  sent_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'sent',
  error TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_auto_reply_log ON auto_reply_log(user_id, contact_id, sent_at);
"""


# colunas adicionadas depois da primeira versao do banco: (tabela, coluna, ddl)
MIGRATIONS = [
    ("campaigns", "record_audio", "INTEGER NOT NULL DEFAULT 1"),
    ("settings", "stt_url", "TEXT NOT NULL DEFAULT ''"),
    ("settings", "stt_key", "TEXT NOT NULL DEFAULT ''"),
    ("settings", "stt_model", "TEXT NOT NULL DEFAULT 'whisper-1'"),
    # identidade do WhatsApp Web conectado (nome do perfil, aparelho, wid)
    ("numbers", "wa_name", "TEXT NOT NULL DEFAULT ''"),
    ("numbers", "wa_device", "TEXT NOT NULL DEFAULT ''"),
    ("numbers", "wa_wid", "TEXT NOT NULL DEFAULT ''"),
    # campanha que recebe os contatos nao atendidos desta campanha
    ("campaigns", "remarketing_campaign_id", "INTEGER"),
    # ligacao avulsa (discagem unica) x campanha em lote
    ("campaigns", "single_call", "INTEGER NOT NULL DEFAULT 0"),
    # gancho de mensagens armado na aba do WhatsApp (diagnostico no painel)
    ("numbers", "inbound_hook", "INTEGER NOT NULL DEFAULT 0"),
    # estado do content script da aba (versao, botao de mensagem rapida, motivo)
    ("numbers", "diag", "TEXT NOT NULL DEFAULT ''"),
    # fila de mensagens pos-ligacao (post_rules) entregue pela extensao
    ("outbox", "claimed_at", "TEXT"),
    ("outbox", "attempts", "INTEGER NOT NULL DEFAULT 0"),
    ("outbox", "error", "TEXT NOT NULL DEFAULT ''"),
    # contato unico da ligacao avulsa: evita discar a lista "Avulsos" inteira
    ("campaigns", "single_contact_id", "INTEGER"),
    # estado de cada resposta automatica (pending/sent/failed)
    ("auto_reply_log", "status", "TEXT NOT NULL DEFAULT 'sent'"),
    ("auto_reply_log", "error", "TEXT NOT NULL DEFAULT ''"),
    # intervalo fixo em segundos entre ligacoes (0 = usa interval_min/interval_max)
    ("campaigns", "interval_sec", "INTEGER NOT NULL DEFAULT 0"),
    # foto de perfil do contato, baixada da pagina do WhatsApp Web pela extensao
    ("contacts", "photo_url", "TEXT NOT NULL DEFAULT ''"),
    # quebra de ritmo: pausa a cada N ligacoes (burst_size=0 desliga)
    ("campaigns", "burst_size", "INTEGER NOT NULL DEFAULT 0"),
    ("campaigns", "burst_pause_sec", "INTEGER NOT NULL DEFAULT 0"),
    ("campaigns", "burst_count", "INTEGER NOT NULL DEFAULT 0"),
    ("campaigns", "burst_until", "TEXT"),
    # rodizio de audios: JSON com ids, ex: [26, 23]
    ("campaigns", "audio_ids", "TEXT"),
]


def _columns(conn, table: str) -> set[str]:
    if USE_POSTGRES:
        try:
            return set(conn.table_columns(table))
        except Exception:
            return set()
    try:
        rows = conn.execute(f"PRAGMA table_info({table})").fetchall()
    except sqlite3.Error:
        return set()
    return {str(row["name"]) for row in rows}


def migrate(conn) -> None:
    """Idempotente: adiciona colunas que nao existem no banco em uso."""
    for table, column, ddl in MIGRATIONS:
        if column in _columns(conn, table):
            continue
        try:
            conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {ddl}")
        except Exception as exc:
            print(f"  aviso: migracao {table}.{column}: {exc}")
    # campanhas antigas de discagem unica ganham a marca que separa no painel
    try:
        conn.execute(
            "UPDATE campaigns SET single_call=1 WHERE single_call=0"
            " AND (name LIKE 'Avulsa %' OR name LIKE 'Avulsa·%'"
            "      OR name LIKE 'Ligacao avulsa:%' OR name LIKE 'Ligação avulsa:%')"
        )
    except Exception:
        pass
    conn.commit()


def init_db() -> None:
    conn = db()
    conn.executescript(SCHEMA)
    migrate(conn)


# ---------------------------------------------------------------------------
# Senhas e tokens
# ---------------------------------------------------------------------------
_SCRYPT = dict(n=2 ** 14, r=8, p=1, dklen=32)


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    dk = hashlib.scrypt(password.encode(), salt=salt, maxmem=0, **_SCRYPT)
    import base64

    return "scrypt$%d$%d$%d$%s$%s" % (
        _SCRYPT["n"], _SCRYPT["r"], _SCRYPT["p"],
        base64.b64encode(salt).decode(), base64.b64encode(dk).decode(),
    )


def verify_password(password: str, encoded: str) -> bool:
    try:
        scheme, n, r, p, salt_b64, dk_b64 = encoded.split("$")
        import base64

        salt = base64.b64decode(salt_b64)
        expected = base64.b64decode(dk_b64)
        actual = hashlib.scrypt(
            password.encode(), salt=salt, n=int(n), r=int(r), p=int(p),
            dklen=len(expected), maxmem=0,
        )
        return hmac.compare_digest(actual, expected)
    except Exception:
        return False


_DUMMY = hash_password("dummy-password-constant-time")


def create_session(user_id: int) -> str:
    """Token assinado (HMAC) + linha em `sessions`.

    A assinatura e o que mantem a sessao valida quando o banco e recriado
    (no Vercel cada instancia tem seu proprio /tmp). A linha continua sendo
    gravada para o logout e a listagem local funcionarem como antes.
    """
    row = q1("SELECT email, name FROM users WHERE id=?", (user_id,)) or {}
    now = _dt.datetime.now(_dt.timezone.utc)
    expires = now + _dt.timedelta(days=30)
    token = _sign_token(
        {
            "u": int(user_id),
            "e": row.get("email") or "",
            "n": row.get("name") or "",
            "x": int(expires.timestamp()),
        }
    )
    ex(
        "INSERT OR REPLACE INTO sessions(token,user_id,created_at,expires_at) VALUES(?,?,?,?)",
        (token, user_id, now.isoformat(), expires.isoformat()),
    )
    return token


def user_from_token(token: str) -> dict | None:
    if not token:
        return None
    payload = _check_token(token)
    if not payload:
        return None
    user_id = int(payload.get("u") or 0)
    if not user_id:
        return None
    # o e-mail assinado manda: o id local muda entre bancos (SQLite de uma
    # instancia, Postgres de producao) e nao pode virar outra conta
    email = str(payload.get("e") or "").strip().lower()
    if email:
        row = q1("SELECT * FROM users WHERE lower(email)=?", (email,))
        if row:
            return row
    row = q1("SELECT * FROM users WHERE id=?", (user_id,))
    if row:
        return row
    if not email:
        return None
    # banco recriado (outra instancia): devolve a conta a partir do que o token carrega
    try:
        with tx():
            ex(
                "INSERT OR IGNORE INTO users(id,email,name,pass,created_at) VALUES(?,?,?,?,?)",
                (user_id, email, str(payload.get("n") or ""), hash_password(secrets.token_urlsafe(16)), now_iso()),
            )
    except Exception:
        pass
    return q1("SELECT * FROM users WHERE lower(email)=?", (email,))


_SESSION_SECRET = os.environ.get("LIGZAP_SECRET") or "vocalis-call-sessao-v1"


def _sign_token(payload: dict) -> str:
    raw = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    body = base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")
    mac = hmac.new(_SESSION_SECRET.encode("utf-8"), body.encode("ascii"), hashlib.sha256).hexdigest()
    return body + "." + mac


def _check_token(token: str) -> dict | None:
    try:
        body, mac = token.rsplit(".", 1)
    except ValueError:
        return None
    expected = hmac.new(_SESSION_SECRET.encode("utf-8"), body.encode("ascii"), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(mac, expected):
        return None
    try:
        pad = "=" * (-len(body) % 4)
        payload = json.loads(base64.urlsafe_b64decode(body + pad).decode("utf-8"))
    except Exception:
        return None
    if int(payload.get("x") or 0) < int(time.time()):
        return None
    return payload


# ---------------------------------------------------------------------------
# Roteamento
# ---------------------------------------------------------------------------
ROUTES: list[tuple[str, re.Pattern, Callable, bool]] = []


def route(method: str, pattern: str, *, login: bool = True):
    """Registra uma rota. `pattern` e regex ancorado; grupos viram ctx.path_params numerados."""
    compiled = re.compile("^" + pattern + "/?$")

    def deco(fn):
        ROUTES.append((method.upper(), compiled, fn, login))
        return fn

    return deco


def get(pattern: str, *, login: bool = True):
    return route("GET", pattern, login=login)


def post(pattern: str, *, login: bool = True):
    return route("POST", pattern, login=login)


def delete(pattern: str, *, login: bool = True):
    return route("DELETE", pattern, login=login)


def patch(pattern: str, *, login: bool = True):
    return route("PATCH", pattern, login=login)


class Ctx:
    def __init__(self, method: str, path: str, query: dict, headers: dict, raw: bytes,
                 body: dict, files: dict, params: dict, token: str | None):
        self.method = method
        self.path = path
        self.query = query
        self.headers = headers
        self.raw = raw
        self.body = body
        self.files = files
        self.path_params = params
        self.token = token
        self.user: dict | None = None

    # helpers
    def need(self, *keys) -> None:
        missing = [k for k in keys if self.body.get(k) in (None, "")]
        if missing:
            raise HttpError(400, f"Campo obrigatorio: {', '.join(missing)}", "missing_field")

    def arg(self, key: str, default: Any = None) -> Any:
        v = self.body.get(key, default)
        return v if v not in (None, "") else default

    @property
    def user_id(self) -> int:
        if not self.user:
            raise HttpError(401, "Sessao expirada. Entre de novo.", "unauthenticated")
        return int(self.user["id"])


# ---------------------------------------------------------------------------
# Multipart (upload de audio)
# ---------------------------------------------------------------------------
def parse_multipart(content_type: str, raw: bytes) -> dict[str, UploadedFile]:
    m = re.search(r'boundary="?([^";]+)"?', content_type or "")
    if not m:
        return {}
    boundary = ("--" + m.group(1)).encode()
    files: dict[str, UploadedFile] = {}
    for part in raw.split(boundary):
        if not part or part in (b"--\r\n", b"--", b"\r\n"):
            continue
        if b"\r\n\r\n" not in part:
            continue
        head, data = part.split(b"\r\n\r\n", 1)
        data = data[:-2] if data.endswith(b"\r\n") else data
        text = head.decode("utf-8", "replace")
        name_m = re.search(r'name="([^"]*)"', text)
        file_m = re.search(r'filename="([^"]*)"', text)
        if not name_m:
            continue
        name = name_m.group(1)
        if file_m:
            ctype = re.search(r"Content-Type:\s*([^\r\n;]+)", text)
            files[name] = UploadedFile(
                file_m.group(1) or "audio.bin",
                (ctype.group(1).strip() if ctype else "application/octet-stream"),
                data,
            )
        else:
            files[name] = UploadedFile("", "text/plain", data)
    return files


def form_value(files: dict[str, UploadedFile], key: str, default: str = "") -> str:
    f = files.get(key)
    return f.data.decode("utf-8", "replace") if f else default


# ---------------------------------------------------------------------------
# Eventos / outbox / helpers de dominio
# ---------------------------------------------------------------------------
def log_event(user_id: int, type_: str, message: str = "", **payload) -> None:
    ex(
        "INSERT INTO events(user_id,type,message,payload,created_at) VALUES(?,?,?,?,?)",
        (user_id, type_, message, json.dumps(payload, ensure_ascii=False), now_iso()),
    )


def normalize_phone(raw: str) -> str:
    digits = re.sub(r"\D", "", raw or "")
    if not digits:
        return ""
    if digits.startswith("55") and len(digits) >= 12:
        return digits
    if len(digits) in (10, 11):
        return "55" + digits
    return digits


def result_label(result: str) -> str:
    return {
        "listened": "Ouviu o audio inteiro",
        "partial": "Desligou no meio do audio",
        "answered": "Atendeu (sem audio)",
        "no_answer": "Nao atendeu",
        "busy": "Recusou / ocupado",
        "not_on_whatsapp": "Numero sem WhatsApp",
        "talked": "Conversou (ao vivo)",
        "hangup_panel": "Desligada pelo painel",
        "error": "Erro",
    }.get(result or "", "Sem resultado")


def _ogg_duration_ms(head: bytes, tail: bytes) -> int:
    """Granule position do ultimo page Ogg (Opus usa 48 kHz e tem pre-skip)."""
    import struct

    rate = 48000
    pre_skip = 0
    at = head.find(b"OpusHead")
    if at >= 0:
        if len(head) >= at + 12:
            pre_skip = struct.unpack("<H", head[at + 10:at + 12])[0]
    else:
        vorbis = head.find(b"\x01vorbis")
        if vorbis >= 0 and len(head) >= vorbis + 16:
            rate = struct.unpack("<I", head[vorbis + 12:vorbis + 16])[0] or 44100

    best = -1
    start = 0
    while True:
        pos = tail.find(b"OggS", start)
        if pos < 0 or pos + 14 > len(tail):
            break
        granule = struct.unpack("<q", tail[pos + 6:pos + 14])[0]
        if granule > best:
            best = granule
        start = pos + 4
    if best <= 0:
        return 0
    samples = max(0, best - pre_skip)
    return int(samples / (rate or 48000) * 1000)


def _mp4_duration_ms(head: bytes) -> int:
    import struct

    at = head.find(b"mvhd")
    if at < 0 or len(head) < at + 24:
        return 0
    version = head[at + 4]
    try:
        if version == 1:
            timescale = struct.unpack(">I", head[at + 20:at + 24])[0]
            duration = struct.unpack(">Q", head[at + 24:at + 32])[0]
        else:
            timescale = struct.unpack(">I", head[at + 12:at + 16])[0]
            duration = struct.unpack(">I", head[at + 16:at + 20])[0]
    except struct.error:
        return 0
    if not timescale or not duration:
        return 0
    return int(duration / timescale * 1000)


def _mp3_duration_ms(head: bytes, size: int) -> int:
    offset = 0
    if head[:3] == b"ID3" and len(head) >= 10:
        offset = 10 + ((head[6] & 0x7F) << 21 | (head[7] & 0x7F) << 14 | (head[8] & 0x7F) << 7 | (head[9] & 0x7F))
    pos = offset
    rates = (44100, 48000, 32000)
    while pos + 4 <= len(head):
        if head[pos] == 0xFF and (head[pos + 1] & 0xE0) == 0xE0:
            version = (head[pos + 1] >> 3) & 0x03
            layer = (head[pos + 1] >> 1) & 0x03
            br_index = (head[pos + 2] >> 4) & 0x0F
            sr_index = (head[pos + 2] >> 2) & 0x03
            if layer == 1 and 0 < br_index < 15 and sr_index < 3:
                table = (
                    (0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320)
                    if version == 3
                    else (0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160)
                )
                bitrate = table[br_index] * 1000
                rate = rates[sr_index]
                if version == 2:
                    rate //= 2
                elif version == 0:
                    rate //= 4
                if bitrate:
                    return int((size - pos) * 8 / bitrate * 1000)
        pos += 1
    return 0


def audio_duration_ms(path: str) -> int:
    """Duracao real de OGG/Opus, WAV, MP3 e M4A sem bibliotecas externas."""
    full = file_path(path)
    try:
        size = os.path.getsize(full)
        with open(full, "rb") as fh:
            head = fh.read(65536)
            tail = b""
            if size > 65536:
                fh.seek(max(0, size - 65536))
                tail = fh.read(65536)
        if head[:4] == b"OggS":
            ms = _ogg_duration_ms(head, tail or head)
            if ms:
                return ms
        if head[:4] == b"RIFF" and head[8:12] == b"WAVE":
            import struct

            pos = 12
            byte_rate = 0
            data_size = 0
            while pos + 8 <= len(head):
                cid = head[pos:pos + 4]
                chunk = struct.unpack("<I", head[pos + 4:pos + 8])[0]
                if cid == b"fmt ":
                    byte_rate = struct.unpack("<I", head[pos + 16:pos + 20])[0]
                elif cid == b"data":
                    data_size = chunk or (size - pos - 8)
                    break
                pos += 8 + chunk + (chunk & 1)
            if byte_rate and data_size:
                return int(data_size / byte_rate * 1000)
        if b"ftyp" in head[:64]:
            ms = _mp4_duration_ms(head)
            if ms:
                return ms
        ms = _mp3_duration_ms(head, size)
        if ms:
            return ms
        # ultimo recurso: estimativa por tamanho a 128 kbps
        return int(size / 16000 * 1000)
    except Exception:
        return 0


def generate_tone_wav(text: str, seconds: float = 2.0, freq: float = 440.0) -> bytes:
    """WAV sintetico para o modo sem provedor de TTS: garante fluxo completo em demonstracao."""
    import math
    import struct

    rate = 16000
    frames = int(rate * max(0.5, seconds))
    body = bytearray()
    for i in range(frames):
        # dois tons alternados + envelope suave
        f = freq if (i // (rate // 4)) % 2 == 0 else freq * 1.5
        env = min(1.0, min(i, frames - i) / (rate * 0.05))
        val = int(12000 * env * math.sin(2 * math.pi * f * i / rate))
        body += struct.pack("<h", val)
    header = b"RIFF" + struct.pack("<I", 36 + len(body)) + b"WAVE"
    header += b"fmt " + struct.pack("<IHHIIHH", 16, 1, 1, rate, rate * 2, 2, 16)
    header += b"data" + struct.pack("<I", len(body))
    return header + bytes(body)


def csv_escape(value: Any) -> str:
    s = str(value if value is not None else "")
    if any(c in s for c in ',"\n\r'):
        return '"' + s.replace('"', '""') + '"'
    return s


def to_csv(rows: list[dict], columns: list[str]) -> str:
    out = [",".join(columns)]
    for r in rows:
        out.append(",".join(csv_escape(r.get(c)) for c in columns))
    return "\ufeff" + "\r\n".join(out) + "\r\n"
