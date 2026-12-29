"""Validation, PDF text extraction, and image preparation utilities."""

from __future__ import annotations

import io
from dataclasses import dataclass
from pathlib import Path
from typing import Tuple

from PIL import Image, ImageOps
from pypdf import PdfReader

from .config import ALLOWED_EXTENSIONS, MAX_UPLOAD_BYTES

MAX_IMAGE_DIMENSION = 1280


@dataclass
class PreparedDocument:
    """Normalized metadata and payload for an uploaded PDF or image."""

    filename: str
    kind: str  # "pdf" or "image"
    mime_type: str
    raw_bytes: bytes
    extracted_text: str
    page_count: int | None = None
    dimensions: Tuple[int, int] | None = None


def validate_upload(filename: str, content_type: str, raw_bytes: bytes) -> str:
    """Validate extension, size, and basic magic bytes. Returns normalized extension."""
    if not raw_bytes:
        raise ValueError("The uploaded file is empty.")

    if len(raw_bytes) > MAX_UPLOAD_BYTES:
        mb = MAX_UPLOAD_BYTES // (1024 * 1024)
        raise ValueError(f"File exceeds the {mb} MB upload limit.")

    ext = Path(filename or "upload").suffix.lower()
    if ext not in ALLOWED_EXTENSIONS:
        # Infer extension from MIME type for webcam blobs that may omit extensions.
        ct = (content_type or "").lower()
        if "jpeg" in ct or "jpg" in ct:
            ext = ".jpg"
        elif "png" in ct:
            ext = ".png"
        elif "pdf" in ct:
            ext = ".pdf"
        else:
            raise ValueError("Unsupported file type. Please upload a PDF, JPG, or PNG file.")

    # Verify magic bytes so renamed non-media files fail cleanly.
    if ext == ".pdf" and not raw_bytes.startswith(b"%PDF"):
        raise ValueError("The file does not appear to be a valid PDF document.")
    if ext in {".jpg", ".jpeg"} and not raw_bytes.startswith(b"\xff\xd8\xff"):
        raise ValueError("The file does not appear to be a valid JPEG image.")
    if ext == ".png" and not raw_bytes.startswith(b"\x89PNG\r\n\x1a\n"):
        raise ValueError("The file does not appear to be a valid PNG image.")

    return ext


def _extract_pdf_text(raw_bytes: bytes) -> Tuple[str, int]:
    """Extract readable text and page count from a PDF document."""
    reader = PdfReader(io.BytesIO(raw_bytes))
    pages_text = []
    for page in reader.pages[:15]:
        try:
            text = (page.extract_text() or "").strip()
        except Exception:
            text = ""
        if text:
            pages_text.append(text)
    combined = "\n\n".join(pages_text).strip()
    # Keep extracted text concise enough for reliable prompting.
    if len(combined) > 12000:
        combined = combined[:12000] + "\n…"
    return combined, len(reader.pages)


def _optimize_image(raw_bytes: bytes, ext: str) -> Tuple[bytes, str, Tuple[int, int]]:
    """Auto-orient and downscale oversized images while preserving text legibility."""
    with Image.open(io.BytesIO(raw_bytes)) as img:
        img = ImageOps.exif_transpose(img)
        original_size = img.size

        if max(img.size) > MAX_IMAGE_DIMENSION:
            img.thumbnail((MAX_IMAGE_DIMENSION, MAX_IMAGE_DIMENSION), Image.Resampling.LANCZOS)

        buf = io.BytesIO()
        if ext == ".png":
            if img.mode not in ("RGB", "RGBA"):
                img = img.convert("RGB")
            img.save(buf, format="PNG", optimize=True)
            mime_type = "image/png"
        else:
            if img.mode != "RGB":
                img = img.convert("RGB")
            img.save(buf, format="JPEG", quality=88, optimize=True)
            mime_type = "image/jpeg"

        return buf.getvalue(), mime_type, img.size or original_size


def prepare_document(filename: str, content_type: str, raw_bytes: bytes) -> PreparedDocument:
    """Validate and normalize an uploaded PDF, JPG, or PNG file."""
    ext = validate_upload(filename, content_type, raw_bytes)

    if ext == ".pdf":
        text, page_count = _extract_pdf_text(raw_bytes)
        return PreparedDocument(
            filename=filename or "document.pdf",
            kind="pdf",
            mime_type="application/pdf",
            raw_bytes=raw_bytes,
            extracted_text=text,
            page_count=page_count,
        )

    optimized_bytes, mime_type, dimensions = _optimize_image(raw_bytes, ext)
    return PreparedDocument(
        filename=filename or f"capture{ext}",
        kind="image",
        mime_type=mime_type,
        raw_bytes=optimized_bytes,
        extracted_text="",
        dimensions=dimensions,
    )
