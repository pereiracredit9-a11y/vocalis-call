"""Numeros de WhatsApp do usuario: listagem, criacao, remocao, QR e acoes.

O QR e entregue pelo worker como data-URL e volta ao cliente exatamente como
esta gravado. As acoes de conectar/desconectar apenas enfileiram um pedido em
`connect_action`; o worker consome e limpa o campo.
"""
from __future__ import annotations

from . import core

VALID_ACTIONS = ("connect", "disconnect")


def number_public(row: dict) -> dict:
    return {
        "id": row["id"],
        "label": row["label"] or "",
        "phone": row["phone"] or "",
        "status": row["status"] or "offline",
        "qr": row["qr"],
        "connected_at": row["connected_at"],
        "last_seen": row["last_seen"],
        # identidade do WhatsApp Web que esta nesta maquina
        "wa_name": row.get("wa_name") or "",
        "wa_device": row.get("wa_device") or "",
        "wa_wid": row.get("wa_wid") or "",
    }


def _calls_today(user_id: int, number_id: int) -> int:
    """Jobs encerrados com sucesso neste numero na data local de hoje."""
    row = core.q1(
        "SELECT COUNT(*) AS c FROM jobs"
        " WHERE user_id=? AND number_id=? AND status='done' AND "
        + core.local_date("ended_at") + "=?",
        (user_id, number_id, core.today()),
    )
    return int(row["c"]) if row else 0


def _own(ctx) -> dict:
    row = core.q1(
        "SELECT * FROM numbers WHERE id=? AND user_id=?",
        (int(ctx.path_params["id"]), ctx.user_id),
    )
    if not row:
        raise core.HttpError(404, "Numero nao encontrado", "not_found")
    return row


@core.get("/api/app/numbers")
def numbers_list(ctx):
    user_id = ctx.user_id
    rows = core.q("SELECT * FROM numbers WHERE user_id=? ORDER BY id", (user_id,))

    counts: dict[int, int] = {}
    for item in core.q(
        "SELECT number_id, COUNT(*) AS c FROM jobs"
        " WHERE user_id=? AND status='done' AND " + core.local_date("ended_at") + "=?"
        " GROUP BY number_id",
        (user_id, core.today()),
    ):
        counts[int(item["number_id"] or 0)] = int(item["c"])

    numbers = []
    for row in rows:
        number = number_public(row)
        number["calls_today"] = counts.get(int(row["id"]), 0)
        numbers.append(number)

    return 200, {"numbers": numbers, "limits": {"max": 0}}


@core.post("/api/app/numbers")
def numbers_create(ctx):
    body = ctx.body if isinstance(ctx.body, dict) else {}
    user_id = ctx.user_id
    label = str(body.get("label") or "").strip()[:60]
    if not label:
        raise core.HttpError(400, "Informe um nome para o numero", "missing_field")

    number_id = core.ex(
        "INSERT INTO numbers(user_id,label,phone,status,qr,created_at) VALUES(?,?,?,?,?,?)",
        (user_id, label, "", "offline", None, core.now_iso()),
    )
    core.log_event(user_id, "number", f"Numero {label} adicionado")

    created = core.q1("SELECT * FROM numbers WHERE id=?", (number_id,))
    number = number_public(created)
    number["calls_today"] = 0
    return 200, {"number": number}


@core.delete(r"/api/app/numbers/(?P<id>\d+)")
def numbers_delete(ctx):
    row = _own(ctx)
    core.ex("DELETE FROM numbers WHERE id=? AND user_id=?", (int(row["id"]), ctx.user_id))
    core.log_event(ctx.user_id, "number", f"Numero {row['label'] or row['id']} removido")
    return 200, {"ok": True, "id": int(row["id"])}


@core.get(r"/api/app/numbers/(?P<id>\d+)/qr")
def numbers_qr(ctx):
    row = _own(ctx)
    return 200, {"qr": row["qr"], "status": row["status"]}


@core.post(r"/api/app/numbers/(?P<id>\d+)/action")
def numbers_action(ctx):
    body = ctx.body if isinstance(ctx.body, dict) else {}
    user_id = ctx.user_id
    row = _own(ctx)
    action = str(body.get("action") or "").strip().lower()

    if action == "connect":
        # O worker le connect_action, abre o WhatsApp Web e devolve o QR no heartbeat.
        core.ex(
            "UPDATE numbers SET connect_action='connect', status='connecting'"
            " WHERE id=? AND user_id=?",
            (int(row["id"]), user_id),
        )
    elif action == "disconnect":
        core.ex(
            "UPDATE numbers SET connect_action='disconnect', status='offline', qr=NULL"
            " WHERE id=? AND user_id=?",
            (int(row["id"]), user_id),
        )
    else:
        raise core.HttpError(400, "Acao invalida. Use connect ou disconnect.", "invalid_action")

    core.log_event(user_id, "number", f"Acao {action} no numero {row['label'] or row['id']}")

    fresh = core.q1("SELECT * FROM numbers WHERE id=?", (int(row["id"]),))
    if not fresh:
        raise core.HttpError(404, "Numero nao encontrado", "not_found")
    number = number_public(fresh)
    number["calls_today"] = _calls_today(user_id, int(row["id"]))
    return 200, {"number": number}
