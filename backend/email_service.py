"""Email delivery for the in-app Contact Owner / Report Issue modal.

Delivery order:
1. Resend HTTPS API (port 443) — recommended for Render's free tier where outbound
   SMTP ports (25/465/587) are blocked. Set `RESEND_API_KEY` (and optional `RESEND_FROM_EMAIL`).
2. Brevo HTTPS API (port 443) — alternative HTTPS option. Set `BREVO_API_KEY` (and `BREVO_SENDER_EMAIL`).
3. SMTP (forced IPv4) — local development fallback using `SMTP_EMAIL` and `SMTP_PASSWORD`.

Never logs API keys, passwords, or authorization headers.
"""

from __future__ import annotations

import logging
import smtplib
import socket
import ssl
from email.message import EmailMessage
from typing import Any, Dict

import requests

from .config import get_email_config

logger = logging.getLogger("taitalk.email")


def _build_plain_body(
    *,
    message: str,
    subject: str,
    sender_email: str | None,
    sender_name: str | None,
) -> str:
    sender_label = sender_name.strip() if sender_name and sender_name.strip() else "TaiTalk User"
    reply_line = sender_email.strip() if sender_email and sender_email.strip() else "(not provided)"
    return (
        "New message from TaiTalk — Taiwan Mandarin Studio\n"
        "--------------------------------------------------\n"
        f"From:     {sender_label}\n"
        f"Reply-To: {reply_line}\n"
        f"Topic:    {subject}\n"
        "--------------------------------------------------\n\n"
        f"{message.strip()}\n"
    )


def _send_via_resend(
    *,
    api_key: str,
    from_email: str,
    to_email: str,
    subject: str,
    body: str,
    reply_to: str | None,
) -> Dict[str, str]:
    payload: Dict[str, Any] = {
        "from": from_email,
        "to": [to_email],
        "subject": subject,
        "text": body,
    }
    if reply_to:
        payload["reply_to"] = reply_to

    resp = requests.post(
        "https://api.resend.com/emails",
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        },
        json=payload,
        timeout=15,
    )
    if resp.status_code >= 400:
        logger.error("Resend API failed with HTTP %s: %s", resp.status_code, resp.text[:250])
        raise RuntimeError(f"Resend API rejected the request (HTTP {resp.status_code}).")
    return {"sent_to": to_email, "provider": "resend"}


def _send_via_brevo(
    *,
    api_key: str,
    from_email: str,
    to_email: str,
    subject: str,
    body: str,
    reply_to: str | None,
    sender_name: str | None,
) -> Dict[str, str]:
    payload: Dict[str, Any] = {
        "sender": {"name": "TaiTalk", "email": from_email},
        "to": [{"email": to_email}],
        "subject": subject,
        "textContent": body,
    }
    if reply_to:
        payload["replyTo"] = {
            "email": reply_to,
            "name": (sender_name or "TaiTalk User").strip()[:100],
        }

    resp = requests.post(
        "https://api.brevo.com/v3/smtp/email",
        headers={
            "api-key": api_key,
            "Content-Type": "application/json",
            "accept": "application/json",
        },
        json=payload,
        timeout=15,
    )
    if resp.status_code >= 400:
        logger.error("Brevo API failed with HTTP %s: %s", resp.status_code, resp.text[:250])
        raise RuntimeError(f"Brevo API rejected the request (HTTP {resp.status_code}).")
    return {"sent_to": to_email, "provider": "brevo"}


def _resolve_ipv4(host: str, port: int) -> str:
    """Resolve hostname to an IPv4 address to avoid container IPv6 [Errno 101] errors."""
    infos = socket.getaddrinfo(host, port, socket.AF_INET, socket.SOCK_STREAM)
    if not infos:
        raise OSError(f"No IPv4 address found for SMTP host {host}")
    return str(infos[0][4][0])


