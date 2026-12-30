"""Taiwan Mandarin (zh-TW) TTS service with fast streaming & in-memory caching.

IMPORTANT: Gemini TTS models vocalize the literal `contents` string and reject
`system_instruction` ("Developer instruction is not enabled for this model").
Therefore, we pass ONLY the sanitized target text in `contents` — zero English
prefixes, instructions, or commentary — so the model speaks strictly the exact
text requested.

Performance design:
1. SHA-256 keyed in-memory LRU cache (`MAX_CACHE_ENTRIES = 200`) returns repeated
   phrases instantly with zero temp files or network round-trips.
2. Fast streaming path (`stream_edge_tts`) streams MP3 bytes directly from a single
   `edge_tts.Communicate` stream so playback starts as soon as the first chunk arrives.
3. Gemini TTS (v1beta) runs off the event loop via `asyncio.to_thread` with a tight
   timeout and automatic cooldown/fallback to `edge-tts` so replies never stall.
"""

from __future__ import annotations

import asyncio
import hashlib
import io
import logging
import re
import time
import wave
from collections import OrderedDict
from typing import AsyncIterator, Tuple

import edge_tts
from google import genai
from google.genai import types

from .config import SPEECH_RATES, TAIWAN_VOICES, VOICE_IDS, VOICE_MAP

logger = logging.getLogger("taitalk.tts")

MAX_CACHE_ENTRIES = 200
_audio_cache: "OrderedDict[str, Tuple[bytes, str, str]]" = OrderedDict()

# Failover order verified for exact-text v1beta audio output.
GEMINI_TTS_MODELS = (
    "gemini-3.8-flash-tts",
    "gemini-3.1-flash-tts-preview",
    "gemini-2.5-flash-preview-tts",
    "gemini-3.8-flash-lite-tts",
)
_tts_cooldown_until: dict[str, float] = {}
_TTS_COOLDOWN_SECONDS = 120.0

# Strip common emoji ranges and markdown formatting while keeping Mandarin wording intact.
_EMOJI_RE = re.compile(
    "["
    "\U0001F600-\U0001F64F"
    "\U0001F300-\U0001F5FF"
    "\U0001F680-\U0001F6FF"
    "\U0001F1E0-\U0001F1FF"
    "\U00002600-\U000027BF"
    "\U0001F900-\U0001F9FF"
    "\U0001FA70-\U0001FAFF"
    "]+",
    flags=re.UNICODE,
)


def sanitize_spoken_text(text: str) -> str:
    """Remove markdown symbols, emojis, and hidden brackets while keeping exact wording."""
    cleaned = (text or "").strip()
    if not cleaned:
        return ""
    # Drop markdown code fences/backticks and emphasis markers.
    cleaned = re.sub(r"```[\s\S]*?```", " ", cleaned)
    cleaned = re.sub(r"[*_`~#>]+", "", cleaned)
    # Remove emojis and stray zero-width characters.
    cleaned = _EMOJI_RE.sub("", cleaned)
    cleaned = re.sub(r"[\u200b-\u200f\ufeff]", "", cleaned)
    # Normalize whitespace without altering words or Chinese punctuation.
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned[:1000]


def _normalize_voice(voice: str | None) -> str:
    if voice and voice in VOICE_IDS:
        return voice
    return TAIWAN_VOICES[0]["id"]


def _normalize_rate(speed: str | None) -> str:
    return SPEECH_RATES.get((speed or "normal").lower(), "+0%")


def _make_cache_key(voice: str, speed_key: str, text: str) -> str:
    digest = hashlib.sha256(f"{voice}|{speed_key}|{text}".encode("utf-8")).hexdigest()
    return digest


def _cache_get(key: str) -> Tuple[bytes, str, str] | None:
    cached = _audio_cache.get(key)
    if cached is not None:
        _audio_cache.move_to_end(key)
    return cached


def _cache_put(key: str, value: Tuple[bytes, str, str]) -> None:
    _audio_cache[key] = value
    _audio_cache.move_to_end(key)
    while len(_audio_cache) > MAX_CACHE_ENTRIES:
        _audio_cache.popitem(last=False)


def _pcm_to_wav(pcm_bytes: bytes, sample_rate: int = 24000, channels: int = 1, sampwidth: int = 2) -> bytes:
    """Wrap raw 16-bit PCM audio in a standard playable WAV header."""
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(channels)
        wf.setsampwidth(sampwidth)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm_bytes)
    return buf.getvalue()


