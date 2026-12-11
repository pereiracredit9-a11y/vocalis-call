"""Adaptador Postgres (Supabase) com a mesma cara do sqlite3 usado no projeto.

O painel inteiro fala com o banco por `core.q`, `core.q1`, `core.ex` e
`core.tx`, e o SQL e escrito no dialeto do SQLite. Este modulo traduz esse
dialeto na hora da execucao, para o mesmo codigo rodar em SQLite (padrao,
local) e em Postgres (quando `LIGZAP_DATABASE_URL` esta definida).

O que e traduzido:

    ?                       -> %s          (marcador de parametro)
    LIKE / NOT LIKE         -> ILIKE       (SQLite compara texto sem caixa)
    INSERT OR IGNORE        -> ON CONFLICT DO NOTHING
    INSERT OR REPLACE       -> ON CONFLICT (pk) DO UPDATE SET ...
    INSERT (sem RETURNING)  -> RETURNING id (preserva `lastrowid` do `ex`)
    BEGIN IMMEDIATE         -> BEGIN
    INTEGER PRIMARY KEY AUTOINCREMENT -> BIGSERIAL PRIMARY KEY   (DDL)
    INTEGER                 -> BIGINT      (DDL, para casar com BIGSERIAL)

Sem dependencias alem do pg8000 (Python puro, instala no Vercel e no Windows).
"""
from __future__ import annotations

import datetime as _dt
import json
import re
import threading
from urllib.parse import unquote, urlparse

try:  # pragma: no cover - ausencia do pacote cai no SQLite
    import pg8000.dbapi as _pg
except Exception:  # pragma: no cover
    _pg = None


class PgError(RuntimeError):
    """Erro de configuracao/conexao do Postgres."""


_CONNECT_TIMEOUT = 12

_INSERT_RE = re.compile(
    r"^\s*insert\s+(or\s+(?:ignore|replace)\s+)?into\s+(\"[^\"]+\"|[\w.]+)", re.I
)
_INSERT_COLS_RE = re.compile(r"^\s*insert\s+into\s+(?:\"[^\"]+\"|[\w.]+)\s*\(([^)]*)\)", re.I)


def parse_url(url: str) -> dict:
    """postgresql://user:pass@host:port/db -> argumentos do pg8000."""
    parsed = urlparse(url)
    if not parsed.hostname:
        raise PgError("LIGZAP_DATABASE_URL invalida: falta o host.")
    return {
        "user": unquote(parsed.username or "postgres"),
        "password": unquote(parsed.password or ""),
        "host": parsed.hostname,
        "port": parsed.port or 5432,
        "database": (parsed.path or "/postgres").lstrip("/") or "postgres",
    }


def _literal(value) -> str:
    """Valor Python -> literal SQL seguro (aspas dobradas, sem interpolar entrada)."""
    if value is None:
        return "NULL"
    if isinstance(value, bool):
        return "TRUE" if value else "FALSE"
    if isinstance(value, (int, float)):
        return repr(value)
    if isinstance(value, (bytes, bytearray, memoryview)):
        return "'\\x" + bytes(value).hex() + "'::bytea"
    if isinstance(value, (_dt.datetime, _dt.date, _dt.time)):
        return "'" + value.isoformat() + "'"
    if isinstance(value, (dict, list, tuple)):
        return _literal(json.dumps(value, ensure_ascii=False, default=str))
    return "'" + str(value).replace("'", "''") + "'"


def _inline(sql: str, params) -> str:
    """Troca os %s pelos literais, na ordem.

    O pooler de transacao do Supabase (porta 6543) nao mantem prepared
    statements entre round-trips: o caminho estendido do pg8000 (Parse/Bind
    separados) cai com "unnamed prepared statement does not exist". Mandando
    o SQL final num unico Query (protocolo simples) o problema desaparece.
    """
    parts = sql.split("%s")
    if len(parts) - 1 < len(params):
        # consulta com menos marcadores que valores: nada a fazer alem do obvio
        params = list(params)[: len(parts) - 1]
    out = [parts[0]]
    for index, value in enumerate(params):
        out.append(_literal(value))
        out.append(parts[index + 1] if index + 1 < len(parts) else "")
    return "".join(out)


