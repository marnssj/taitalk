"""Cross-platform launcher for TaiTalk — Taiwan Mandarin Speaking Studio."""

from __future__ import annotations

import json
import os
import socket
import sys
import threading
import urllib.request
import webbrowser
from pathlib import Path

import uvicorn
from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent
load_dotenv(BASE_DIR / ".env", override=False)


def _open_browser(url: str) -> None:
    """Open the URL in the system's default browser (with Windows startfile fallback)."""
    try:
        if webbrowser.open(url, new=2):
            return
    except Exception:
        pass
    if sys.platform.startswith("win"):
        try:
            os.startfile(url)  # type: ignore[attr-defined]
        except Exception:
            pass


def _open_browser_later(url: str) -> None:
    timer = threading.Timer(1.2, _open_browser, args=(url,))
    timer.daemon = True
    timer.start()


def _is_port_in_use(host: str, port: int) -> bool:
    """Return True if a server is already bound to (host, port)."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(0.4)
        return sock.connect_ex((host, port)) == 0


def _is_taitalk_running(host: str, port: int) -> bool:
    """Check whether the existing listener on (host, port) is TaiTalk."""
    check_host = "127.0.0.1" if host in {"0.0.0.0", "::", ""} else host
    try:
        with urllib.request.urlopen(f"http://{check_host}:{port}/api/health", timeout=1.5) as resp:
            if resp.status != 200:
                return False
            data = json.loads(resp.read().decode("utf-8"))
            return data.get("app") == "TaiTalk"
    except Exception:
        return False


def _find_free_port(host: str, start_port: int, max_tries: int = 15) -> int:
    """Find the first free TCP port starting at start_port."""
    for candidate in range(start_port, start_port + max_tries):
        if not _is_port_in_use(host, candidate):
            return candidate
    return start_port


if __name__ == "__main__":
    host = os.getenv("HOST", "127.0.0.1")
    preferred_port = int(os.getenv("PORT", "8000"))
    open_browser = os.getenv("NO_BROWSER", "").lower() not in {"1", "true", "yes"}
    display_host = "127.0.0.1" if host in {"0.0.0.0", "::", ""} else host

    if _is_port_in_use(display_host, preferred_port):
        if _is_taitalk_running(display_host, preferred_port):
            url = f"http://{display_host}:{preferred_port}"
            print("=" * 60)
            print("  TaiTalk is already running!")
            print(f"  Opening browser at: {url}")
            print("=" * 60)
            if open_browser:
                _open_browser(url)
            sys.exit(0)

        new_port = _find_free_port(display_host, preferred_port + 1)
        print(f"Notice: Port {preferred_port} is busy with another app. Switching to port {new_port}.")
        port = new_port
    else:
        port = preferred_port

    url = f"http://{display_host}:{port}"

    print("=" * 60)
    print("  TaiTalk — Taiwan Mandarin Speaking Studio")
    print(f"  Open in browser: {url}")
    print("  Press Ctrl+C to stop the server.")
    print("=" * 60)

    if open_browser:
        _open_browser_later(url)

    uvicorn.run("backend.main:app", host=host, port=port, reload=False)
