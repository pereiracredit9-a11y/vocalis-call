"""API de contatos e listas (agent C).

Rotas:
    GET    /api/app/lists
    POST   /api/app/lists {name}
    DELETE /api/app/lists/<id>
    GET    /api/app/contacts?list_id=&q=&page=&page_size=
    POST   /api/app/contacts {name,phone,list_id,vars,tags}
    PATCH  /api/app/contacts/<id>
    DELETE /api/app/contacts/<id>
    POST   /api/app/contacts/import {csv,list_name,create_list}

Regras:
    - telefone normalizado com core.normalize_phone e exige 10..13 digitos
    - duplicado dentro da mesma lista -> 409 "duplicate"
    - telefone invalido / duplicado na planilha -> linha contada em `skipped`
    - apagar lista nao apaga contatos: list_id vira NULL
"""
from __future__ import annotations

import csv
import io
import json
import math
import re
import unicodedata

from app import core

# Sem planos: contatos nao tem teto.
PAGE_SIZE = 25
MAX_ERRORS = 25
MAX_TAGS = 20

PHONE_KEYS = {
    "telefone", "telefones", "phone", "phones", "numero", "numeros", "number",
    "whatsapp", "whats", "celular", "fone", "tel",
}
NAME_KEYS = {"nome", "name", "nomecompleto", "contato", "fullname", "cliente"}
TAG_KEYS = {"tags", "tag", "etiqueta", "etiquetas", "labels"}


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
def _clean(value, limit: int = 120) -> str:
    return str(value if value is not None else "").strip()[:limit]


def _as_int(value, default: int | None = None) -> int | None:
    try:
        return int(str(value).strip())
    except Exception:
        return default


def _parse_vars(value) -> dict:
    """Aceita dict, JSON em string ou pares chave=valor separados por ; ou quebra de linha."""
    if isinstance(value, dict):
        out = {}
        for k, v in value.items():
            key = _clean(k, 60)
            if key:
                out[key] = _clean(v, 400)
        return out
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return {}
        if text.startswith("{"):
            try:
                loaded = json.loads(text)
            except Exception:
                loaded = None
            if isinstance(loaded, dict):
                return _parse_vars(loaded)
        out = {}
        for part in re.split(r"[;\n]+", text):
            if "=" not in part:
                continue
            key, val = part.split("=", 1)
            key = _clean(key, 60)
            if key:
                out[key] = _clean(val, 400)
        return out
    return {}


def _parse_tags(value) -> list[str]:
    if value is None:
        return []
    items = value if isinstance(value, (list, tuple)) else re.split(r"[,;|]+", str(value))
    out = []
    for item in items:
        tag = _clean(item, 40)
        if tag and tag not in out:
            out.append(tag)
        if len(out) >= MAX_TAGS:
            break
    return out


def _vars_from_row(raw: str) -> dict:
    if not raw:
        return {}
    try:
        loaded = json.loads(raw)
    except Exception:
        return {}
    return loaded if isinstance(loaded, dict) else {}


def _contact_dto(row: dict) -> dict:
    return {
        "id": row["id"],
        "list_id": row["list_id"],
        "name": row.get("name") or "",
        "phone": row.get("phone") or "",
        "vars": _vars_from_row(row.get("vars") or "{}"),
        "tags": _parse_tags(row.get("tags") or ""),
        "last_result": row.get("last_result"),
        "last_called": row.get("last_called"),
        "photo_url": row.get("photo_url") or "",
        "created_at": row.get("created_at"),
    }


def _contact_total(user_id: int) -> int:
    row = core.q1("SELECT COUNT(*) AS n FROM contacts WHERE user_id=?", (user_id,))
    return int(row["n"] if row else 0)


def _guard_limit(user: dict, user_id: int, adding: int = 1) -> int:
    """Contatos nao tem limite. Devolve o total atual."""
    return _contact_total(user_id)


def _get_list(user_id: int, list_id: int) -> dict:
    row = core.q1("SELECT * FROM lists WHERE id=? AND user_id=?", (list_id, user_id))
    if not row:
        raise core.HttpError(404, "Lista nao encontrada.", "not_found")
    return row