# ---------------------------------------------------------------------------
# Traducao do SQL
# ---------------------------------------------------------------------------
_AGG_RE = re.compile(r"\b(SUM|AVG)\s*\(", re.I)
_BOOL_HINT = re.compile(
    r"(?<![<>!=])=(?!=)|<>|\bnot\s+in\b|\bin\s*\(|\bbetween\b|\bis\s+(?:not\s+)?null\b|\blike\b",
    re.I,
)


def _wrap_bool_aggregates(sql: str) -> str:
    """SUM/AVG de expressao booleana: SQLite conta 1/0, Postgres exige CASE.

    Cobre `SUM(status='done')` e `SUM(result IN (...))` sem tocar em
    `SUM(CASE WHEN ...)` (que ja e numerico) nem em `COUNT(*)`.
    """
    if "SUM" not in sql.upper() and "AVG" not in sql.upper():
        return sql
    out: list[str] = []
    pos = 0
    size = len(sql)
    while True:
        match = _AGG_RE.search(sql, pos)
        if not match:
            out.append(sql[pos:])
            break
        start = match.end()
        depth = 1
        i = start
        quote = ""
        while i < size:
            ch = sql[i]
            if quote:
                if ch == quote:
                    if i + 1 < size and sql[i + 1] == quote:
                        i += 2
                        continue
                    quote = ""
                i += 1
                continue
            if ch in ("'", '"'):
                quote = ch
                i += 1
                continue
            if ch == "(":
                depth += 1
            elif ch == ")":
                depth -= 1
                if depth == 0:
                    break
            i += 1
        if depth:
            out.append(sql[pos:])
            break
        arg = sql[start:i].strip()
        low = arg.lower()
        wrap = bool(arg) and not low.startswith(("case", "distinct")) and bool(_BOOL_HINT.search(arg))
        out.append(sql[pos:start])
        out.append("CASE WHEN %s THEN 1 ELSE 0 END" % arg if wrap else arg)
        pos = i
    return "".join(out)


def _rewrite_code(chunk: str) -> str:
    """Trechos fora de aspas: parametros, LIKE e COLLATE NOCASE."""
    chunk = re.sub(
        r"([\w.]+)\s*=\s*\?\s+COLLATE\s+NOCASE", r"lower(\1) = lower(?)", chunk, flags=re.I
    )
    chunk = re.sub(r"\bCOLLATE\s+NOCASE\b", "", chunk, flags=re.I)
    chunk = chunk.replace("?", "%s")
    chunk = re.sub(r"\bNOT\s+LIKE\b", "NOT ILIKE", chunk, flags=re.I)
    chunk = re.sub(r"\bLIKE\b", "ILIKE", chunk, flags=re.I)
    return chunk


def _map_sql(sql: str) -> str:
    """Aplica as trocas de trecho de codigo sem tocar no conteudo das aspas."""
    sql = _wrap_bool_aggregates(sql)
    out: list[str] = []
    buf: list[str] = []
    i = 0
    size = len(sql)
    while i < size:
        ch = sql[i]
        if ch in ("'", '"'):
            out.append(_rewrite_code("".join(buf)))
            buf = []
            quote = ch
            lit = [ch]
            i += 1
            while i < size:
                cur = sql[i]
                if cur == quote:
                    if i + 1 < size and sql[i + 1] == quote:
                        lit.append(quote * 2)
                        i += 2
                        continue
                    lit.append(quote)
                    i += 1
                    break
                lit.append(cur)
                i += 1
            out.append("".join(lit))
            continue
        if ch == "-" and sql[i : i + 2] == "--":
            out.append(_rewrite_code("".join(buf)))
            buf = []
            end = sql.find("\n", i)
            if end < 0:
                out.append(sql[i:])
                i = size
                break
            out.append(sql[i:end])
            i = end
            continue
        buf.append(ch)
        i += 1
    out.append(_rewrite_code("".join(buf)))
    return "".join(out)


def _split_statements(script: str) -> list[str]:
    """Divide um script DDL em comandos, respeitando aspas."""
    parts: list[str] = []
    buf: list[str] = []
    i = 0
    size = len(script)
    while i < size:
        ch = script[i]
        if ch in ("'", '"'):
            quote = ch
            buf.append(ch)
            i += 1
            while i < size:
                buf.append(script[i])
                if script[i] == quote:
                    if i + 1 < size and script[i + 1] == quote:
                        buf.append(script[i + 1])
                        i += 2
                        continue
                    i += 1
                    break
                i += 1
            continue
        if ch == ";":
            stmt = "".join(buf).strip()
            if stmt:
                parts.append(stmt)
            buf = []
            i += 1
            continue
        buf.append(ch)
        i += 1
    tail = "".join(buf).strip()
    if tail:
        parts.append(tail)
    return parts


