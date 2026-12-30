"""FastAPI server for TaiTalk — Taiwan Mandarin Speaking Practice Studio."""

from __future__ import annotations

from typing import Any, Dict, List

from fastapi import FastAPI, File, Header, HTTPException, Query, Response, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .auth_utils import check_is_owner, require_authenticated_user, require_owner
from .config import (
    AVAILABLE_GEMINI_MODELS,
    MAX_UPLOAD_MB,
    STATIC_DIR,
    TAIWAN_VOICES,
    get_email_config,
    get_firebase_public_config,
    get_support_email,
    mask_key,
    resolve_gemini_key,
    resolve_gemini_model,
    runtime_config,
    update_settings,
)
from .document_utils import prepare_document
from .email_service import send_contact_email
from .fallback_service import (
    analyze_document_offline,
    generate_more_sentences_offline,
    get_sample,
    list_samples,
    offline_chat_reply,
)
from .gemini_service import (
    analyze_document_with_gemini,
    chat_with_gemini,
    generate_more_sentences_with_gemini,
    normalize_difficulty,
)
from .tts_service import (
    get_cached_tts,
    sanitize_spoken_text,
    should_stream_edge_fast,
    stream_edge_tts,
    synthesize_taiwan_mandarin,
)
from .usage_tracker import get_usage, record_rate_limit, record_upload, reset_usage