def _send_via_smtp_ipv4(
    *,
    host: str,
    port: int,
    smtp_email: str,
    smtp_password: str,
    to_email: str,
    subject: str,
    body: str,
    reply_to: str | None,
) -> Dict[str, str]:
    msg = EmailMessage()
    msg["Subject"] = subject
    msg["From"] = smtp_email
    msg["To"] = to_email
    if reply_to:
        msg["Reply-To"] = reply_to
    msg.set_content(body)

    ipv4 = _resolve_ipv4(host, port)
    context = ssl.create_default_context()

    # Connect via IPv4 socket while verifying TLS certificate against the real hostname.
    if port == 465:
        raw_sock = socket.create_connection((ipv4, port), timeout=15)
        tls_sock = context.wrap_socket(raw_sock, server_hostname=host)
        server = smtplib.SMTP_SSL(timeout=15)
        server.sock = tls_sock
        server._host = host  # type: ignore[attr-defined]
        code, resp = server.getreply()
        if code != 220:
            server.close()
            raise smtplib.SMTPConnectError(code, resp)
        with server:
            server.ehlo()
            server.login(smtp_email, smtp_password)
            server.send_message(msg)
    else:
        server = smtplib.SMTP(timeout=15)
        server.sock = socket.create_connection((ipv4, port), timeout=15)
        server._host = host  # type: ignore[attr-defined]
        server.file = server.sock.makefile("rb")
        code, resp = server.getreply()
        if code != 220:
            server.close()
            raise smtplib.SMTPConnectError(code, resp)
        with server:
            server.ehlo()
            server.starttls(context=context)
            server.ehlo()
            server.login(smtp_email, smtp_password)
            server.send_message(msg)

    return {"sent_to": to_email, "provider": "smtp"}


def send_contact_email(
    *,
    message: str,
    subject: str = "Issue Report",
    sender_email: str | None = None,
    sender_name: str | None = None,
) -> Dict[str, str]:
    """Send an in-app Contact Owner message via HTTPS API (preferred) or IPv4 SMTP fallback."""
    cfg = get_email_config()
    if not cfg["enabled"]:
        raise RuntimeError(
            "Email delivery is not configured yet on the server. "
            "Set RESEND_API_KEY (recommended for Render) or BREVO_API_KEY in environment variables, "
            "or SMTP_EMAIL and SMTP_PASSWORD for local SMTP."
        )

    clean_subject = (subject or "Issue Report").strip()[:120]
    full_subject = f"[TaiTalk] {clean_subject}"
    clean_reply = sender_email.strip() if sender_email and sender_email.strip() else None
    body = _build_plain_body(
        message=message,
        subject=clean_subject,
        sender_email=clean_reply,
        sender_name=sender_name,
    )

    errors: list[str] = []

    if cfg["resend"]["enabled"]:
        try:
            return _send_via_resend(
                api_key=cfg["resend"]["api_key"],
                from_email=cfg["resend"]["from_email"],
                to_email=cfg["recipient"],
                subject=full_subject,
                body=body,
                reply_to=clean_reply,
            )
        except Exception as exc:
            logger.error("Contact email via Resend failed: %s", exc)
            errors.append(f"Resend: {exc}")

    if cfg["brevo"]["enabled"]:
        try:
            return _send_via_brevo(
                api_key=cfg["brevo"]["api_key"],
                from_email=cfg["brevo"]["from_email"],
                to_email=cfg["recipient"],
                subject=full_subject,
                body=body,
                reply_to=clean_reply,
                sender_name=sender_name,
            )
        except Exception as exc:
            logger.error("Contact email via Brevo failed: %s", exc)
            errors.append(f"Brevo: {exc}")

    if cfg["smtp"]["enabled"]:
        try:
            return _send_via_smtp_ipv4(
                host=cfg["smtp"]["host"],
                port=cfg["smtp"]["port"],
                smtp_email=cfg["smtp"]["email"],
                smtp_password=cfg["smtp"]["password"],
                to_email=cfg["recipient"],
                subject=full_subject,
                body=body,
                reply_to=clean_reply,
            )
        except OSError as exc:
            logger.error("Contact email via SMTP (%s:%s) network error: %s", cfg["smtp"]["host"], cfg["smtp"]["port"], exc)
            errors.append(
                f"SMTP network error ({exc}). On Render free tier, outbound SMTP ports are blocked — "
                "set RESEND_API_KEY or BREVO_API_KEY to send over HTTPS."
            )
        except Exception as exc:
            logger.error("Contact email via SMTP failed: %s", exc)
            errors.append(f"SMTP: {exc}")

    raise RuntimeError("; ".join(errors) if errors else "No email delivery provider succeeded.")