def _ddl(sql: str) -> str:
    """SQLite DDL -> Postgres DDL."""
    sql = re.sub(
        r"\binteger\s+primary\s+key\s+autoincrement\b",
        "BIGSERIAL PRIMARY KEY",
        sql,
        flags=re.I,
    )
    sql = re.sub(r"\bINTEGER\b", "BIGINT", sql)
    sql = re.sub(r"\binteger\b", "BIGINT", sql)
    return sql


class _Cursor:
    """Cursor do sqlite3: fetchall/fetchone/lastrowid/close."""

    def __init__(self, cursor):
        self._cursor = cursor
        self.lastrowid = None
        self.description = cursor.description

    def fetchall(self) -> list:
        return self._cursor.fetchall()

    def fetchone(self):
        return self._cursor.fetchone()

    @property
    def rowcount(self) -> int:
        try:
            return int(self._cursor.rowcount)
        except Exception:
            return -1

    def close(self) -> None:
        try:
            self._cursor.close()
        except Exception:
            pass


class Database:
    """Conexao logica equivalente a `sqlite3.Connection`."""

    def __init__(self, url: str):
        if _pg is None:
            raise PgError(
                "pg8000 nao esta instalado. Rode: py -m pip install pg8000"
            )
        self.url = url
        self._args = parse_url(url)
        self._conn = None
        self._lock = threading.RLock()
        self._has_id: dict[str, bool] = {}
        self._pks: dict[str, list[str]] = {}
        self._in_tx = False
        # porta 6543 = pooler de transacao (Supabase). Exige protocolo simples.
        self._tx_pool = int(self._args.get("port") or 0) == 6543
        self._connect()

    # -- conexao ---------------------------------------------------------
    def _connect(self) -> None:
        try:
            conn = _pg.connect(timeout=_CONNECT_TIMEOUT, **self._args)
            conn.autocommit = True
        except Exception as exc:
            raise PgError(f"Nao foi possivel conectar no Postgres: {exc}") from exc
        self._conn = conn

    def close(self) -> None:
        try:
            if self._conn:
                self._conn.close()
        except Exception:
            pass
        self._conn = None

    def commit(self) -> None:
        try:
            self._conn.commit()
        except Exception:
            pass

    def rollback(self) -> None:
        try:
            self._conn.rollback()
        except Exception:
            pass

    def ping(self) -> bool:
        """Conexao do pool ainda responde?"""
        try:
            cur = self._conn.cursor()
            try:
                cur.execute("SELECT 1")
                cur.fetchall()
            finally:
                try:
                    cur.close()
                except Exception:
                    pass
            return True
        except Exception:
            return False

    def reset(self) -> None:
        """Fecha transacao pendente antes de devolver a conexao ao pool."""
        if not self._in_tx:
            return
        try:
            cur = self._conn.cursor()
            try:
                cur.execute("ROLLBACK")
            finally:
                try:
                    cur.close()
                except Exception:
                    pass
        finally:
            self._in_tx = False

    # -- metadados -------------------------------------------------------
    def _scalar(self, sql: str, params: tuple = ()) -> list[str]:
        cur = self._conn.cursor()
        try:
            if self._tx_pool and params:
                cur.execute(_inline(sql, params))
            else:
                cur.execute(sql, params)
            return [str(row[0]) for row in cur.fetchall()]
        finally:
            try:
                cur.close()
            except Exception:
                pass

    def table_columns(self, table: str) -> list[str]:
        return self._scalar(
            "SELECT column_name FROM information_schema.columns"
            " WHERE table_schema='public' AND table_name=%s ORDER BY ordinal_position",
            (table,),
        )

    def has_id(self, table: str) -> bool:
        if table not in self._has_id:
            self._has_id[table] = "id" in self.table_columns(table)
        return self._has_id[table]

    def pk_columns(self, table: str) -> list[str]:
        if table not in self._pks:
            rows = self._scalar(
                "SELECT kcu.column_name FROM information_schema.table_constraints tc"
                " JOIN information_schema.key_column_usage kcu"
                "   ON kcu.constraint_name = tc.constraint_name"
                "  AND kcu.table_schema = tc.table_schema"
                " WHERE tc.table_schema='public' AND tc.table_name=%s"
                "   AND tc.constraint_type='PRIMARY KEY'"
                " ORDER BY kcu.ordinal_position",
                (table,),
            )
            self._pks[table] = rows
        return self._pks[table]

    # -- execucao --------------------------------------------------------
    def _prepare(self, sql: str) -> str:
        stripped = sql.strip()
        if re.match(r"^\s*begin\s+immediate\b", stripped, re.I):
            return "BEGIN"
        if re.match(r"^\s*(create|alter|drop|pragma)\b", stripped, re.I):
            return stripped
        match = _INSERT_RE.match(stripped)
        if not match:
            return stripped
        flavor = (match.group(1) or "").lower()
        table = match.group(2).strip('"')
        body = stripped.rstrip().rstrip(";")
        if flavor:
            body = re.sub(
                r"^\s*insert\s+or\s+(?:ignore|replace)\s+into", "INSERT INTO", body, flags=re.I
            )
            if "ignore" in flavor:
                if not re.search(r"\bon\s+conflict\b", body, re.I):
                    body += " ON CONFLICT DO NOTHING"
            else:
                cols_match = _INSERT_COLS_RE.match(body)
                cols = []
                if cols_match:
                    cols = [
                        c.strip().strip('"')
                        for c in cols_match.group(1).split(",")
                        if c.strip()
                    ]
                pk = self.pk_columns(table)
                updatable = [c for c in cols if c not in pk]
                if pk and updatable:
                    body += " ON CONFLICT (%s) DO UPDATE SET %s" % (
                        ", ".join(pk),
                        ", ".join(f"{c} = excluded.{c}" for c in updatable),
                    )
                elif not re.search(r"\bon\s+conflict\b", body, re.I):
                    body += " ON CONFLICT DO NOTHING"
        if not re.search(r"\breturning\b", body, re.I) and self.has_id(table):
            body += " RETURNING id"
        return body

    def execute(self, sql: str, params: tuple | list = ()) -> _Cursor:
        text = self._prepare(sql)
        text = _map_sql(text)
        args = tuple(params or ())
        with self._lock:
            try:
                return self._run(text, args)
            except Exception as exc:
                if not _is_connection_error(exc):
                    raise
                # conexao caiu (pooler/inatividade): reabre e tenta de novo
                self._connect()
                return self._run(text, args)

    def _run(self, text: str, args: tuple) -> _Cursor:
        if self._tx_pool and args:
            text = _inline(text, args)
            args = ()
        cur = self._conn.cursor()
        head = text.lstrip()[:12].upper()
        try:
            cur.execute(text, args)
            if head.startswith("BEGIN"):
                self._in_tx = True
            elif head.startswith("COMMIT") or head.startswith("ROLLBACK"):
                self._in_tx = False
            wrapped = _Cursor(cur)
            if text.lstrip()[:6].lower() == "insert" and cur.description:
                row = cur.fetchone()
                if row:
                    wrapped.lastrowid = row[0]
                wrapped.description = cur.description
            return wrapped
        except Exception:
            try:
                cur.close()
            except Exception:
                pass
            raise

    def executescript(self, script: str) -> None:
        for stmt in _split_statements(script):
            if stmt.startswith("PRAGMA"):
                continue
            prepared = _ddl(stmt)
            with self._lock:
                cur = self._conn.cursor()
                try:
                    cur.execute(_map_sql(prepared))
                except Exception as exc:
                    message = str(exc).lower()
                    if "already exists" in message or "duplicate" in message:
                        continue
                    raise
                finally:
                    try:
                        cur.close()
                    except Exception:
                        pass


def _is_connection_error(exc: Exception) -> bool:
    name = type(exc).__name__.lower()
    text = str(exc).lower()
    if "operational" in name or "interface" in name or "connection" in text:
        return True
    return any(
        token in text
        for token in (
            "connection is closed",
            "server closed",
            "terminating connection",
            "eof",
            # pooler trocou o backend no meio do protocolo: a instrucao nao
            # chegou a rodar, entao reconectar e repetir e seguro
            "unnamed prepared statement",
            "'c': '26000'",
        )
    )


def connect(url: str) -> Database:
    return Database(url)
