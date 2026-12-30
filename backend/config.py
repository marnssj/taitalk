"""Centralized configuration and local .env management for TaiTalk."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List

from dotenv import load_dotenv, set_key

BASE_DIR = Path(__file__).resolve().parent.parent
STATIC_DIR = BASE_DIR / "static"
ENV_FILE = BASE_DIR / ".env"

# Track .env modification time so edits take effect immediately without restarting.
_env_mtime: float = ENV_FILE.stat().st_mtime if ENV_FILE.exists() else 0.0
load_dotenv(ENV_FILE, override=True)


def reload_env_if_changed() -> None:
    """Reload .env whenever it is created or modified on disk."""
    global _env_mtime
    try:
        current_mtime = ENV_FILE.stat().st_mtime if ENV_FILE.exists() else 0.0
    except OSError:
        return
    if current_mtime != _env_mtime:
        load_dotenv(ENV_FILE, override=True)
        _env_mtime = current_mtime
        env_key = os.getenv("GEMINI_API_KEY", "").strip()
        if env_key:
            runtime_config.gemini_api_key = env_key
        env_model = os.getenv("GEMINI_MODEL", "").strip()
        if env_model:
            runtime_config.gemini_model = env_model
        env_limit = os.getenv("MAX_DAILY_PDF_UPLOADS", "").strip()
        if env_limit.isdigit():
            runtime_config.max_daily_pdf_uploads = max(1, int(env_limit))

ALLOWED_EXTENSIONS = {".pdf", ".jpg", ".jpeg", ".png"}
ALLOWED_MIME_TYPES = {
    "application/pdf",
    "image/jpeg",
    "image/jpg",
    "image/png",
}
MAX_UPLOAD_MB = max(1, int(os.getenv("MAX_UPLOAD_MB", "20")))
MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * 1024 * 1024
DEFAULT_MAX_DAILY_PDF_UPLOADS = max(1, int(os.getenv("MAX_DAILY_PDF_UPLOADS", "20")))

DEFAULT_GEMINI_MODEL = os.getenv("GEMINI_MODEL", "gemini-3.5-flash-lite")
AVAILABLE_GEMINI_MODELS: List[Dict[str, str]] = [
    {"id": "gemini-3.5-flash-lite", "label": "Gemini 3.5 Flash-Lite (Recommended · Reliable)"},
    {"id": "gemini-3.1-flash-lite", "label": "Gemini 3.1 Flash-Lite (Fastest)"},
    {"id": "gemini-3.5-flash", "label": "Gemini 3.5 Flash (Balanced)"},
    {"id": "gemini-3.8-flash", "label": "Gemini 3.8 Flash (Latest · Auto-failover on 503)"},
]

DEFAULT_SUPPORT_EMAIL = "marniejossefb@gmail.com"

TAIWAN_VOICES: List[Dict[str, str]] = [
    # Curated set of 4 warm, natural-sounding Taiwan Mandarin voices (2 Female, 2 Male).
    # Powered by Gemini v1beta TTS with silent gender-matched zh-TW neural fallback.
    {
        "id": "gemini:Kore",
        "label": "Kore — Female · Warm & Gentle Tutor",
        "short": "Kore (Female)",
        "gender": "Female",
        "engine": "gemini",
        "style": "Warm, steady, friendly",
    },
    {
        "id": "gemini:Aoede",
        "label": "Aoede — Female · Breezy & Natural Local",
        "short": "Aoede (Female)",
        "gender": "Female",
        "engine": "gemini",
        "style": "Breezy, natural, conversational",
    },
    {
        "id": "gemini:Puck",
        "label": "Puck — Male · Upbeat & Conversational",
        "short": "Puck (Male)",
        "gender": "Male",
        "engine": "gemini",
        "style": "Upbeat, lively, everyday",
    },
    {
        "id": "gemini:Charon",
        "label": "Charon — Male · Calm & Clear",
        "short": "Charon (Male)",
        "gender": "Male",
        "engine": "gemini",
        "style": "Calm, reassuring, clear",
    },
]
VOICE_IDS = {v["id"] for v in TAIWAN_VOICES}
VOICE_MAP = {v["id"]: v for v in TAIWAN_VOICES}

SPEECH_RATES: Dict[str, str] = {
    "slow": "-20%",
    "normal": "+0%",
    "fast": "+15%",
}


@dataclass
class RuntimeConfig:
    """Mutable runtime configuration held in memory for the current server."""

    gemini_api_key: str = os.getenv("GEMINI_API_KEY", "").strip()
    gemini_model: str = DEFAULT_GEMINI_MODEL
    max_daily_pdf_uploads: int = DEFAULT_MAX_DAILY_PDF_UPLOADS


runtime_config = RuntimeConfig()


def resolve_gemini_key(header_key: str | None = None) -> str:
    """Prefer a per-request header key, falling back to server runtime config."""
    reload_env_if_changed()
    candidate = (header_key or "").strip()
    if candidate:
        return candidate
    return runtime_config.gemini_api_key.strip()


def resolve_gemini_model(header_model: str | None = None) -> str:
    """Prefer a per-request model header, falling back to server runtime config."""
    reload_env_if_changed()
    candidate = (header_model or "").strip()
    model = candidate or runtime_config.gemini_model.strip() or DEFAULT_GEMINI_MODEL
    # Map retired or defunct aliases to a fast, active Flash model.
    if model in {"gemini-flash-latest", "gemini-2.0-flash", "gemini-1.5-flash"}:
        return "gemini-3.5-flash-lite"
    return model


def mask_key(key: str) -> str:
    """Return a safe masked preview of an API key for UI display."""
    if not key:
        return ""
    if len(key) <= 8:
        return "••••"
    return f"{key[:4]}…{key[-4:]}"


def _clean_env_val(name: str) -> str:
    return os.getenv(name, "").strip().strip("'\"")


def get_admin_email() -> str:
    """Return the configured owner/admin email from .env (auto-reloads on edit)."""
    reload_env_if_changed()
    return _clean_env_val("ADMIN_EMAIL")


def get_support_email() -> str:
    """Return public support contact email for the Contact Owner button."""
    return get_admin_email() or DEFAULT_SUPPORT_EMAIL


def get_email_config() -> Dict[str, Any]:
    """Return email delivery config read dynamically from .env.

    Prefers HTTPS email APIs (Resend or Brevo) so outbound email works reliably on
    platforms like Render's free tier where outbound SMTP ports are blocked.
    Falls back to SMTP (forced IPv4) for local development.
    """
    reload_env_if_changed()
    resend_key = _clean_env_val("RESEND_API_KEY")
    resend_from = _clean_env_val("RESEND_FROM_EMAIL") or "TaiTalk <onboarding@resend.dev>"

    brevo_key = _clean_env_val("BREVO_API_KEY")
    brevo_from = _clean_env_val("BREVO_SENDER_EMAIL")

    host = _clean_env_val("SMTP_HOST") or "smtp.gmail.com"
    port_raw = _clean_env_val("SMTP_PORT") or "587"
    try:
        port = int(port_raw)
    except ValueError:
        port = 587
    smtp_email = _clean_env_val("SMTP_EMAIL")
    smtp_password = _clean_env_val("SMTP_PASSWORD")

    recipient = get_support_email()
    resend_enabled = bool(resend_key)
    brevo_enabled = bool(brevo_key and (brevo_from or smtp_email or recipient))
    smtp_enabled = bool(smtp_email and smtp_password)

    if resend_enabled:
        provider = "resend"
    elif brevo_enabled:
        provider = "brevo"
    elif smtp_enabled:
        provider = "smtp"
    else:
        provider = "none"

    return {
        "enabled": resend_enabled or brevo_enabled or smtp_enabled,
        "provider": provider,
        "recipient": recipient,
        "resend": {
            "enabled": resend_enabled,
            "api_key": resend_key,
            "from_email": resend_from,
        },
        "brevo": {
            "enabled": brevo_enabled,
            "api_key": brevo_key,
            "from_email": brevo_from or smtp_email or recipient,
        },
        "smtp": {
            "enabled": smtp_enabled,
            "host": host,
            "port": port,
            "email": smtp_email,
            "password": smtp_password,
        },
    }


def get_smtp_config() -> Dict[str, Any]:
    """Backwards-compatible SMTP config view."""
    cfg = get_email_config()
    smtp = cfg["smtp"]
    return {
        "enabled": cfg["enabled"],
        "provider": cfg["provider"],
        "host": smtp["host"],
        "port": smtp["port"],
        "email": smtp["email"],
        "password": smtp["password"],
        "recipient": cfg["recipient"],
    }


def get_firebase_project_id() -> str:
    """Return FIREBASE_PROJECT_ID directly from environment / .env for token verification."""
    reload_env_if_changed()
    return _clean_env_val("FIREBASE_PROJECT_ID")


def get_firebase_public_config() -> Dict[str, Any]:
    """Return public Firebase Web SDK config read from .env (auto-reloads on edit)."""
    reload_env_if_changed()
    cfg = {
        "apiKey": _clean_env_val("FIREBASE_API_KEY"),
        "authDomain": _clean_env_val("FIREBASE_AUTH_DOMAIN"),
        "projectId": _clean_env_val("FIREBASE_PROJECT_ID"),
        "storageBucket": _clean_env_val("FIREBASE_STORAGE_BUCKET"),
        "messagingSenderId": _clean_env_val("FIREBASE_MESSAGING_SENDER_ID"),
        "appId": _clean_env_val("FIREBASE_APP_ID"),
    }
    measurement_id = _clean_env_val("FIREBASE_MEASUREMENT_ID")
    if measurement_id:
        cfg["measurementId"] = measurement_id

    required = ("apiKey", "authDomain", "projectId", "appId")
    enabled = all(bool(cfg.get(k)) for k in required)
    return {
        "enabled": enabled,
        "config": cfg if enabled else None,
        "storage_enabled": enabled and bool(cfg.get("storageBucket")),
    }


def update_settings(
    api_key: str | None = None,
    model: str | None = None,
    max_daily_pdf_uploads: int | None = None,
    persist_to_env: bool = False,
) -> None:
    """Update runtime settings and optionally persist them to the local .env file."""
    if api_key is not None:
        runtime_config.gemini_api_key = api_key.strip()
        if persist_to_env:
            if not ENV_FILE.exists():
                ENV_FILE.write_text("", encoding="utf-8")
            set_key(str(ENV_FILE), "GEMINI_API_KEY", runtime_config.gemini_api_key)

    if model is not None and model.strip():
        runtime_config.gemini_model = model.strip()
        if persist_to_env:
            if not ENV_FILE.exists():
                ENV_FILE.write_text("", encoding="utf-8")
            set_key(str(ENV_FILE), "GEMINI_MODEL", runtime_config.gemini_model)

    if max_daily_pdf_uploads is not None:
        clamped = max(1, min(1000, int(max_daily_pdf_uploads)))
        runtime_config.max_daily_pdf_uploads = clamped
        if persist_to_env:
            if not ENV_FILE.exists():
                ENV_FILE.write_text("", encoding="utf-8")
            set_key(str(ENV_FILE), "MAX_DAILY_PDF_UPLOADS", str(clamped))
