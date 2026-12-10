"""Gravacao das ligacoes: PCM int16-base64 -> WAV e mistura das duas pontas.

A extensao devolve a captura no formato do contrato:

    {
      "rate": 16000,
      "capture": "wajs",
      "remote": {"pcm": "<int16 base64>", "offsetMs": 0},
      "local":  {"pcm": "<int16 base64>", "offsetMs": 0}
    }

`remote` e o audio que o contato ouviu/falou; `local` e o que saiu do
microfone daqui (voz do operador ou o audio da campanha, no modo gravado).
Cada ponta vira um WAV proprio e as duas sao misturadas num terceiro arquivo,
que e o que o painel toca. Guardar separado deixa a transcricao identificar
quem falou, sem precisar de diarizacao.
"""
from __future__ import annotations

import base64
import os
import secrets
import struct
import sys
from array import array

from . import core

RATE_DEFAULT = 16000
MAX_SECONDS = 60 * 30  # teto de seguranca: 30 min por ligacao
SUB_DIR = "recordings"


# ---------------------------------------------------------------------------
# decodificacao
# ---------------------------------------------------------------------------
def decode_track(node) -> tuple[bytes, int]:
    """Aceita {"pcm": b64, "offsetMs": n}, data URL ou base64 cru."""
    offset = 0
    raw = ""
    if isinstance(node, dict):
        raw = str(node.get("pcm") or node.get("data") or "")
        try:
            offset = int(node.get("offsetMs") or node.get("offset_ms") or 0)
        except (TypeError, ValueError):
            offset = 0
    elif isinstance(node, str):
        raw = node
    raw = raw.strip()
    if not raw:
        return b"", max(0, offset)
    if raw.startswith("data:"):
        raw = raw.split(",", 1)[-1]
    try:
        data = base64.b64decode(raw, validate=False)
    except Exception:
        return b"", max(0, offset)
    return data, max(0, offset)


def _to_samples(data: bytes) -> array:
    if len(data) % 2:
        data = data[:-1]
    samples = array("h")
    samples.frombytes(data)
    if sys.byteorder != "little":
        samples.byteswap()
    return samples


def _limit(row: array, rate: int) -> array:
    cap = rate * MAX_SECONDS
    return row[:cap] if len(row) > cap else row


def _mix(tracks: list[tuple[array, int]], rate: int) -> tuple[bytes, int]:
    """Soma as pontas respeitando o offset de cada uma (ms)."""
    if not tracks:
        return b"", 0
    length = 0
    for samples, offset_ms in tracks:
        start = int(offset_ms * rate / 1000)
        length = max(length, start + len(samples))
    acc = array("i", bytes(4 * length)) if length else array("i")
    for samples, offset_ms in tracks:
        at = int(offset_ms * rate / 1000)
        for i, value in enumerate(samples):
            acc[at + i] += value
    out = array("h", bytes(2 * length))
    for i, value in enumerate(acc):
        if value > 32767:
            value = 32767
        elif value < -32768:
            value = -32768
        out[i] = value
    if sys.byteorder != "little":
        out.byteswap()
    duration_ms = int(length / rate * 1000) if rate else 0
    return out.tobytes(), duration_ms


def wav_bytes(pcm: bytes, rate: int) -> bytes:
    rate = max(8000, min(48000, int(rate or RATE_DEFAULT)))
    header = b"RIFF" + struct.pack("<I", 36 + len(pcm)) + b"WAVE"
    header += b"fmt " + struct.pack("<IHHIIHH", 16, 1, 1, rate, rate * 2, 2, 16)
    header += b"data" + struct.pack("<I", len(pcm))
    return header + pcm


# ---------------------------------------------------------------------------
# armazenamento
# ---------------------------------------------------------------------------
def _folder() -> str:
    full = os.path.join(core.UPLOAD_DIR, SUB_DIR)
    os.makedirs(full, exist_ok=True)
    return full


def _write(pcm: bytes, rate: int) -> str:
    name = secrets.token_hex(10) + ".wav"
    with open(os.path.join(_folder(), name), "wb") as fh:
        fh.write(wav_bytes(pcm, rate))
    return SUB_DIR + "/" + name


def store(job_id: int, payload: dict) -> dict | None:
    """Grava as pontas e a mistura. Devolve o descritor guardado em calls.recording."""
    if not isinstance(payload, dict):
        return None
    try:
        rate = int(payload.get("rate") or RATE_DEFAULT)
    except (TypeError, ValueError):
        rate = RATE_DEFAULT
    rate = max(8000, min(48000, rate))

    remote_raw, remote_off = decode_track(payload.get("remote"))
    local_raw, local_off = decode_track(payload.get("local"))
    remote = _limit(_to_samples(remote_raw), rate) if remote_raw else array("h")
    local = _limit(_to_samples(local_raw), rate) if local_raw else array("h")

    if not len(remote) and not len(local):
        return None

    tracks = []
    if len(remote):
        tracks.append((remote, remote_off))
    if len(local):
        tracks.append((local, local_off))
    mixed, duration_ms = _mix(tracks, rate)

    out = {
        "mixed": _write(mixed, rate),
        "remote": _write(remote.tobytes(), rate) if len(remote) else None,
        "local": _write(local.tobytes(), rate) if len(local) else None,
        "rate": rate,
        "duration_ms": duration_ms,
        "capture": str(payload.get("capture") or "")[:20] or None,
    }
    return out


def describe(recording: dict | None) -> dict:
    """Versao publica (sem caminhos internos) para o painel."""
    if not isinstance(recording, dict):
        return {"available": False, "duration_ms": 0, "rate": RATE_DEFAULT, "has_remote": False, "has_local": False}
    mixed = recording.get("mixed") or recording.get("local") or recording.get("remote")
    return {
        "available": bool(mixed),
        "duration_ms": int(recording.get("duration_ms") or 0),
        "rate": int(recording.get("rate") or RATE_DEFAULT),
        "has_remote": bool(recording.get("remote")),
        "has_local": bool(recording.get("local")),
        "capture": recording.get("capture"),
    }


def absolute(kind: str, recording: dict | None) -> str | None:
    """Caminho absoluto de uma faixa (mixed|remote|local) dentro do UPLOAD_DIR."""
    if not isinstance(recording, dict):
        return None
    rel = recording.get(kind)
    if not rel:
        return None
    full = os.path.normpath(os.path.join(core.UPLOAD_DIR, rel))
    root = os.path.normpath(core.UPLOAD_DIR)
    if not full.startswith(root + os.sep) or not os.path.isfile(full):
        return None
    return full