def _optional_list(user_id: int, list_id) -> int | None:
    if list_id in (None, "", 0, "0"):
        return None
    lid = _as_int(list_id)
    if not lid:
        raise core.HttpError(400, "Lista invalida.", "invalid_list")
    _get_list(user_id, lid)
    return lid


def _phone_digits(phone: str) -> str:
    return re.sub(r"\D", "", phone or "")


def _normalize_or_fail(raw) -> str:
    phone = core.normalize_phone(str(raw or ""))
    digits = _phone_digits(phone)
    if not (10 <= len(digits) <= 13):
        raise core.HttpError(
            400, "Telefone invalido. Use DDD + numero (10 a 13 digitos).", "invalid_phone"
        )
    return phone


def _duplicate(user_id: int, phone: str, list_id: int | None, ignore_id: int | None = None):
    sql = "SELECT id FROM contacts WHERE user_id=? AND phone=?"
    params: list = [user_id, phone]
    if list_id is None:
        sql += " AND list_id IS NULL"
    else:
        sql += " AND list_id=?"
        params.append(list_id)
    if ignore_id:
        sql += " AND id<>?"
        params.append(ignore_id)
    return core.q1(sql, params)


def _duplicate_error(phone: str) -> core.HttpError:
    return core.HttpError(
        409,
        f"O telefone {phone} ja esta nessa lista.",
        "duplicate",
        {"phone": phone},
    )


# ---------------------------------------------------------------------------
# Listas
# ---------------------------------------------------------------------------
@core.get(r"/api/app/lists")
def list_lists(ctx):
    rows = core.q(
        """
        SELECT l.id, l.name, l.created_at,
               (SELECT COUNT(*) FROM contacts c WHERE c.list_id=l.id AND c.user_id=l.user_id) AS count
        FROM lists l WHERE l.user_id=?
        ORDER BY l.name COLLATE NOCASE
        """,
        (ctx.user_id,),
    )
    for r in rows:
        r["count"] = int(r.get("count") or 0)
    total = core.q1("SELECT COUNT(*) AS n FROM contacts WHERE user_id=?", (ctx.user_id,))
    return 200, {"lists": rows, "total_contacts": int(total["n"] if total else 0)}


@core.post(r"/api/app/lists")
def create_list(ctx):
    name = _clean(ctx.body.get("name"), 80)
    if not name:
        raise core.HttpError(400, "Informe o nome da lista.", "missing_field")
    exists = core.q1(
        "SELECT id FROM lists WHERE user_id=? AND name=? COLLATE NOCASE", (ctx.user_id, name)
    )
    if exists:
        raise core.HttpError(409, "Ja existe uma lista com esse nome.", "duplicate", {"id": exists["id"]})
    list_id = core.ex(
        "INSERT INTO lists(user_id,name,created_at) VALUES(?,?,?)",
        (ctx.user_id, name, core.now_iso()),
    )
    core.log_event(ctx.user_id, "list", f"Lista criada: {name}", list_id=list_id)
    return 200, {"list": {"id": list_id, "name": name, "count": 0}}


@core.delete(r"/api/app/lists/(?P<id>\d+)")
def delete_list(ctx):
    list_id = int(ctx.path_params["id"])
    row = _get_list(ctx.user_id, list_id)
    with core.tx():
        # contatos ficam sem lista, nunca sao apagados junto
        core.ex(
            "UPDATE contacts SET list_id=NULL WHERE list_id=? AND user_id=?",
            (list_id, ctx.user_id),
        )
        core.ex("DELETE FROM lists WHERE id=? AND user_id=?", (list_id, ctx.user_id))
    core.log_event(ctx.user_id, "list", f"Lista apagada: {row['name']}", list_id=list_id)
    return 200, {"ok": True, "id": list_id}


