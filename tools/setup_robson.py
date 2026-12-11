"""Cria a campanha Robson + resposta automatica na conta do dono.

Uso:
    py tools/setup_robson.py                 # servidor local
    py tools/setup_robson.py https://ligzap.vercel.app
"""
from __future__ import annotations

import glob
import json
import sys
import urllib.error
import urllib.request
import uuid

BASE = (sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8787").rstrip("/")
EMAIL = "ticleidson@gmail.com"
PASSWORD = "fortvia123"

AUDIO = glob.glob(r"C:\Users\devzxx\Downloads\audio robosn apresenta*.ogg")[0]
CALL_AUDIO = glob.glob(r"C:\Users\devzxx\Downloads\AUDIO LIGA*.ogg")[0]
PDF = r"C:\Users\devzxx\AppData\Local\Temp\opencode\fortvia_truck_115dpi.pdf"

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


def req(method, path, token=None, body=None, data=None, headers=None):
    hdrs = dict(headers or {})
    if token:
        hdrs["Authorization"] = "Bearer " + token
    payload = data
    if body is not None:
        payload = json.dumps(body).encode()
        hdrs["Content-Type"] = "application/json"
    r = urllib.request.Request(BASE + path, data=payload, method=method, headers=hdrs)
    try:
        with urllib.request.urlopen(r, timeout=180) as resp:
            raw = resp.read()
            try:
                return resp.status, json.loads(raw or b"{}")
            except Exception:
                return resp.status, {"bytes": len(raw)}
    except urllib.error.HTTPError as err:
        raw = err.read()
        try:
            return err.code, json.loads(raw or b"{}")
        except Exception:
            return err.code, {"raw": raw.decode("utf-8", "replace")[:300]}


def multipart(fields, file_path, field="file"):
    boundary = "----robson" + uuid.uuid4().hex
    name = file_path.rsplit("\\", 1)[-1].rsplit("/", 1)[-1]
    with open(file_path, "rb") as fh:
        blob = fh.read()
    parts = []
    for k, v in fields.items():
        parts.append(f"--{boundary}\r\nContent-Disposition: form-data; name=\"{k}\"\r\n\r\n{v}\r\n".encode())
    parts.append(
        (
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"{field}\"; filename=\"{name}\"\r\n"
            f"Content-Type: application/octet-stream\r\n\r\n"
        ).encode()
        + blob
        + b"\r\n"
    )
    parts.append(f"--{boundary}--\r\n".encode())
    return b"".join(parts), "multipart/form-data; boundary=" + boundary


def main() -> None:
    print("alvo:", BASE)
    st, d = req("POST", "/api/auth/login", body={"email": EMAIL, "password": PASSWORD})
    if st != 200:
        print("login falhou", st, d)
        sys.exit(1)
    token = d["token"]
    print("login ok:", d["user"]["email"])

    # audio
    st, audios = req("GET", "/api/app/audios", token)
    found = next((a for a in (audios.get("audios") or []) if a["name"].lower().startswith("audio robson")), None)
    if found:
        audio_id = found["id"]
        print("audio ja existia:", audio_id)
    else:
        blob, ctype = multipart({"name": "Audio Robson - apresentacao"}, AUDIO)
        st, res = req("POST", "/api/app/audios/upload", token, data=blob, headers={"Content-Type": ctype})
        if st != 200:
            print("upload do audio falhou", st, res)
            sys.exit(1)
        audio_id = res["audio"]["id"]
        print("audio enviado:", audio_id, res["audio"]["name"])

    # audio da ligacao (o que toca quando a pessoa atende)
    st, audios = req("GET", "/api/app/audios", token)
    found = next((a for a in (audios.get("audios") or []) if a["name"].lower().startswith("audio ligacao")), None)
    if found:
        call_audio_id = found["id"]
        print("audio da ligacao ja existia:", call_audio_id)
    else:
        blob, ctype = multipart({"name": "Audio Ligacao - Robson"}, CALL_AUDIO)
        st, res = req("POST", "/api/app/audios/upload", token, data=blob, headers={"Content-Type": ctype})
        if st != 200:
            print("upload do audio da ligacao falhou", st, res)
            sys.exit(1)
        call_audio_id = res["audio"]["id"]
        print("audio da ligacao enviado:", call_audio_id, res["audio"]["name"])

    # pdf
    st, docs = req("GET", "/api/app/documents", token)
    found = next((x for x in (docs.get("documents") or []) if "fortvia" in x["name"].lower()), None)
    if found:
        document_id = found["id"]
        print("pdf ja existia:", document_id)
    else:
        blob, ctype = multipart({"name": "FORTvia Truck - apresentacao"}, PDF)
        st, res = req("POST", "/api/app/documents/upload", token, data=blob, headers={"Content-Type": ctype})
        if st != 200:
            print("upload do pdf falhou", st, res)
            sys.exit(1)
        document_id = res["document"]["id"]
        print("pdf enviado:", document_id, res["document"]["name"], res["document"]["size_bytes"])

    # lista
    st, lists = req("GET", "/api/app/lists", token)
    row = next((x for x in (lists.get("lists") or []) if x["name"].strip().lower() == "robson"), None)
    if row:
        list_id = row["id"]
        print("lista ja existia:", list_id)
    else:
        st, res = req("POST", "/api/app/lists", token, body={"name": "Robson"})
        if st != 200:
            print("criacao da lista falhou", st, res)
            sys.exit(1)
        list_id = res["list"]["id"]
        print("lista criada:", list_id)

    # numero (opcional)
    st, numbers = req("GET", "/api/app/numbers", token)
    number_id = None
    for n in (numbers.get("numbers") or []):
        number_id = n["id"]
        break

    # campanha
    st, camps = req("GET", "/api/app/campaigns", token)
    row = next((c for c in (camps.get("campaigns") or []) if c["name"].strip().lower() == "robson"), None)
    if row:
        campaign_id = row["id"]
        st, res = req("PATCH", f"/api/app/campaigns/{campaign_id}", token, body={"audio_id": call_audio_id})
        if st == 200:
            print("campanha ja existia:", campaign_id, "| audio da ligacao atualizado")
        else:
            print("campanha ja existia:", campaign_id, "| audio nao atualizado", st, res.get("error"))
    else:
        st, res = req("POST", "/api/app/campaigns", token, body={
            "name": "Robson",
            "kind": "audio",
            "list_id": list_id,
            "audio_id": call_audio_id,
            "number_id": number_id,
            "ring_ms": 25000,
            "interval_min": 20,
            "interval_max": 60,
            "window_start": "09:00",
            "window_end": "18:00",
            "days": [1, 2, 3, 4, 5, 6],
            "daily_cap": 0,
            "retry_no_answer": 1,
            "record_audio": 1,
        })
        if st != 200:
            print("criacao da campanha falhou", st, res)
            sys.exit(1)
        campaign_id = res["campaign"]["id"]
        print("campanha criada:", campaign_id, res["campaign"]["name"])

    # resposta automatica
    st, res = req("POST", "/api/app/autoreply", token, body={
        "enabled": True,
        "text": MESSAGE,
        "audio_id": audio_id,
        "document_id": document_id,
        "delay_seconds": 15,
        "repeat_hours": 24,
        "only_called": True,
    })
    if st != 200:
        print("resposta automatica falhou", st, res)
        sys.exit(1)
    cfg = res["config"]
    print("resposta automatica:", "ativa" if cfg["enabled"] else "desligada",
          "| atraso", cfg["delay_seconds"], "s | so quem ligou:", cfg["only_called"],
          "| audio", bool(res["audio"]), "| pdf", bool(res["document"]))
    print("ok")


if __name__ == "__main__":
    main()
