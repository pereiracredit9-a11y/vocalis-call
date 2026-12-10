"""API de audios: upload de arquivo, TTS e entrega do binario (agent C).

Rotas:
    GET    /api/app/audios
    POST   /api/app/audios/upload   (multipart: file, name)
    POST   /api/app/audios/tts      {name,text,provider,voice}
    DELETE /api/app/audios/<id>
    GET    /api/app/audios/<id>/file  (publica, aceita ?token=)

Sem provedor configurado o TTS cai no modo demonstracao: gera um WAV sintetico
com core.generate_tone_wav e devolve preview_wav=true com o aviso.
"""
from __future__ import annotations

import json
import mimetypes
import os
import re
import secrets
import urllib.parse
import urllib.request

from app import core

MAX_BYTES = 20 * 1024 * 1024
MAX_TEXT = 1500
TTS_TIMEOUT = 20

ALLOWED_EXT = {".ogg", ".mp3", ".wav", ".m4a", ".opus", ".mp4", ".webm"}
CTYPE_BY_EXT = {
    ".ogg": "audio/ogg",
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".m4a": "audio/mp4",
    ".opus": "audio/ogg",
    ".mp4": "video/mp4",
    ".webm": "audio/webm",
}
EXT_BY_CTYPE = {
    "audio/ogg": ".ogg",
    "audio/opus": ".opus",
    "audio/mpeg": ".mp3",
    "audio/mp3": ".mp3",
    "audio/wav": ".wav",
    "audio/x-wav": ".wav",
    "audio/wave": ".wav",
    "audio/mp4": ".m4a",
    "audio/x-m4a": ".m4a",
    "audio/m4a": ".m4a",
    "video/mp4": ".mp4",
    "application/ogg": ".ogg",
    "audio/webm": ".webm",
    "video/webm": ".webm",
}

OPENAI_VOICES = {"alloy", "echo", "fable", "onyx", "nova", "shimmer"}
ELEVEN_DEFAULT_VOICE = "21m00Tcm4TlvDq8ikWAM"
PROVIDER_LABEL = {"openai": "OpenAI", "elevenlabs": "ElevenLabs"}


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
def _audio_dto(row: dict) -> dict:
    return {
        "id": row["id"],
        "name": row.get("name") or "Audio",
        "kind": row.get("kind") or "upload",
        "duration_ms": int(row.get("duration_ms") or 0),
        "voice": row.get("voice") or "",
        "text": row.get("text") or "",
        "size_bytes": int(row.get("size_bytes") or 0),
        "created_at": row.get("created_at"),
        "url": f"/api/app/audios/{row['id']}/file",
    }


def _get_audio(user_id: int, audio_id: int) -> dict:
    row = core.q1("SELECT * FROM audios WHERE id=? AND user_id=?", (audio_id, user_id))
    if not row:
        raise core.HttpError(404, "Audio nao encontrado.", "not_found")
    return row


def _settings(user_id: int) -> dict:
    row = core.q1("SELECT * FROM settings WHERE user_id=?", (user_id,))
    if row:
        return row
    return {"tts_provider": "offline", "tts_key": "", "tts_voice": "", "webhook": "", "caller_id": ""}


def _short(exc: Exception, limit: int = 140) -> str:
    text = str(exc or "").strip().replace("\n", " ")
    return text[:limit] or type(exc).__name__


def _audio_folder() -> str:
    folder = os.path.join(core.UPLOAD_DIR, "audios")
    os.makedirs(folder, exist_ok=True)
    return folder


def _safe_name(name: str, ext: str) -> str:
    clean = re.sub(r"[^A-Za-z0-9._ -]", "_", name or "").strip(" ._")
    base = clean.rsplit(".", 1)[0][:70] if "." in clean else clean[:70]
    return (base or "audio") + ext


# ---------------------------------------------------------------------------
# Provedores de TTS
# ---------------------------------------------------------------------------
def _http_post(url: str, payload: bytes, headers: dict) -> bytes:
    req = urllib.request.Request(url, data=payload, headers=headers, method="POST")
    with urllib.request.urlopen(req, timeout=TTS_TIMEOUT) as resp:
        body = resp.read()
    if not body:
        raise RuntimeError("resposta vazia")
    return body


def _tts_openai(key: str, text: str, voice: str) -> tuple[bytes, str]:
    picked = voice.lower() if voice and voice.lower() in OPENAI_VOICES else "nova"
    payload = json.dumps({
        "model": "tts-1",
        "voice": picked,
        "input": text,
        "response_format": "wav",
    }).encode("utf-8")
    data = _http_post(
        "https://api.openai.com/v1/audio/speech",
        payload,
        {
            "Authorization": f"Bearer {key}",
            "Content-Type": "application/json",
            "Accept": "audio/wav",
        },
    )
    if len(data) < 512:
        raise RuntimeError("audio muito curto na resposta")
    return data, ".wav"