# ---------------------------------------------------------------------------
# Contatos
# ---------------------------------------------------------------------------
@core.get(r"/api/app/contacts")
def list_contacts(ctx):
    uid = ctx.user_id
    where = ["user_id=?"]
    params: list = [uid]

    list_raw = ctx.query.get("list_id") or ""
    if list_raw and str(list_raw).lower() != "all":
        lid = _as_int(list_raw)
        if lid:
            where.append("list_id=?")
            params.append(lid)

    term = (ctx.query.get("q") or "").strip()
    if term:
        digits = _phone_digits(term)
        only_phone = digits and not re.search(r"[^\d\s\-()+.]+", term)
        if only_phone:
            where.append("phone LIKE ?")
            params.append(f"%{digits}%")
        else:
            where.append("(name LIKE ? OR phone LIKE ?)")
            params.extend([f"%{term}%", f"%{term}%"])

    clause = " AND ".join(where)
    count_row = core.q1(f"SELECT COUNT(*) AS n FROM contacts WHERE {clause}", params)
    total = int(count_row["n"] if count_row else 0)

    page = max(1, _as_int(ctx.query.get("page"), 1) or 1)
    size = max(1, min(200, _as_int(ctx.query.get("page_size"), PAGE_SIZE) or PAGE_SIZE))
    pages = max(1, math.ceil(total / size)) if total else 1
    if page > pages:
        page = pages

    rows = core.q(
        f"SELECT * FROM contacts WHERE {clause} "
        "ORDER BY name COLLATE NOCASE, id LIMIT ? OFFSET ?",
        params + [size, (page - 1) * size],
    )

    return 200, {
        "contacts": [_contact_dto(r) for r in rows],
        "total": total,
        "page": page,
        "pages": pages,
        "page_size": size,
    }


@core.get(r"/api/app/contacts/(?P<id>\d+)/photo", login=False)
def serve_contact_photo(ctx):
    """Serve a foto de perfil guardada (o painel usa <img> com ?token=)."""
    token = (ctx.query.get("token") or ctx.token or "").strip()
    user = core.user_from_token(token)
    if not user:
        raise core.HttpError(401, "Sessao expirada. Entre de novo.", "unauthenticated")

    cid = int(ctx.path_params["id"])
    row = core.q1(
        "SELECT id, photo_url FROM contacts WHERE id=? AND user_id=?",
        (cid, user["id"]),
    )
    if not row or not (row.get("photo_url") or ""):
        raise core.HttpError(404, "Este contato ainda nao tem foto.", "not_found")

    data = core.file_get(f"photos/{user['id']}/{cid}")
    if not data:
        raise core.HttpError(404, "Foto nao encontrada no armazenamento.", "not_found")

    ctype = core.sniff_image_mime(data) or "image/jpeg"
    return 200, core.Raw(data, ctype, {
        "Cache-Control": "private, max-age=86400",
        "Content-Disposition": "inline",
    })


@core.post(r"/api/app/contacts")
def create_contact(ctx):
    uid = ctx.user_id
    phone = _normalize_or_fail(ctx.body.get("phone"))
    name = _clean(ctx.body.get("name"), 120)
    list_id = _optional_list(uid, ctx.body.get("list_id"))
    vars_ = _parse_vars(ctx.body.get("vars"))
    tags = _parse_tags(ctx.body.get("tags"))

    if _duplicate(uid, phone, list_id):
        raise _duplicate_error(phone)
    _guard_limit(ctx.user, uid)

    now = core.now_iso()
    contact_id = core.ex(
        "INSERT INTO contacts(user_id,list_id,name,phone,vars,tags,created_at) "
        "VALUES(?,?,?,?,?,?,?)",
        (uid, list_id, name, phone, json.dumps(vars_, ensure_ascii=False), ",".join(tags), now),
    )
    core.log_event(uid, "contact", f"Contato criado: {name or phone}", contact_id=contact_id)

    row = core.q1("SELECT * FROM contacts WHERE id=?", (contact_id,))
    return 200, {"contact": _contact_dto(row)}


