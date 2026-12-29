"""SMTP email delivery for the in-app Contact Owner / Report Issue modal."""

from __future__ import annotations

import smtplib
import ssl
from email.message import EmailMessage

from .config import get_smtp_config


def send_contact_email(
    *,
    message: str,
    subject: str = "Issue Report",
    sender_email: str | None = None,
    sender_name: str | None = None,
) -> dict[str, str]:
    """Send an in-app Contact Owner message via SMTP (Gmail App Password compatible)."""
    smtp = get_smtp_config()
    if not smtp["enabled"]:
        raise RuntimeError(
            "Email delivery is not configured yet on the server. "
            "Add SMTP_EMAIL and SMTP_PASSWORD (a Gmail App Password) to your .env file to enable auto-send."
        )

    msg = EmailMessage()
    clean_subject = (subject or "Issue Report").strip()[:120]
    msg["Subject"] = f"[TaiTalk] {clean_subject}"
    msg["From"] = smtp["email"]
    msg["To"] = smtp["recipient"]
    if sender_email and sender_email.strip():
        msg["Reply-To"] = sender_email.strip()

    sender_label = sender_name.strip() if sender_name and sender_name.strip() else "TaiTalk User"
    reply_line = sender_email.strip() if sender_email and sender_email.strip() else "(not provided)"

    body = (
        f"New message from TaiTalk — Taiwan Mandarin Studio\n"
        f"--------------------------------------------------\n"
        f"From:     {sender_label}\n"
        f"Reply-To: {reply_line}\n"
        f"Topic:    {clean_subject}\n"
        f"--------------------------------------------------\n\n"
        f"{message.strip()}\n"
    )
    msg.set_content(body)

    context = ssl.create_default_context()
    if smtp["port"] == 465:
        with smtplib.SMTP_SSL(smtp["host"], smtp["port"], context=context, timeout=15) as server:
            server.login(smtp["email"], smtp["password"])
            server.send_message(msg)
    else:
        with smtplib.SMTP(smtp["host"], smtp["port"], timeout=15) as server:
            server.ehlo()
            server.starttls(context=context)
            server.ehlo()
            server.login(smtp["email"], smtp["password"])
            server.send_message(msg)

    return {"sent_to": smtp["recipient"]}
