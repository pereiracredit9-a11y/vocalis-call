"""Documentos (PDF) usados na resposta automatica.

A extensao baixa o arquivo com o token da sessao e envia no WhatsApp como
documento. O upload tambem chega por multipart, no mesmo padrao dos audios.
"""
from __future__ import annotations

import mimetypes
import os

from . import core

MAX_BYTES = 15 * 1024 * 1024
ALLOWED_EXT = {".pdf", ".doc", ".docx", ".xls", ".xlsx", ".jpg", ".jpeg", ".png"}


def _dto(row: dict) -> dict:
    return {
        "id": row["id"],
        "name": row["name"] or "Documento",
        "mime": row.get("mime") or "application/pdf",
        "size_bytes": int(row.get("size_bytes") or 0),
        "created_at": row["created_at"],
        "url": f"/api/app/documents/{row['id']}/file",
    }


def _own(ctx, doc_id: int) -> dict:
    row = core.q1("SELECT * FROM documents WHERE id=? AND user_id=?", (doc_id, ctx.user_id))
    if not row:
        raise core.HttpError(404, "Documento nao encontrado", "not_found")
    return row


@core.get(r"/api/app/documents")
def list_documents(ctx):
    rows = core.q("SELECT * FROM documents WHERE user_id=? ORDER BY id DESC", (ctx.user_id,))
    return 200, {"documents": [_dto(r) for r in rows]}


@core.post(r"/api/app/documents/upload")
def upload_document(ctx):
    uid = ctx.user_id
    file = ctx.files.get("file")
    if not file or not file.data:
        raise core.HttpError(400, "Selecione um arquivo.", "missing_file")
    if len(file.data) > MAX_BYTES:
        raise core.HttpError(
            413,
            "Arquivo com %.1f MB. O limite e 15 MB." % (len(file.data) / (1024 * 1024)),
            "too_large",
        )

    original = os.path.basename(file.filename or "")
    base_name = os.path.splitext(original)[0].strip()
    ext = os.path.splitext(original)[1].lower()
    if ext not in ALLOWED_EXT:
        raise core.HttpError(
            400, "Envie um PDF (ou doc, xls, imagem) para anexar na resposta.", "unsupported_type"
        )

    rel_path = file.save("documents")
    mime = (file.content_type or "").split(";")[0].strip().lower()
    if not mime or mime == "application/octet-stream":
        mime = mimetypes.guess_type(original)[0] or "application/pdf"
    name = core.form_value(ctx.files, "name", "").strip()[:90] or base_name[:90] or "Documento"

    doc_id = core.ex(
        "INSERT INTO documents(user_id,name,path,mime,size_bytes,created_at) VALUES(?,?,?,?,?,?)",
        (uid, name, rel_path, mime, len(file.data), core.now_iso()),
    )
    core.log_event(uid, "document", f"Documento enviado: {name}", document_id=doc_id, size=len(file.data))
    return 200, {"document": _dto(core.q1("SELECT * FROM documents WHERE id=?", (doc_id,)))}


@core.delete(r"/api/app/documents/(?P<id>\d+)")
def delete_document(ctx):
    row = _own(ctx, int(ctx.path_params["id"]))
    rel = row.get("path") or ""
    if rel:
        full = os.path.normpath(os.path.join(core.UPLOAD_DIR, rel))
        root = os.path.normpath(core.UPLOAD_DIR)
        if full.startswith(root + os.sep) and os.path.isfile(full):
            try:
                os.remove(full)
            except OSError:
                pass
    core.ex("DELETE FROM documents WHERE id=? AND user_id=?", (row["id"], ctx.user_id))
    core.log_event(ctx.user_id, "document", f"Documento removido: {row['name']}")
    return 200, {"ok": True, "id": int(row["id"])}


@core.get(r"/api/app/documents/(?P<id>\d+)/file", login=False)
def serve_document(ctx):
    token = (ctx.query.get("token") or ctx.token or "").strip()
    user = core.user_from_token(token)
    if not user:
        raise core.HttpError(401, "Sessao expirada. Entre de novo.", "unauthenticated")

    row = core.q1(
        "SELECT * FROM documents WHERE id=? AND user_id=?",
        (int(ctx.path_params["id"]), int(user["id"])),
    )
    if not row:
        raise core.HttpError(404, "Documento nao encontrado", "not_found")

    rel = row.get("path") or ""
    full = os.path.normpath(os.path.join(core.UPLOAD_DIR, rel))
    root = os.path.normpath(core.UPLOAD_DIR)
    if not full.startswith(root + os.sep) or not os.path.isfile(full):
        raise core.HttpError(404, "Arquivo nao esta mais no disco.", "not_found")

    with open(full, "rb") as fh:
        data = fh.read()

    mime = row.get("mime") or mimetypes.guess_type(full)[0] or "application/octet-stream"
    filename = os.path.basename(full)
    return 200, core.Raw(data, mime, {
        "Content-Disposition": f'attachment; filename="{filename}"',
    })