@core.patch(r"/api/app/contacts/(?P<id>\d+)")
def update_contact(ctx):
    uid = ctx.user_id
    contact_id = int(ctx.path_params["id"])
    row = core.q1("SELECT * FROM contacts WHERE id=? AND user_id=?", (contact_id, uid))
    if not row:
        raise core.HttpError(404, "Contato nao encontrado.", "not_found")

    body = ctx.body
    sets, params = [], []

    phone = row["phone"]
    phone_changed = False
    if "phone" in body:
        new_phone = _normalize_or_fail(body.get("phone"))
        if new_phone != row["phone"]:
            phone = new_phone
            phone_changed = True

    list_id = row["list_id"]
    list_changed = "list_id" in body
    if list_changed:
        list_id = _optional_list(uid, body.get("list_id"))

    if phone_changed or list_changed:
        if _duplicate(uid, phone, list_id, ignore_id=contact_id):
            raise _duplicate_error(phone)
        if phone_changed:
            sets.append("phone=?")
            params.append(phone)
        if list_changed:
            sets.append("list_id=?")
            params.append(list_id)

    if "name" in body:
        sets.append("name=?")
        params.append(_clean(body.get("name"), 120))

    if "vars" in body:
        vars_ = _parse_vars(body.get("vars"))
        sets.append("vars=?")
        params.append(json.dumps(vars_, ensure_ascii=False))

    if "tags" in body:
        sets.append("tags=?")
        params.append(",".join(_parse_tags(body.get("tags"))))

    if not sets:
        return 200, {"contact": _contact_dto(row)}

    params.extend([contact_id, uid])
    core.ex(f"UPDATE contacts SET {', '.join(sets)} WHERE id=? AND user_id=?", params)
    updated = core.q1("SELECT * FROM contacts WHERE id=?", (contact_id,))
    core.log_event(uid, "contact", f"Contato atualizado: {updated.get('name') or updated.get('phone')}",
                   contact_id=contact_id)
    return 200, {"contact": _contact_dto(updated)}


@core.delete(r"/api/app/contacts/(?P<id>\d+)")
def delete_contact(ctx):
    uid = ctx.user_id
    contact_id = int(ctx.path_params["id"])
    row = core.q1("SELECT * FROM contacts WHERE id=? AND user_id=?", (contact_id, uid))
    if not row:
        raise core.HttpError(404, "Contato nao encontrado.", "not_found")
    core.ex("DELETE FROM contacts WHERE id=? AND user_id=?", (contact_id, uid))
    core.log_event(uid, "contact", f"Contato removido: {row.get('name') or row.get('phone')}",
                   contact_id=contact_id)
    return 200, {"ok": True, "id": contact_id}


# ---------------------------------------------------------------------------
# Importacao de planilha
# ---------------------------------------------------------------------------
def _norm_key(text: str) -> str:
    plain = unicodedata.normalize("NFKD", text or "")
    plain = "".join(ch for ch in plain if not unicodedata.combining(ch))
    return re.sub(r"[^a-z0-9]+", "", plain.lower())


def _parse_csv(text: str) -> list[tuple[int, dict]]:
    """Le o CSV/TSV colado. Devolve [(linha, {name, phone, tags, vars})]."""
    text = (text or "").lstrip("\ufeff")
    lines = text.splitlines()
    first = next((ln for ln in lines if ln.strip()), "")
    delimiter = ";" if first.count(";") > first.count(",") else ","

    reader = csv.reader(io.StringIO(text), delimiter=delimiter)
    header: list[str] | None = None
    phone_col = -1
    name_col = -1
    tag_col = -1
    var_cols: list[tuple[int, str]] = []
    out: list[tuple[int, dict]] = []

    for line_no, raw in enumerate(reader, start=1):
        cells = [str(c) for c in raw]
        if not any(c.strip() for c in cells):
            continue
        if header is None:
            header = cells
            for idx, cell in enumerate(header):
                key = _norm_key(cell)
                if not key:
                    continue
                if phone_col < 0 and key in PHONE_KEYS:
                    phone_col = idx
                elif name_col < 0 and key in NAME_KEYS:
                    name_col = idx
                elif tag_col < 0 and key in TAG_KEYS:
                    tag_col = idx
                else:
                    var_cols.append((idx, cell.strip() or key))
            if phone_col < 0:
                raise core.HttpError(
                    400,
                    "A planilha precisa de uma coluna de telefone (telefone, phone, numero ou whatsapp).",
                    "missing_phone_column",
                )
            continue

        def cell(idx: int) -> str:
            return cells[idx].strip() if 0 <= idx < len(cells) else ""

        vars_: dict = {}
        for idx, key in var_cols:
            val = cell(idx)
            if val:
                vars_[key] = val

        out.append((line_no, {
            "name": _clean(cell(name_col), 120) if name_col >= 0 else "",
            "phone": cell(phone_col),
            "tags": _clean(cell(tag_col), 300) if tag_col >= 0 else "",
            "vars": vars_,
        }))

    if header is None:
        raise core.HttpError(400, "A planilha esta vazia.", "empty_csv")
    return out