def _fallback_edge_voice(selected_voice: str) -> str:
    meta = VOICE_MAP.get(selected_voice) or {}
    if meta.get("engine") == "edge-tts":
        return selected_voice
    return "zh-TW-YunJheNeural" if meta.get("gender") == "Male" else "zh-TW-HsiaoChenNeural"


def _synthesize_with_gemini(
    text: str,
    voice_name: str,
    api_key: str,
) -> Tuple[bytes, str]:
    """Generate exact-text Taiwanese Mandarin audio via Gemini v1beta TTS."""
    client = genai.Client(
        api_key=api_key,
        http_options=types.HttpOptions(
            api_version="v1beta",
            timeout=8_000,
            retry_options=types.HttpRetryOptions(attempts=1),
        ),
    )

    config = types.GenerateContentConfig(
        response_modalities=["AUDIO"],
        speech_config=types.SpeechConfig(
            voice_config=types.VoiceConfig(
                prebuilt_voice_config=types.PrebuiltVoiceConfig(voice_name=voice_name)
            )
        ),
    )

    now = time.monotonic()
    healthy = [m for m in GEMINI_TTS_MODELS if _tts_cooldown_until.get(m, 0.0) <= now]
    if not healthy:
        raise RuntimeError("All Gemini TTS models are temporarily in cooldown.")

    last_exc: Exception | None = None
    for model in healthy:
        try:
            # Pass ONLY the exact target text so zero intro or commentary is read aloud.
            response = client.models.generate_content(
                model=model,
                contents=text,
                config=config,
            )
            part = response.candidates[0].content.parts[0]
            inline = getattr(part, "inline_data", None)
            if not inline or not inline.data:
                raise RuntimeError(f"{model} returned empty audio payload.")
            _tts_cooldown_until.pop(model, None)
            mime = (getattr(inline, "mime_type", None) or "audio/wav").lower()
            raw_bytes = bytes(inline.data)
            if raw_bytes.startswith(b"RIFF") or "wav" in mime:
                return raw_bytes, "audio/wav"
            if "l16" in mime or "pcm" in mime:
                return _pcm_to_wav(raw_bytes, sample_rate=24000), "audio/wav"
            return raw_bytes, mime
        except Exception as exc:
            last_exc = exc
            low = str(exc).lower()
            if any(k in low for k in ("429", "503", "504", "timeout", "unavailable", "resource_exhausted", "not_found")):
                _tts_cooldown_until[model] = time.monotonic() + _TTS_COOLDOWN_SECONDS
            logger.warning("Gemini TTS model %s failed: %s", model, type(exc).__name__)
            continue

    if last_exc is not None:
        raise last_exc
    raise RuntimeError("No Gemini TTS model returned audio.")


def should_stream_edge_fast(
    voice: str | None,
    gemini_api_key: str | None,
    prefer_fast: bool = False,
) -> bool:
    """Return True when the fast single-stream edge-tts path should be used."""
    selected = _normalize_voice(voice)
    if prefer_fast or not selected.startswith("gemini:") or not gemini_api_key:
        return True
    now = time.monotonic()
    return not any(_tts_cooldown_until.get(m, 0.0) <= now for m in GEMINI_TTS_MODELS)


def get_cached_tts(
    text: str,
    voice: str | None = None,
    speed: str | None = "normal",
    prefer_fast: bool = False,
) -> Tuple[bytes, str, str] | None:
    """Check in-memory SHA-256 LRU cache for synthesized audio."""
    cleaned = sanitize_spoken_text(text)
    if not cleaned:
        return None
    selected_voice = _normalize_voice(voice)
    speed_key = (speed or "normal").lower()
    if prefer_fast:
        edge_voice = _fallback_edge_voice(selected_voice)
        return _cache_get(_make_cache_key(f"edge:{edge_voice}", speed_key, cleaned))
    exact = _cache_get(_make_cache_key(selected_voice, speed_key, cleaned))
    if exact is not None:
        return exact
    edge_voice = _fallback_edge_voice(selected_voice)
    return _cache_get(_make_cache_key(f"edge:{edge_voice}", speed_key, cleaned))


