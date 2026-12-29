"""Persistent daily PDF & file upload usage tracker aligned to 00:00 Pacific Time."""

from __future__ import annotations

import json
import threading
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path
from typing import Any, Dict

from .config import BASE_DIR, MAX_UPLOAD_MB, runtime_config

USAGE_FILE = BASE_DIR / "data" / "upload_usage.json"
_lock = threading.Lock()


def _nth_sunday(year: int, month: int, n: int) -> date:
    """Return the n-th Sunday of the given month and year."""
    first_day = date(year, month, 1)
    # Python weekday(): Monday=0 ... Sunday=6
    days_until_sunday = (6 - first_day.weekday()) % 7
    return first_day + timedelta(days=days_until_sunday + 7 * (n - 1))


def _pacific_offset(dt_utc: datetime) -> timedelta:
    """Return the UTC offset for US Pacific Time (PST -08:00 / PDT -07:00)."""
    year = dt_utc.year
    # DST begins 2nd Sunday of March at 02:00 PST (10:00 UTC)
    dst_start_utc = datetime.combine(_nth_sunday(year, 3, 2), time(10, 0), tzinfo=timezone.utc)
    # DST ends 1st Sunday of November at 02:00 PDT (09:00 UTC)
    dst_end_utc = datetime.combine(_nth_sunday(year, 11, 1), time(9, 0), tzinfo=timezone.utc)
    if dst_start_utc <= dt_utc < dst_end_utc:
        return timedelta(hours=-7)
    return timedelta(hours=-8)


def _now_pacific(now_utc: datetime | None = None) -> tuple[datetime, str]:
    """Return current Pacific datetime and abbreviation (PST/PDT)."""
    utc = (now_utc or datetime.now(timezone.utc)).astimezone(timezone.utc)
    offset = _pacific_offset(utc)
    tz_label = "PDT" if offset == timedelta(hours=-7) else "PST"
    return utc.astimezone(timezone(offset)), tz_label


def _next_reset_utc(now_utc: datetime | None = None) -> datetime:
    """Return the UTC timestamp for the upcoming 00:00 Pacific Time reset."""
    pt_now, _ = _now_pacific(now_utc)
    next_pt_date = pt_now.date() + timedelta(days=1)
    # Approximate in UTC using noon of the prior offset, then refine offset at target midnight.
    approx_utc = datetime.combine(next_pt_date, time(8, 0), tzinfo=timezone.utc)
    offset = _pacific_offset(approx_utc)
    return datetime.combine(next_pt_date, time(0, 0), tzinfo=timezone(offset)).astimezone(timezone.utc)


def _default_state(pt_date: str) -> Dict[str, Any]:
    return {
        "pacific_date": pt_date,
        "count": 0,
        "by_type": {"pdf": 0, "image": 0, "webcam": 0},
        "rate_limit_hits": 0,
        "last_upload_at": None,
        "last_rate_limit_at": None,
    }


def _load_state(pt_date: str) -> Dict[str, Any]:
    if not USAGE_FILE.exists():
        return _default_state(pt_date)
    try:
        data = json.loads(USAGE_FILE.read_text(encoding="utf-8"))
        if not isinstance(data, dict) or data.get("pacific_date") != pt_date:
            # Automatically reset counter when Pacific calendar day rolls over.
            fresh = _default_state(pt_date)
            _save_state(fresh)
            return fresh
        data.setdefault("count", 0)
        data.setdefault("by_type", {"pdf": 0, "image": 0, "webcam": 0})
        data.setdefault("rate_limit_hits", 0)
        data.setdefault("last_upload_at", None)
        data.setdefault("last_rate_limit_at", None)
        return data
    except Exception:
        return _default_state(pt_date)


def _save_state(state: Dict[str, Any]) -> None:
    USAGE_FILE.parent.mkdir(parents=True, exist_ok=True)
    USAGE_FILE.write_text(json.dumps(state, indent=2), encoding="utf-8")


def _format_snapshot(state: Dict[str, Any], tz_label: str) -> Dict[str, Any]:
    limit = max(1, int(runtime_config.max_daily_pdf_uploads))
    used = max(0, int(state.get("count", 0)))
    remaining = max(0, limit - used)
    pct = min(100, round((used / limit) * 100)) if limit > 0 else 100
    status = "normal"
    if used >= limit:
        status = "limit_reached"
    elif pct >= 75 or remaining <= max(1, min(5, limit // 4)):
        status = "approaching"

    return {
        "pacific_date": state["pacific_date"],
        "timezone_label": tz_label,
        "used": used,
        "limit": limit,
        "remaining": remaining,
        "percent": pct,
        "status": status,
        "by_type": state.get("by_type", {"pdf": 0, "image": 0, "webcam": 0}),
        "rate_limit_hits": int(state.get("rate_limit_hits", 0)),
        "last_upload_at": state.get("last_upload_at"),
        "last_rate_limit_at": state.get("last_rate_limit_at"),
        "max_upload_mb": MAX_UPLOAD_MB,
        "next_reset_utc": _next_reset_utc().isoformat(),
        "reset_label": "Resets daily at 00:00 Pacific Time (PT)",
    }


def get_usage() -> Dict[str, Any]:
    """Return the current daily upload usage snapshot (auto-resetting at 00:00 PT)."""
    with _lock:
        pt_now, tz_label = _now_pacific()
        state = _load_state(pt_now.date().isoformat())
        return _format_snapshot(state, tz_label)


def record_upload(kind: str, filename: str = "") -> Dict[str, Any]:
    """Increment the persistent daily counter for a successful PDF, image, or webcam upload."""
    with _lock:
        pt_now, tz_label = _now_pacific()
        state = _load_state(pt_now.date().isoformat())
        state["count"] = int(state.get("count", 0)) + 1

        bucket = "webcam" if (filename or "").lower().startswith("webcam-") else ("pdf" if kind == "pdf" else "image")
        by_type = state.setdefault("by_type", {"pdf": 0, "image": 0, "webcam": 0})
        by_type[bucket] = int(by_type.get(bucket, 0)) + 1
        state["last_upload_at"] = datetime.now(timezone.utc).isoformat()
        _save_state(state)
        return _format_snapshot(state, tz_label)


def record_rate_limit() -> Dict[str, Any]:
    """Record a Gemini API HTTP 429 rate-limit event for UI visibility."""
    with _lock:
        pt_now, tz_label = _now_pacific()
        state = _load_state(pt_now.date().isoformat())
        state["rate_limit_hits"] = int(state.get("rate_limit_hits", 0)) + 1
        state["last_rate_limit_at"] = datetime.now(timezone.utc).isoformat()
        _save_state(state)
        return _format_snapshot(state, tz_label)


def reset_usage() -> Dict[str, Any]:
    """Manually reset the daily upload counter to zero."""
    with _lock:
        pt_now, tz_label = _now_pacific()
        fresh = _default_state(pt_now.date().isoformat())
        _save_state(fresh)
        return _format_snapshot(fresh, tz_label)