app = FastAPI(
    title="TaiTalk API",
    description="Taiwan Mandarin Speaking Practice Studio powered by Gemini & Neural zh-TW TTS",
    version="1.0.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def disable_frontend_cache(request, call_next):
    """Prevent stale ES module/CSS caching in browsers so code updates take effect immediately."""
    response = await call_next(request)
    path = request.url.path
    if path in {"/", "/login", "/signup"} or path.startswith("/js/") or path.startswith("/css/"):
        response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
        response.headers["Pragma"] = "no-cache"
    return response


class SettingsPayload(BaseModel):
    gemini_api_key: str | None = None
    gemini_model: str | None = None
    max_daily_pdf_uploads: int | None = Field(default=None, ge=1, le=1000)
    persist_to_env: bool = False


class ChatPayload(BaseModel):
    message: str = Field(..., min_length=1, max_length=1000)
    history: List[Dict[str, str]] = Field(default_factory=list)
    context: Dict[str, Any] | None = None
    difficulty: str = "Everyday"
    focus_mode: bool = True


class GenerateMorePayload(BaseModel):
    context: Dict[str, Any]
    existing_sentences: List[str] = Field(default_factory=list)
    difficulty: str = "Medium"


class TTSPayload(BaseModel):
    text: str = Field(..., min_length=1, max_length=1000)
    voice: str = "gemini:Kore"
    speed: str = "normal"
    prefer_fast: bool = False


class ContactPayload(BaseModel):
    message: str = Field(..., min_length=5, max_length=4000)
    subject: str = Field(default="Issue Report", max_length=120)
    sender_email: str | None = Field(default=None, max_length=200)
    sender_name: str | None = Field(default=None, max_length=120)


@app.get("/api/health")
def health_check() -> Dict[str, str]:
    """Simple liveness endpoint."""
    return {"status": "ok", "app": "TaiTalk"}


@app.get("/api/config")
def get_config(
    authorization: str | None = Header(default=None),
) -> Dict[str, Any]:
    """Return safe public config. Gemini key/model details are strictly owner-only."""
    is_owner = check_is_owner(authorization)
    effective_key = resolve_gemini_key()
    payload: Dict[str, Any] = {
        "has_gemini_key": bool(effective_key),
        "is_owner": is_owner,
        "support_email": get_support_email(),
        "contact_email_enabled": get_email_config()["enabled"],
        "contact_email_provider": get_email_config()["provider"],
        "voices": TAIWAN_VOICES,
        "samples": list_samples(),
        "max_upload_mb": MAX_UPLOAD_MB,
        "max_daily_pdf_uploads": runtime_config.max_daily_pdf_uploads,
        "usage": get_usage(),
        "firebase": get_firebase_public_config(),
    }
    if is_owner:
        payload["server_has_key"] = bool(runtime_config.gemini_api_key)
        payload["masked_server_key"] = mask_key(runtime_config.gemini_api_key)
        payload["active_model"] = resolve_gemini_model()
        payload["models"] = AVAILABLE_GEMINI_MODELS
    return payload


@app.get("/api/admin/settings")
def get_admin_settings(
    authorization: str | None = Header(default=None),
) -> Dict[str, Any]:
    """Owner-only endpoint returning masked Gemini API key and active model."""
    require_owner(authorization)
    return {
        "is_owner": True,
        "server_has_key": bool(runtime_config.gemini_api_key),
        "masked_server_key": mask_key(runtime_config.gemini_api_key),
        "active_model": resolve_gemini_model(),
        "models": AVAILABLE_GEMINI_MODELS,
    }


@app.get("/api/usage")
def usage_status() -> Dict[str, Any]:
    """Return the persistent daily file/PDF upload usage snapshot."""
    return get_usage()


@app.post("/api/usage/reset")
def usage_reset() -> Dict[str, Any]:
    """Manually reset the daily upload counter."""
    return reset_usage()


@app.post("/api/settings")
def save_settings(
    payload: SettingsPayload,
    authorization: str | None = Header(default=None),
) -> Dict[str, Any]:
    """Update app settings. Gemini API key & model changes strictly require the owner."""
    wants_gemini_update = payload.gemini_api_key is not None or payload.gemini_model is not None
    is_owner = check_is_owner(authorization)

    if wants_gemini_update:
        require_owner(authorization)
        is_owner = True

    update_settings(
        api_key=payload.gemini_api_key if is_owner else None,
        model=payload.gemini_model if is_owner else None,
        max_daily_pdf_uploads=payload.max_daily_pdf_uploads,
        persist_to_env=payload.persist_to_env if is_owner else bool(payload.persist_to_env and payload.max_daily_pdf_uploads is not None),
    )

    resp: Dict[str, Any] = {
        "saved": True,
        "is_owner": is_owner,
        "max_daily_pdf_uploads": runtime_config.max_daily_pdf_uploads,
        "usage": get_usage(),
        "persisted": payload.persist_to_env,
    }
    if is_owner:
        resp["has_gemini_key"] = bool(runtime_config.gemini_api_key)
        resp["masked_server_key"] = mask_key(runtime_config.gemini_api_key)
        resp["active_model"] = runtime_config.gemini_model
    return resp


@app.get("/api/samples")
def samples_list() -> Dict[str, Any]:
    """List built-in Taiwan practice scenarios."""
    return {"samples": list_samples()}


@app.get("/api/samples/{sample_id}")
def sample_detail(sample_id: str) -> Dict[str, Any]:
    """Load a full built-in Taiwan practice scenario."""
    data = get_sample(sample_id)
    if not data:
        raise HTTPException(status_code=404, detail="Sample scenario not found.")
    return data


def _is_rate_limit_error(exc: Exception) -> bool:
    """Detect HTTP 429 / quota / rate-limit errors from Gemini API."""
    msg = str(exc).lower()
    return any(m in msg for m in ("429", "resource_exhausted", "rate limit", "too many requests"))


def _friendly_gemini_error(exc: Exception) -> str:
    """Turn verbose Gemini SDK exceptions into clear, user-friendly messages."""
    msg = str(exc)
    low = msg.lower()
    if "429" in low or "resource_exhausted" in low or "rate limit" in low:
        return "Gemini API rate limit reached (HTTP 429). Please wait a moment and try again, or check your daily quota (resets 00:00 PT)."
    if "503" in low or "unavailable" in low or "high demand" in low or "overloaded" in low:
        return "All Gemini Flash models are temporarily experiencing high demand (503). Please try again in a minute."
    if "504" in low or "deadline" in low or "timed out" in low or "timeout" in low:
        return "The AI request timed out. Please try again with a smaller file or wait a moment."
    if "api key not valid" in low or "api_key_invalid" in low or "401" in low or "403" in low:
        return "Your Gemini API key appears invalid or lacks permission. Please double-check it in Settings."
    return f"Gemini request could not be completed right now. Please try again. ({msg[:140]})"


@app.post("/api/analyze")
async def analyze_file(
    file: UploadFile = File(...),
    x_gemini_key: str | None = Header(default=None),
    x_gemini_model: str | None = Header(default=None),
) -> Dict[str, Any]:
    """Accept a PDF, JPG, or PNG file (or webcam capture) and generate speaking practice."""
    raw_bytes = await file.read()
    try:
        doc = prepare_document(
            filename=file.filename or "capture.jpg",
            content_type=file.content_type or "",
            raw_bytes=raw_bytes,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Could not read file: {exc}") from exc

    api_key = resolve_gemini_key(x_gemini_key)
    model_name = resolve_gemini_model(x_gemini_model)

    if api_key:
        try:
            result = analyze_document_with_gemini(doc, api_key=api_key, model_name=model_name)
            result["usage"] = record_upload(doc.kind, doc.filename)
            return result
        except Exception as exc:
            is_429 = _is_rate_limit_error(exc)
            usage = record_rate_limit() if is_429 else record_upload(doc.kind, doc.filename)
            fallback = analyze_document_offline(doc)
            fallback["usage"] = usage
            if is_429:
                fallback["rate_limited"] = True
            fallback["warning"] = f"{_friendly_gemini_error(exc)} Switched to offline fallback mode for now."
            return fallback

    result = analyze_document_offline(doc)
    result["usage"] = record_upload(doc.kind, doc.filename)
    return result


def _is_transient_ai_error(exc: Exception) -> bool:
    """Detect temporary upstream API outages such as 503 high demand or 429 rate limits."""
    msg = str(exc).lower()
    markers = (
        "503",
        "429",
        "504",
        "unavailable",
        "high demand",
        "overloaded",
        "resource_exhausted",
        "rate limit",
        "quota",
        "deadline",
        "timed out",
        "timeout",
        "temporarily",
    )
    return any(m in msg for m in markers)


@app.post("/api/generate-sentences")
def generate_sentences(
    payload: GenerateMorePayload,
    x_gemini_key: str | None = Header(default=None),
    x_gemini_model: str | None = Header(default=None),
) -> Dict[str, Any]:
    """Generate additional non-duplicate Taiwan Mandarin sentences at the requested difficulty."""
    api_key = resolve_gemini_key(x_gemini_key)
    model_name = resolve_gemini_model(x_gemini_model)
    difficulty = normalize_difficulty(payload.difficulty, fallback="Medium")

    if api_key:
        try:
            sentences = generate_more_sentences_with_gemini(
                context=payload.context,
                existing_sentences=payload.existing_sentences,
                difficulty=difficulty,
                api_key=api_key,
                model_name=model_name,
            )
            return {
                "mode": "gemini",
                "difficulty": difficulty,
                "sentences": sentences,
            }
        except Exception as exc:
            if _is_rate_limit_error(exc):
                record_rate_limit()
                raise HTTPException(status_code=429, detail=_friendly_gemini_error(exc)) from exc
            if _is_transient_ai_error(exc):
                raise HTTPException(status_code=503, detail=_friendly_gemini_error(exc)) from exc
            raise HTTPException(status_code=502, detail=_friendly_gemini_error(exc)) from exc

    fresh = generate_more_sentences_offline(
        context=payload.context,
        existing_sentences=payload.existing_sentences,
        difficulty=difficulty,
    )
    return {
        "mode": "offline",
        "difficulty": difficulty,
        "sentences": fresh,
        "notice": (
            f"All offline {difficulty} phrases for this file have been added. "
            "Add a Gemini API key in Settings to generate unlimited custom sentences."
        ),
    }


@app.post("/api/chat")
def chat_turn(
    payload: ChatPayload,
    x_gemini_key: str | None = Header(default=None),
    x_gemini_model: str | None = Header(default=None),
) -> Dict[str, str]:
    """Respond to the user's spoken or typed input as a Taiwan Mandarin partner."""
    api_key = resolve_gemini_key(x_gemini_key)
    model_name = resolve_gemini_model(x_gemini_model)

    if api_key:
        try:
            return chat_with_gemini(
                user_message=payload.message,
                history=payload.history,
                context=payload.context,
                difficulty=payload.difficulty,
                api_key=api_key,
                model_name=model_name,
                focus_mode=payload.focus_mode,
            )
        except Exception as exc:
            reply = offline_chat_reply(payload.message, payload.context, focus_mode=payload.focus_mode)
            reply["coaching_tip"] = _friendly_gemini_error(exc)
            return reply

    return offline_chat_reply(payload.message, payload.context, focus_mode=payload.focus_mode)


@app.post("/api/contact")
def contact_owner(
    payload: ContactPayload,
    authorization: str | None = Header(default=None),
) -> Dict[str, Any]:
    """Send an in-app Contact Owner / Report Issue message (requires Firebase login)."""
    claims = require_authenticated_user(authorization)

    verified_email = str(claims.get("email") or "").strip()
    verified_name = str(claims.get("name") or "").strip()
    sender_email = (payload.sender_email or "").strip() or verified_email
    sender_name = (payload.sender_name or "").strip() or verified_name

    if sender_email and "@" not in sender_email:
        raise HTTPException(status_code=400, detail="Please enter a valid email address or leave it blank.")

    try:
        info = send_contact_email(
            message=payload.message,
            subject=payload.subject,
            sender_email=sender_email or None,
            sender_name=sender_name or None,
        )
        return {
            "sent": True,
            "message": "Your message has been sent! Thank you for helping improve TaiTalk.",
            "sent_to": info["sent_to"],
            "provider": info.get("provider"),
        }
    except RuntimeError as exc:
        msg = str(exc)
        status = 503 if "not configured" in msg.lower() else 502
        raise HTTPException(status_code=status, detail=msg) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Could not send email right now ({exc}). Please try again later.",
        ) from exc


@app.get("/api/tts/stream")
async def stream_text_to_speech(
    text: str = Query(..., min_length=1, max_length=1000),
    voice: str = Query(default="gemini:Kore"),
    speed: str = Query(default="normal"),
) -> Response:
    """Progressive low-latency edge-tts MP3 stream for instant AI reply playback."""
    cleaned = sanitize_spoken_text(text)
    if not cleaned:
        raise HTTPException(status_code=400, detail="Text to synthesize cannot be empty.")

    cached = get_cached_tts(cleaned, voice=voice, speed=speed, prefer_fast=True)
    if cached is not None:
        return Response(
            content=cached[0],
            media_type=cached[1],
            headers={
                "Cache-Control": "public, max-age=86400",
                "X-TTS-Engine": cached[2],
                "X-TTS-Cache": "HIT",
            },
        )

    return StreamingResponse(
        stream_edge_tts(cleaned, voice=voice, speed=speed),
        media_type="audio/mpeg",
        headers={
            "Cache-Control": "public, max-age=86400",
            "X-TTS-Engine": "edge-tts",
            "X-TTS-Cache": "MISS",
        },
    )


@app.post("/api/tts")
async def text_to_speech(payload: TTSPayload) -> Response:
    """Synthesize warm, human-like Taiwan Mandarin audio with fast streaming & caching."""
    api_key = resolve_gemini_key()
    cached = get_cached_tts(
        payload.text,
        voice=payload.voice,
        speed=payload.speed,
        prefer_fast=payload.prefer_fast,
    )
    if cached is not None:
        return Response(
            content=cached[0],
            media_type=cached[1],
            headers={
                "Cache-Control": "public, max-age=86400",
                "X-TTS-Engine": cached[2],
                "X-TTS-Cache": "HIT",
            },
        )

    # Use single-stream edge-tts immediately for fast replies, no Gemini key, or cooldown.
    if should_stream_edge_fast(payload.voice, api_key, prefer_fast=payload.prefer_fast):
        if not sanitize_spoken_text(payload.text):
            raise HTTPException(status_code=400, detail="Text to synthesize cannot be empty.")
        return StreamingResponse(
            stream_edge_tts(payload.text, voice=payload.voice, speed=payload.speed),
            media_type="audio/mpeg",
            headers={
                "Cache-Control": "public, max-age=86400",
                "X-TTS-Engine": "edge-tts",
                "X-TTS-Cache": "MISS",
            },
        )

    try:
        audio_bytes, media_type, engine_used, cache_hit = await synthesize_taiwan_mandarin(
            text=payload.text,
            voice=payload.voice,
            speed=payload.speed,
            gemini_api_key=api_key,
            prefer_fast=False,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=503,
            detail=f"TTS unavailable ({exc}). Client should use browser speech fallback.",
        ) from exc

    return Response(
        content=audio_bytes,
        media_type=media_type,
        headers={
            "Cache-Control": "public, max-age=86400",
            "X-TTS-Engine": engine_used,
            "X-TTS-Cache": "HIT" if cache_hit else "MISS",
        },
    )


# Mount static frontend directories.
app.mount("/css", StaticFiles(directory=str(STATIC_DIR / "css")), name="css")
app.mount("/js", StaticFiles(directory=str(STATIC_DIR / "js")), name="js")
app.mount("/assets", StaticFiles(directory=str(STATIC_DIR / "assets")), name="assets")


@app.get("/favicon.ico", include_in_schema=False)
def favicon_ico() -> FileResponse:
    """Serve browser favicon from static assets."""
    return FileResponse(str(STATIC_DIR / "assets" / "favicon.ico"))


@app.get("/login", include_in_schema=False)
@app.get("/signup", include_in_schema=False)
@app.get("/", include_in_schema=False)
def serve_index() -> FileResponse:
    """Serve the single-page web application shell (supports /login and /signup routes)."""
    return FileResponse(str(STATIC_DIR / "index.html"))
