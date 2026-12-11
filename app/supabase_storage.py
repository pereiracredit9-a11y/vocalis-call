"""Arquivos (audios, PDFs, gravacoes) no Supabase Storage.

No Vercel o disco e `/tmp`: some entre instancias. Com `LIGZAP_SUPABASE_URL` e
`LIGZAP_SUPABASE_KEY` definidas, todo upload vai tambem para o bucket privado
do Storage, e o download busca de la quando o arquivo nao esta no disco local
(que continua sendo o cache rapido da maquina).

Sem essas variaveis nada muda: o projeto segue usando o disco.
"""
from __future__ import annotations

import json
import mimetypes
import os
import urllib.error
import urllib.request

TIMEOUT = 20


def _config() -> tuple[str, str, str]:
    url = (os.environ.get("LIGZAP_SUPABASE_URL") or "").strip().rstrip("/")
    key = (os.environ.get("LIGZAP_SUPABASE_KEY") or "").strip()
    bucket = (os.environ.get("LIGZAP_SUPABASE_BUCKET") or "vocalis").strip()
    return url, key, bucket


def enabled() -> bool:
    url, key, _ = _config()
    return bool(url and key)


def _request(method: str, path: str, data: bytes | None = None, ctype: str = "") -> tuple[int, bytes]:
    url, key, _ = _config()
    if not url or not key:
        return 0, b""
    headers = {
        "apikey": key,
        "Authorization": "Bearer " + key,
    }
    if data is not None:
        headers["Content-Type"] = ctype or "application/octet-stream"
        headers["x-upsert"] = "true"
    request = urllib.request.Request(url + path, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT) as res:
            return res.status, res.read()
    except urllib.error.HTTPError as exc:
        return exc.code, exc.read()
    except Exception:
        return 0, b""


def _object_path(rel: str) -> str:
    clean = str(rel or "").replace("\\", "/").lstrip("/")
    while ".." in clean.split("/"):
        clean = clean.replace("../", "")
    return clean


def upload(rel: str, data: bytes, content_type: str = "") -> bool:
    """Cria/sobrescreve o objeto. Falha em silencio (o disco local ja tem)."""
    if not enabled() or not rel or data is None:
        return False
    _, _, bucket = _config()
    ctype = content_type or mimetypes.guess_type(rel)[0] or "application/octet-stream"
    status, _ = _request(
        "POST", f"/storage/v1/object/{bucket}/{_object_path(rel)}", bytes(data), ctype
    )
    return 200 <= status < 300


def download(rel: str) -> bytes | None:
    if not enabled() or not rel:
        return None
    _, _, bucket = _config()
    status, body = _request("GET", f"/storage/v1/object/{bucket}/{_object_path(rel)}")
    if status == 200:
        return body
    return None


def remove(rel: str) -> bool:
    if not enabled() or not rel:
        return False
    _, _, bucket = _config()
    payload = json.dumps({"prefixes": [_object_path(rel)]}).encode()
    status, _ = _request("DELETE", f"/storage/v1/object/{bucket}", payload, "application/json")
    return 200 <= status < 300


def info() -> dict:
    url, _, bucket = _config()
    return {"enabled": enabled(), "url": url, "bucket": bucket}
