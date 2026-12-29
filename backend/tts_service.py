"""Taiwan Mandarin (zh-TW) TTS service.

IMPORTANT: Gemini TTS models vocalize the literal `contents` string and reject
`system_instruction` ("Developer instruction is not enabled for this model").
Therefore, we pass ONLY the sanitized target text in `contents` — zero English
prefixes, instructions, or commentary — so the model speaks strictly the exact
text requested.

Supports:
1. Gemini TTS (v1beta) with automatic failover & cooldown across healthy models.
2. Microsoft Edge Neural `zh-TW` voices (`edge-tts`) as automatic fallback.
"""

from __future__ import annotations

import io
import re
import time
import wave
from collections import OrderedDict
from typing import Tuple

import edge_tts
from google import genai
from google.genai import types

from .config import SPEECH_RATES, TAIWAN_VOICES, VOICE_IDS, VOICE_MAP

MAX_CACHE_ENTRIES = 100
_audio_cache: "OrderedDict[Tuple[str, str, str], Tuple[bytes, str, str]]" = OrderedDict()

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
            timeout=20_000,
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
    cooled = [m for m in GEMINI_TTS_MODELS if _tts_cooldown_until.get(m, 0.0) > now]
    chain = healthy + cooled

    last_exc: Exception | None = None
    for model in chain:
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
            if any(k in low for k in ("429", "503", "504", "unavailable", "resource_exhausted", "not_found")):
                _tts_cooldown_until[model] = time.monotonic() + _TTS_COOLDOWN_SECONDS
            continue

    if last_exc is not None:
        raise last_exc
    raise RuntimeError("No Gemini TTS model returned audio.")


async def _synthesize_with_edge(text: str, voice_id: str, speed: str | None) -> Tuple[bytes, str]:
    """Generate authentic zh-TW neural MP3 speech via edge-tts."""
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
) -> Tuple[bytes, str, str]:
    """Synthesize ONLY the exact sanitized text and return (audio_bytes, media_type, engine_used)."""
    cleaned = sanitize_spoken_text(text)
    if not cleaned:
        raise ValueError("Text to synthesize cannot be empty.")

    selected_voice = _normalize_voice(voice)
    speed_key = (speed or "normal").lower()
    cache_key = (selected_voice, speed_key, cleaned)

    cached = _audio_cache.get(cache_key)
    if cached is not None:
        _audio_cache.move_to_end(cache_key)
        return cached

    engine_used = "edge-tts"
    media_type = "audio/mpeg"
    audio_bytes: bytes

    if selected_voice.startswith("gemini:") and gemini_api_key:
        gemini_voice_name = selected_voice.split(":", 1)[1]
        try:
            audio_bytes, media_type = _synthesize_with_gemini(
                text=cleaned,
                voice_name=gemini_voice_name,
                api_key=gemini_api_key,
            )
            engine_used = "gemini-tts"
        except Exception:
            edge_voice = _fallback_edge_voice(selected_voice)
            audio_bytes, media_type = await _synthesize_with_edge(cleaned, edge_voice, speed_key)
            engine_used = "edge-tts-fallback"
    else:
        edge_voice = _fallback_edge_voice(selected_voice)
        audio_bytes, media_type = await _synthesize_with_edge(cleaned, edge_voice, speed_key)
        engine_used = "edge-tts"

    result = (audio_bytes, media_type, engine_used)
    _audio_cache[cache_key] = result
    _audio_cache.move_to_end(cache_key)
    while len(_audio_cache) > MAX_CACHE_ENTRIES:
        _audio_cache.popitem(last=False)

    return result