async def stream_edge_tts(
    text: str,
    voice: str | None = None,
    speed: str | None = "normal",
) -> AsyncIterator[bytes]:
    """Stream MP3 audio chunks directly from a single edge-tts stream and cache on completion."""
    cleaned = sanitize_spoken_text(text)
    if not cleaned:
        raise ValueError("Text to synthesize cannot be empty.")

    selected_voice = _normalize_voice(voice)
    speed_key = (speed or "normal").lower()
    edge_voice = _fallback_edge_voice(selected_voice)
    cache_key = _make_cache_key(f"edge:{edge_voice}", speed_key, cleaned)

    cached = _cache_get(cache_key)
    if cached is not None:
        yield cached[0]
        return

    communicate = edge_tts.Communicate(
        text=cleaned,
        voice=edge_voice,
        rate=_normalize_rate(speed_key),
    )
    chunks: list[bytes] = []
    async for chunk in communicate.stream():
        if chunk.get("type") == "audio" and chunk.get("data"):
            data = chunk["data"]
            chunks.append(data)
            yield data

    if chunks:
        _cache_put(cache_key, (b"".join(chunks), "audio/mpeg", "edge-tts"))


async def _synthesize_with_edge(text: str, voice_id: str, speed: str | None) -> Tuple[bytes, str]:
    """Generate authentic zh-TW neural MP3 speech via a single edge-tts stream."""
    communicate = edge_tts.Communicate(
        text=text,
        voice=voice_id,
        rate=_normalize_rate(speed),
    )
    chunks: list[bytes] = []
    async for chunk in communicate.stream():
        if chunk.get("type") == "audio" and chunk.get("data"):
            chunks.append(chunk["data"])
    audio_bytes = b"".join(chunks)
    if not audio_bytes:
        raise RuntimeError("Edge TTS returned empty audio.")
    return audio_bytes, "audio/mpeg"


async def synthesize_taiwan_mandarin(
    text: str,
    voice: str | None = None,
    speed: str | None = "normal",
    gemini_api_key: str | None = None,
    prefer_fast: bool = False,
) -> Tuple[bytes, str, str, bool]:
    """Synthesize ONLY the exact sanitized text.

    Returns (audio_bytes, media_type, engine_used, cache_hit).
    """
    cleaned = sanitize_spoken_text(text)
    if not cleaned:
        raise ValueError("Text to synthesize cannot be empty.")

    selected_voice = _normalize_voice(voice)
    speed_key = (speed or "normal").lower()
    edge_voice = _fallback_edge_voice(selected_voice)
    edge_cache_key = _make_cache_key(f"edge:{edge_voice}", speed_key, cleaned)
    gemini_cache_key = _make_cache_key(selected_voice, speed_key, cleaned)

    if prefer_fast:
        cached = _cache_get(edge_cache_key)
        if cached is not None:
            return cached[0], cached[1], cached[2], True
        audio_bytes, media_type = await _synthesize_with_edge(cleaned, edge_voice, speed_key)
        result = (audio_bytes, media_type, "edge-tts")
        _cache_put(edge_cache_key, result)
        return audio_bytes, media_type, "edge-tts", False

    cached = _cache_get(gemini_cache_key)
    if cached is not None:
        return cached[0], cached[1], cached[2], True

    if selected_voice.startswith("gemini:") and gemini_api_key:
        gemini_voice_name = selected_voice.split(":", 1)[1]
        try:
            # Offload blocking HTTP call so the FastAPI event loop stays responsive.
            audio_bytes, media_type = await asyncio.to_thread(
                _synthesize_with_gemini,
                cleaned,
                gemini_voice_name,
                gemini_api_key,
            )
            result = (audio_bytes, media_type, "gemini-tts")
            _cache_put(gemini_cache_key, result)
            return audio_bytes, media_type, "gemini-tts", False
        except Exception:
            cached_edge = _cache_get(edge_cache_key)
            if cached_edge is not None:
                return cached_edge[0], cached_edge[1], "edge-tts-fallback", True
            audio_bytes, media_type = await _synthesize_with_edge(cleaned, edge_voice, speed_key)
            result = (audio_bytes, media_type, "edge-tts-fallback")
            _cache_put(edge_cache_key, result)
            return audio_bytes, media_type, "edge-tts-fallback", False

    cached_edge = _cache_get(edge_cache_key)
    if cached_edge is not None:
        return cached_edge[0], cached_edge[1], cached_edge[2], True
    audio_bytes, media_type = await _synthesize_with_edge(cleaned, edge_voice, speed_key)
    result = (audio_bytes, media_type, "edge-tts")
    _cache_put(edge_cache_key, result)
    return audio_bytes, media_type, "edge-tts", False