def _tts_elevenlabs(key: str, text: str, voice: str) -> tuple[bytes, str]:
    voice_id = voice.strip() or ELEVEN_DEFAULT_VOICE
    payload = json.dumps({
        "text": text,
        "model_id": "eleven_multilingual_v2",
        "voice_settings": {"stability": 0.4, "similarity_boost": 0.7},
    }).encode("utf-8")
    url = f"https://api.elevenlabs.io/v1/text-to-speech/{urllib.parse.quote(voice_id)}?output_format=mp3_44100_128"
    data = _http_post(
        url,
        payload,
        {
            "xi-api-key": key,
            "Content-Type": "application/json",
            "Accept": "audio/mpeg",
        },
    )
    if len(data) < 512:
        raise RuntimeError("audio muito curto na resposta")
    return data, ".mp3"


# ---------------------------------------------------------------------------
# Rotas
# ---------------------------------------------------------------------------
@core.get(r"/api/app/audios")
def list_audios(ctx):
    rows = core.q(
        "SELECT * FROM audios WHERE user_id=? ORDER BY id DESC", (ctx.user_id,)
    )
    audios = [_audio_dto(r) for r in rows]
    total_ms = sum(a["duration_ms"] for a in audios)
    total_bytes = sum(a["size_bytes"] for a in audios)
    return 200, {
        "audios": audios,
        "total": len(audios),
        "total_duration_ms": total_ms,
        "total_size_bytes": total_bytes,
    }


@core.post(r"/api/app/audios/upload")
def upload_audio(ctx):
    uid = ctx.user_id
    file = ctx.files.get("file")
    if not file or not file.data:
        raise core.HttpError(400, "Selecione um arquivo de audio.", "missing_file")
    if len(file.data) > MAX_BYTES:
        raise core.HttpError(
            413,
            f"Arquivo com {len(file.data) / (1024 * 1024):.1f} MB. O limite e 20 MB.",
            "too_large",
        )

    original = os.path.basename(file.filename or "")
    base_name = os.path.splitext(original)[0].strip()
    ext = os.path.splitext(original)[1].lower()
    ctype = (file.content_type or "").split(";")[0].strip().lower()

    generic = ctype in ("", "application/octet-stream", "binary/octet-stream")
    type_ok = ctype.startswith("audio/") or ctype.startswith("video/mp4") or generic
    if not type_ok:
        raise core.HttpError(
            400, "Envie um arquivo de audio (mp3, ogg, wav, m4a, opus, webm) ou mp4.", "unsupported_type"
        )

    if ext not in ALLOWED_EXT:
        ext = EXT_BY_CTYPE.get(ctype, "")
        if not ext:
            raise core.HttpError(
                400,
                "Formato nao suportado. Use mp3, ogg, wav, m4a, opus, webm ou mp4.",
                "unsupported_type",
            )
        file = core.UploadedFile("audio" + ext, ctype or "audio/mpeg", file.data)

    rel_path = file.save("audios")
    duration = core.audio_duration_ms(rel_path)
    name = core.form_value(ctx.files, "name", "").strip()[:90] or base_name[:90] or "Audio"

    audio_id = core.ex(
        "INSERT INTO audios(user_id,name,kind,path,duration_ms,voice,text,size_bytes,created_at) "
        "VALUES(?,?,?,?,?,?,?,?,?)",
        (uid, name, "upload", rel_path, duration, "", "", len(file.data), core.now_iso()),
    )
    core.log_event(uid, "audio", f"Audio enviado: {name}", audio_id=audio_id, size=len(file.data))

    row = core.q1("SELECT * FROM audios WHERE id=?", (audio_id,))
    return 200, {"audio": _audio_dto(row)}


