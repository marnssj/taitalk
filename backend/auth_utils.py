"""Firebase ID token verification for owner-only backend endpoints."""

from __future__ import annotations

from typing import Any, Dict

from fastapi import HTTPException
from google.auth.transport import requests as google_requests
from google.oauth2 import id_token

from .config import get_admin_email, get_firebase_public_config

_request_adapter = google_requests.Request()


def _extract_bearer_token(authorization: str | None) -> str | None:
    if not authorization:
        return None
    parts = authorization.strip().split(" ", 1)
    if len(parts) == 2 and parts[0].lower() == "bearer" and parts[1].strip():
        return parts[1].strip()
    return None


def verify_firebase_user(authorization: str | None) -> Dict[str, Any] | None:
    """Verify a Firebase ID token against Google's public certs. Returns claims or None."""
    token = _extract_bearer_token(authorization)
    if not token:
        return None

    fb = get_firebase_public_config()
    project_id = (fb.get("config") or {}).get("projectId") if fb.get("enabled") else None
    if not project_id:
        return None

    try:
        claims = id_token.verify_firebase_token(
            token,
            _request_adapter,
            audience=project_id,
        )
        return dict(claims)
    except Exception:
        return None


def is_owner_claims(claims: Dict[str, Any] | None) -> bool:
    """Return True only when verified token claims belong to the configured ADMIN_EMAIL."""
    if not claims:
        return False
    admin_email = get_admin_email().lower()
    if not admin_email:
        return False
    email = str(claims.get("email") or "").strip().lower()
    if not email or email != admin_email:
        return False
    # Require verified email to prevent unverified account impersonation.
    return bool(claims.get("email_verified", False))


def check_is_owner(authorization: str | None) -> bool:
    """Non-throwing owner check for conditional config responses."""
    return is_owner_claims(verify_firebase_user(authorization))


def require_authenticated_user(authorization: str | None) -> Dict[str, Any]:
    """Require a valid signed-in Firebase ID token (raises 401 Unauthorized)."""
    claims = verify_firebase_user(authorization)
    if not claims:
        raise HTTPException(
            status_code=401,
            detail="Please sign in first to send a message to the owner.",
        )
    return claims


def require_owner(authorization: str | None) -> Dict[str, Any]:
    """Enforce owner-only access on protected API endpoints (raises 403 Forbidden)."""
    claims = verify_firebase_user(authorization)
    if not claims:
        raise HTTPException(
            status_code=403,
            detail="Forbidden: Owner sign-in required to access Gemini API settings.",
        )
    if not is_owner_claims(claims):
        admin_email = get_admin_email().lower()
        email = str(claims.get("email") or "").strip().lower()
        if admin_email and email == admin_email and not claims.get("email_verified", False):
            raise HTTPException(
                status_code=403,
                detail="Forbidden: Please verify your owner email address (or sign in with Google) to access Gemini API settings.",
            )
        raise HTTPException(
            status_code=403,
            detail="Forbidden: Only the app owner can view or modify Gemini API key and model settings.",
        )
    return claims
