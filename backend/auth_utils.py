"""Firebase ID token verification for authenticated and owner-only backend endpoints."""

from __future__ import annotations

import logging
import os
from typing import Any, Dict, Tuple

from fastapi import HTTPException
from google.auth.transport import requests as google_requests
from google.oauth2 import id_token

from .config import get_admin_email, get_firebase_project_id

logger = logging.getLogger("taitalk.auth")
_request_adapter = google_requests.Request()


def _extract_bearer_token(authorization: str | None) -> Tuple[str | None, str | None]:
    """Extract a Bearer token from the Authorization header without logging the token."""
    if not authorization or not authorization.strip():
        return None, "missing_header"
    stripped = authorization.strip()
    if stripped.lower() == "bearer":
        return None, "empty_token"
    parts = stripped.split(" ", 1)
    if len(parts) != 2 or parts[0].lower() != "bearer":
        return None, "invalid_scheme"
    token = parts[1].strip()
    if not token:
        return None, "empty_token"
    return token, None


def verify_firebase_token_with_reason(authorization: str | None) -> Tuple[Dict[str, Any] | None, str | None]:
    """Verify a Firebase ID token against Google's public certs.

    Returns (claims, None) on success, or (None, reason_code) on failure.
    Logs safe diagnostic details without exposing any sensitive token values.
    """
    token, extract_err = _extract_bearer_token(authorization)
    if extract_err or not token:
        logger.warning("Firebase auth failed: %s", extract_err or "empty_token")
        return None, extract_err or "empty_token"

    project_id = get_firebase_project_id() or os.getenv("FIREBASE_PROJECT_ID", "").strip().strip("'\"")
    if not project_id:
        logger.error("Firebase auth failed: FIREBASE_PROJECT_ID is not configured on the server.")
        return None, "missing_project_id"

    try:
        claims = id_token.verify_firebase_token(
            token,
            _request_adapter,
            audience=project_id,
            clock_skew_in_seconds=10,
        )
        return dict(claims), None
    except ValueError as exc:
        msg = str(exc)
        low = msg.lower()
        if "expired" in low:
            reason = "token_expired"
        elif "wrong audience" in low or "audience" in low:
            reason = "wrong_audience"
        elif "wrong issuer" in low or "issuer" in low:
            reason = "wrong_issuer"
        else:
            reason = "invalid_token"
        logger.warning(
            "Firebase token verification failed (%s) for project_id=%s: %s",
            reason,
            project_id,
            msg,
        )
        return None, reason
    except Exception as exc:
        logger.error(
            "Firebase token verification error (type=%s, project_id=%s): %s",
            type(exc).__name__,
            project_id,
            exc,
        )
        return None, "verification_error"


def verify_firebase_user(authorization: str | None) -> Dict[str, Any] | None:
    """Verify a Firebase ID token against Google's public certs. Returns claims or None."""
    claims, _reason = verify_firebase_token_with_reason(authorization)
    return claims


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
    claims, reason = verify_firebase_token_with_reason(authorization)
    if not claims:
        if reason == "token_expired":
            detail = "Your sign-in session expired. Please refresh the page or sign in again."
        elif reason == "missing_project_id":
            detail = "Server authentication is misconfigured (missing FIREBASE_PROJECT_ID). Please contact the owner."
        elif reason == "wrong_audience":
            detail = "Authentication mismatch (server FIREBASE_PROJECT_ID does not match your sign-in token)."
        elif reason == "verification_error":
            detail = "Could not verify your sign-in right now. Please try again in a moment."
        else:
            detail = "Please sign in first to send a message to the owner."
        raise HTTPException(status_code=401, detail=detail)
    return claims


def require_owner(authorization: str | None) -> Dict[str, Any]:
    """Enforce owner-only access on protected API endpoints (raises 403 Forbidden)."""
    claims, reason = verify_firebase_token_with_reason(authorization)
    if not claims:
        logger.warning("Owner access rejected: %s", reason)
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