@core.post(r"/api/app/contacts/import")
def import_contacts(ctx):
    uid = ctx.user_id
    text = ctx.body.get("csv") or ctx.body.get("text") or ctx.body.get("content") or ""
    if not str(text).strip():
        raise core.HttpError(400, "Cole o conteudo da planilha para importar.", "missing_csv")

    list_name = _clean(ctx.body.get("list_name"), 80)
    raw_create = ctx.body.get("create_list", True)
    if isinstance(raw_create, str):
        create_list = raw_create.strip().lower() not in ("", "0", "false", "nao", "no", "off")
    else:
        create_list = raw_create is not False

    lists_row = None
    if list_name:
        lists_row = core.q1(
            "SELECT * FROM lists WHERE user_id=? AND name=? COLLATE NOCASE", (uid, list_name)
        )
        if not lists_row and create_list:
            new_id = core.ex(
                "INSERT INTO lists(user_id,name,created_at) VALUES(?,?,?)",
                (uid, list_name, core.now_iso()),
            )
            lists_row = {"id": new_id, "name": list_name}
        elif not lists_row:
            raise core.HttpError(
                404,
                f'A lista "{list_name}" nao existe. Marque "criar lista" para cria-la.',
                "list_not_found",
            )

    list_id = lists_row["id"] if lists_row else None
    rows = _parse_csv(str(text))

    if list_id is None:
        existing = {
            r["phone"]
            for r in core.q("SELECT phone FROM contacts WHERE user_id=? AND list_id IS NULL", (uid,))
        }
    else:
        existing = {
            r["phone"]
            for r in core.q(
                "SELECT phone FROM contacts WHERE user_id=? AND list_id=?", (uid, list_id)
            )
        }

    imported = 0
    skipped = 0
    errors: list[dict] = []
    imported_ids: list[int] = []
    now = core.now_iso()

    with core.tx():
        for line_no, item in rows:
            phone = core.normalize_phone(item["phone"])
            digits = _phone_digits(phone)
            if not (10 <= len(digits) <= 13):
                skipped += 1
                if len(errors) < MAX_ERRORS:
                    errors.append({
                        "line": line_no,
                        "phone": _clean(item["phone"], 40),
                        "error": "Telefone invalido",
                    })
                continue
            if phone in existing:
                skipped += 1
                continue

            tags = _parse_tags(item["tags"])
            contact_id = core.ex(
                "INSERT INTO contacts(user_id,list_id,name,phone,vars,tags,created_at) "
                "VALUES(?,?,?,?,?,?,?)",
                (
                    uid, list_id, item["name"], phone,
                    json.dumps(item["vars"], ensure_ascii=False),
                    ",".join(tags), now,
                ),
            )
            existing.add(phone)
            imported_ids.append(contact_id)
            imported += 1

    core.log_event(
        uid, "contact",
        f"Importacao: {imported} contato(s), {skipped} ignorado(s)",
        imported=imported, skipped=skipped, list_id=list_id,
    )

    sample = []
    if imported_ids:
        marks = ",".join("?" for _ in imported_ids[:3])
        sample_rows = core.q(
            f"SELECT * FROM contacts WHERE id IN ({marks}) ORDER BY id", imported_ids[:3]
        )
        sample = [_contact_dto(r) for r in sample_rows]

    list_count = 0
    if list_id:
        cnt = core.q1("SELECT COUNT(*) AS n FROM contacts WHERE list_id=? AND user_id=?", (list_id, uid))
        list_count = int(cnt["n"] if cnt else 0)

    return 200, {
        "imported": imported,
        "skipped": skipped,
        "errors": errors,
        "sample": sample,
        "list": (
            {"id": lists_row["id"], "name": lists_row["name"], "count": list_count}
            if lists_row else None
        ),
    }
