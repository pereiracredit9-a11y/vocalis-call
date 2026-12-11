"""Copia o banco local (SQLite) e os arquivos de upload para o Supabase.

Uso:
    py tools/migrate_to_supabase.py            # banco + arquivos
    py tools/migrate_to_supabase.py --db-only
    py tools/migrate_to_supabase.py --files-only

Idempotente: linhas com o mesmo id sao ignoradas (`ON CONFLICT DO NOTHING`) e
arquivos sobrescrevem o que ja existe no bucket. Rode quantas vezes quiser.
"""
from __future__ import annotations

import os
import sqlite3
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from app import core, pgdb, supabase_storage  # noqa: E402

TABLES = [
    "users",
    "sessions",
    "numbers",
    "lists",
    "contacts",
    "audios",
    "documents",
    "campaigns",
    "jobs",
    "calls",
    "outbox",
    "events",
    "settings",
    "auto_replies",
    "auto_reply_log",
]

SEQ_TABLES = [
    "users",
    "numbers",
    "lists",
    "contacts",
    "audios",
    "documents",
    "campaigns",
    "jobs",
    "calls",
    "outbox",
    "events",
    "auto_reply_log",
]


def source_db() -> sqlite3.Connection:
    path = core.DB_PATH
    if not os.path.isfile(path):
        raise SystemExit(f"Banco local nao encontrado: {path}")
    conn = sqlite3.connect(path, timeout=15)
    conn.row_factory = sqlite3.Row
    return conn


def migrate_db(target: pgdb.Database) -> None:
    src = source_db()
    total = 0
    for table in TABLES:
        try:
            rows = src.execute(f"SELECT * FROM {table}").fetchall()
        except sqlite3.Error:
            print(f"  {table}: nao existe no SQLite, pulando")
            continue
        if not rows:
            print(f"  {table}: vazio")
            continue
        target_cols = set(target.table_columns(table))
        rows = [dict(r) for r in rows]
        cols = [c for c in rows[0].keys() if c in target_cols]
        if not cols:
            print(f"  {table}: nenhuma coluna em comum, pulando")
            continue
        placeholders = ",".join(["%s"] * len(cols))
        sql = (
            f"INSERT INTO {table}({','.join(cols)}) VALUES({placeholders})"
            " ON CONFLICT DO NOTHING"
        )
        inserted = 0
        for row in rows:
            try:
                target.execute(sql, tuple(row[c] for c in cols))
                inserted += 1
            except Exception as exc:
                print(f"  {table} id={row.get('id')}: {str(exc)[:140]}")
        total += inserted
        print(f"  {table}: {inserted}/{len(rows)} linhas")
    src.close()

    for table in SEQ_TABLES:
        try:
            target.execute(
                "SELECT setval(pg_get_serial_sequence(%s, 'id'),"
                " COALESCE((SELECT MAX(id) FROM " + table + "), 0) + 1, false)",
                (table,),
            )
        except Exception as exc:
            print(f"  sequencia {table}: {str(exc)[:120]}")
    print(f"  total: {total} linhas")


def migrate_files() -> None:
    if not supabase_storage.enabled():
        print("  Storage nao configurado (LIGZAP_SUPABASE_URL/KEY) - nada enviado")
        return
    root = core.UPLOAD_DIR
    if not os.path.isdir(root):
        print("  sem pasta de uploads local")
        return
    sent = 0
    size = 0
    for folder, _dirs, files in os.walk(root):
        for name in files:
            full = os.path.join(folder, name)
            rel = os.path.relpath(full, root).replace("\\", "/")
            try:
                with open(full, "rb") as fh:
                    data = fh.read()
            except OSError:
                continue
            if supabase_storage.upload(rel, data):
                sent += 1
                size += len(data)
    print(f"  {sent} arquivos ({size / (1024 * 1024):.1f} MB) no bucket")


def main() -> None:
    if not core.USE_POSTGRES:
        raise SystemExit("Defina LIGZAP_DATABASE_URL (ou use o .env.supabase).")
    print("Destino:", core.DATABASE_URL.split("@")[-1])
    target = pgdb.connect(core.DATABASE_URL)
    core.reset_db()
    core.init_db()

    db_only = "--db-only" in sys.argv
    files_only = "--files-only" in sys.argv
    if not files_only:
        print("Banco:")
        migrate_db(target)
    if not db_only:
        print("Arquivos:")
        migrate_files()
    target.close()
    print("Pronto.")


if __name__ == "__main__":
    main()
