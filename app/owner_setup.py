"""Conteudo fixo do dono: campanha Robson + resposta automatica.

O Vercel roda em /tmp: cada instancia nova perde os arquivos enviados. Para a
campanha e a resposta continuarem existindo depois de um deploy ou cold start,
os anexos vivem no repositorio (`assets/robson/`) e sao recriados aqui sempre
que a conta do dono ainda nao tem essa campanha.
"""
from __future__ import annotations

import os
import secrets

from . import core

ASSET_DIR = os.path.join(core.BASE_DIR, "assets", "robson")
AUDIO_ASSET = "audio-robson.ogg"
CALL_AUDIO_ASSET = "audio-ligacao.ogg"
PDF_ASSET = "fortvia-truck.pdf"

AUDIO_NAME = "Audio Robson - apresentacao"
CALL_AUDIO_NAME = "Audio Ligacao - Robson"
PDF_NAME = "FORTvia Truck - apresentacao"
LIST_NAME = "Robson"
CAMPAIGN_NAME = "Robson"

MESSAGE = (
    "Olá, {nome}! Tudo bem?\n\n"
    "Quero apresentar a você a FORTvia, um novo conceito em proteção veicular para caminhões pesados.\n\n"
    "Estou encaminhando nosso portfólio para que você conheça melhor nossa estrutura, nossas soluções e o "
    "trabalho que estamos desenvolvendo para oferecer mais segurança e tranquilidade a quem vive do transporte.\n\n"
    "Acredito que confiança se constrói com transparência, compromisso e resultados.\n\n"
    "Conheça também nossos canais:\n\n"
    "Robson Silva: https://www.instagram.com/robsonsilvabrr?dmpr=MTd4OTE2Z2t4ZHZqMw%3D%3D&utm_source=qr\n\n"
    "FORTvia: https://www.instagram.com/fortvia?lqvp=MThuOGFicDd1bWQxNg%3D%3D&utm_source=qr\n\n"
    "Será um prazer apresentar nosso trabalho e construir uma parceria com você!\n\n"
    "FORTvia — Proteção para quem move o Brasil."
)


def _store(asset: str, subdir: str) -> tuple[str, int] | None:
    src = os.path.join(ASSET_DIR, asset)
    if not os.path.isfile(src):
        return None
    ext = os.path.splitext(asset)[1].lower() or ".bin"
    name = secrets.token_hex(12) + ext
    folder = os.path.join(core.UPLOAD_DIR, subdir)
    os.makedirs(folder, exist_ok=True)
    with open(src, "rb") as fh:
        data = fh.read()
    with open(os.path.join(folder, name), "wb") as fh:
        fh.write(data)
    return os.path.join(subdir, name), len(data)


def _audio(user_id: int, asset: str = AUDIO_ASSET, name: str = AUDIO_NAME) -> int | None:
    row = core.q1(
        "SELECT id FROM audios WHERE user_id=? AND name=? ORDER BY id LIMIT 1",
        (user_id, name),
    )
    if row:
        return int(row["id"])
    stored = _store(asset, "audios")
    if not stored:
        return None
    path, size = stored
    return int(core.ex(
        "INSERT INTO audios(user_id,name,kind,path,duration_ms,voice,text,size_bytes,created_at) "
        "VALUES(?,?,?,?,?,?,?,?,?)",
        (user_id, name, "upload", path, 0, "", "", size, core.now_iso()),
    ))


def _document(user_id: int) -> int | None:
    row = core.q1(
        "SELECT id FROM documents WHERE user_id=? AND name=? ORDER BY id LIMIT 1",
        (user_id, PDF_NAME),
    )
    if row:
        return int(row["id"])
    stored = _store(PDF_ASSET, "documents")
    if not stored:
        return None
    path, size = stored
    return int(core.ex(
        "INSERT INTO documents(user_id,name,path,mime,size_bytes,created_at) VALUES(?,?,?,?,?,?)",
        (user_id, PDF_NAME, path, "application/pdf", size, core.now_iso()),
    ))


def _list(user_id: int) -> int:
    row = core.q1(
        "SELECT id FROM lists WHERE user_id=? AND lower(name)=lower(?) ORDER BY id LIMIT 1",
        (user_id, LIST_NAME),
    )
    if row:
        return int(row["id"])
    return int(core.ex(
        "INSERT INTO lists(user_id,name,created_at) VALUES(?,?,?)",
        (user_id, LIST_NAME, core.now_iso()),
    ))


def _campaign(user_id: int, list_id: int, audio_id: int | None) -> int:
    row = core.q1(
        "SELECT id FROM campaigns WHERE user_id=? AND lower(name)=lower(?) ORDER BY id LIMIT 1",
        (user_id, CAMPAIGN_NAME),
    )
    if row:
        campaign_id = int(row["id"])
        if audio_id:
            core.ex(
                "UPDATE campaigns SET audio_id=? WHERE id=? AND user_id=?",
                (audio_id, campaign_id, user_id),
            )
        return campaign_id
    return int(core.ex(
        "INSERT INTO campaigns(user_id,name,kind,list_id,audio_id,number_id,ring_ms,interval_min,"
        "interval_max,window_start,window_end,days,daily_cap,retry_no_answer,record_audio,status,"
        "post_rules,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (user_id, CAMPAIGN_NAME, "audio", list_id, audio_id, None, 25000, 20, 60,
         "09:00", "18:00", "[1,2,3,4,5,6]", 0, 1, 1, "draft", "{}", core.now_iso()),
    ))


def _auto_reply(user_id: int, audio_id: int | None, document_id: int | None) -> None:
    row = core.q1("SELECT user_id FROM auto_replies WHERE user_id=?", (user_id,))
    if row:
        return
    core.ex(
        "INSERT INTO auto_replies(user_id,enabled,text,audio_id,document_id,delay_seconds,repeat_hours,"
        "only_called,updated_at) VALUES(?,?,?,?,?,?,?,?,?)",
        (user_id, 1, MESSAGE, audio_id, document_id, 15, 24, 1, core.now_iso()),
    )


def _fix_durations(user_id: int) -> None:
    """Corrige a duracao ja gravada quando o arquivo mostra outro valor."""
    for row in core.q("SELECT id, path, duration_ms FROM audios WHERE user_id=?", (user_id,)) or []:
        if not row.get("path"):
            continue
        ms = core.audio_duration_ms(row["path"])
        if ms and ms != int(row.get("duration_ms") or 0):
            core.ex("UPDATE audios SET duration_ms=? WHERE id=?", (ms, int(row["id"])))


def ensure() -> None:
    """Idempotente: so cria o que faltar para a conta do dono."""
    try:
        import seed

        user_id = seed.ensure_owner()
    except Exception:
        row = core.q1("SELECT id FROM users ORDER BY id LIMIT 1")
        if not row:
            return
        user_id = int(row["id"])

    audio_id = _audio(user_id, AUDIO_ASSET, AUDIO_NAME)
    call_audio_id = _audio(user_id, CALL_AUDIO_ASSET, CALL_AUDIO_NAME)
    document_id = _document(user_id)
    list_id = _list(user_id)
    _campaign(user_id, list_id, call_audio_id or audio_id)
    _auto_reply(user_id, audio_id, document_id)
    _fix_durations(user_id)