@core.post(r"/api/app/audios/tts")
def tts_audio(ctx):
    uid = ctx.user_id
    body = ctx.body
    text = str(body.get("text") or "").strip()
    if not text:
        raise core.HttpError(400, "Escreva o texto que a voz vai falar.", "missing_text")
    if len(text) > MAX_TEXT:
        raise core.HttpError(
            400, f"Texto com {len(text)} caracteres. O limite e {MAX_TEXT}.", "text_too_long"
        )

    settings = _settings(uid)
    provider = str(body.get("provider") or settings.get("tts_provider") or "offline").strip().lower()
    if provider not in ("offline", "openai", "elevenlabs", "fish"):
        provider = "offline"
    voice = str(body.get("voice") or settings.get("tts_voice") or "").strip()[:60]
    name = str(body.get("name") or "").strip()[:90] or text[:60]

    key = str(settings.get("tts_key") or "").strip()
    data: bytes | None = None
    ext = ""
    used = "offline"
    notice = ""

    if key and provider in ("openai", "elevenlabs"):
        try:
            if provider == "openai":
                data, ext = _tts_openai(key, text, voice)
            else:
                data, ext = _tts_elevenlabs(key, text, voice)
            used = provider
        except Exception as exc:
            data = None
            ext = ""
            used = "offline"
            notice = (
                f"O provedor {PROVIDER_LABEL.get(provider, provider)} nao respondeu "
                f"({_short(exc)}). Geramos um tom de demonstracao."
            )

    preview = data is None
    if preview:
        # ~14 caracteres por segundo, com piso e teto para nao travar a demo
        seconds = min(30.0, max(1.5, len(text) / 14.0))
        data = core.generate_tone_wav(text, seconds)
        ext = ".wav"
        used = "offline"
        if not notice:
            if provider == "fish":
                notice = (
                    "O provedor Fish Audio nao esta integrado neste ambiente. "
                    "Geramos um tom de demonstracao com a duracao estimada do texto."
                )
            elif key:
                notice = (
                    "Nenhum provedor de voz respondeu. "
                    "Geramos um tom de demonstracao com a duracao estimada do texto."
                )
            else:
                notice = (
                    "Nenhuma chave de voz configurada em Conta. "
                    "Geramos um tom de demonstracao com a duracao estimada do texto."
                )

    folder = _audio_folder()
    filename = "tts_" + secrets.token_hex(8) + ext
    with open(os.path.join(folder, filename), "wb") as fh:
        fh.write(data)
    rel_path = "audios/" + filename
    duration = core.audio_duration_ms(rel_path)

    audio_id = core.ex(
        "INSERT INTO audios(user_id,name,kind,path,duration_ms,voice,text,size_bytes,created_at) "
        "VALUES(?,?,?,?,?,?,?,?,?)",
        (uid, name or "Voz gerada", "tts", rel_path, duration, voice, text, len(data), core.now_iso()),
    )
    core.log_event(
        uid, "audio", f"TTS gerado: {name}", audio_id=audio_id, provider=used, preview=preview
    )

    row = core.q1("SELECT * FROM audios WHERE id=?", (audio_id,))
    return 200, {
        "audio": _audio_dto(row),
        "preview_wav": preview,
        "provider": used,
        "notice": notice,
    }


@core.get(r"/api/app/audios/(?P<id>\d+)/file", login=False)
def serve_audio(ctx):
    token = (ctx.query.get("token") or ctx.token or "").strip()
    user = core.user_from_token(token)
    if not user:
        raise core.HttpError(401, "Sessao expirada. Entre de novo.", "unauthenticated")

    audio_id = int(ctx.path_params["id"])
    row = _get_audio(int(user["id"]), audio_id)

    rel = row.get("path") or ""
    full = os.path.normpath(os.path.join(core.UPLOAD_DIR, rel))
    root = os.path.normpath(core.UPLOAD_DIR)
    if not full.startswith(root + os.sep) or not os.path.isfile(full):
        raise core.HttpError(404, "Arquivo do audio nao esta mais no disco.", "not_found")

    with open(full, "rb") as fh:
        data = fh.read()

    ext = os.path.splitext(full)[1].lower()
    ctype = CTYPE_BY_EXT.get(ext) or mimetypes.guess_type(full)[0] or "application/octet-stream"
    download_name = _safe_name(row.get("name") or "audio", ext)
    return 200, core.Raw(data, ctype, {
        "Content-Disposition": f'inline; filename="{download_name}"',
        "Accept-Ranges": "none",
    })


@core.delete(r"/api/app/audios/(?P<id>\d+)")
def delete_audio(ctx):
    uid = ctx.user_id
    audio_id = int(ctx.path_params["id"])
    row = _get_audio(uid, audio_id)

    rel = row.get("path") or ""
    if rel:
        full = os.path.normpath(os.path.join(core.UPLOAD_DIR, rel))
        root = os.path.normpath(core.UPLOAD_DIR)
        if full.startswith(root + os.sep) and os.path.isfile(full):
            try:
                os.remove(full)
            except OSError:
                pass

    core.ex("DELETE FROM audios WHERE id=? AND user_id=?", (audio_id, uid))
    core.log_event(uid, "audio", f"Audio removido: {row.get('name')}", audio_id=audio_id)
    return 200, {"ok": True, "id": audio_id}
