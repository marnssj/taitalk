"""Google Gemini multimodal analysis and Taiwan Mandarin conversation engine."""

from __future__ import annotations

import json
import re
import time
from typing import Any, Dict, List, Tuple

from google import genai
from google.genai import types

from .document_utils import PreparedDocument
from .fallback_service import to_pinyin

# Ordered failover list used automatically if the selected model returns 503/504/404.
MODEL_FAILOVER_ORDER: List[str] = [
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite",
    "gemini-3.5-flash",
    "gemini-3.8-flash",
]

# Short in-memory cooldown map so a 503-congested model is skipped fast for subsequent calls.
_model_cooldown_until: Dict[str, float] = {}
MODEL_COOLDOWN_SECONDS = 120.0


def _make_client(api_key: str, timeout_ms: int = 45_000) -> genai.Client:
    """Create a Gemini client with single-attempt calls so failover runs immediately."""
    return genai.Client(
        api_key=api_key,
        http_options=types.HttpOptions(
            timeout=timeout_ms,
            retry_options=types.HttpRetryOptions(attempts=1),
        ),
    )


def _is_non_retryable_auth_error(exc: Exception) -> bool:
    """Return True for invalid key / permission errors where failover will not help."""
    msg = str(exc).lower()
    return any(m in msg for m in ("api key not valid", "api_key_invalid", "permission_denied", "401", "403"))


def _is_transient_model_error(exc: Exception) -> bool:
    """Return True for temporary overload, timeout, or missing-model errors."""
    msg = str(exc).lower()
    return any(
        m in msg
        for m in (
            "503",
            "504",
            "404",
            "429",
            "unavailable",
            "high demand",
            "overloaded",
            "deadline",
            "timed out",
            "timeout",
            "not_found",
            "resource_exhausted",
            "temporarily",
        )
    )


def _generate_with_failover(
    client: genai.Client,
    preferred_model: str,
    contents: Any,
    config: types.GenerateContentConfig,
) -> Tuple[Any, str, str | None]:
    """Call Gemini with automatic multi-model failover, brief retry on transient 503 spikes, and cooldown."""
    now = time.monotonic()
    raw_chain: List[str] = []
    if preferred_model:
        raw_chain.append(preferred_model)
    for m in MODEL_FAILOVER_ORDER:
        if m not in raw_chain:
            raw_chain.append(m)

    # Try non-cooled-down models first, keeping cooled-down ones as a last resort.
    healthy = [m for m in raw_chain if _model_cooldown_until.get(m, 0.0) <= now]
    cooled = [m for m in raw_chain if _model_cooldown_until.get(m, 0.0) > now]
    chain = healthy + cooled

    # Give the fast, reliable lite models a second quick pass if round 1 hits a brief spike.
    attempts: List[str] = list(chain)
    for bonus in ("gemini-3.5-flash-lite", "gemini-3.1-flash-lite"):
        if bonus in chain:
            attempts.append(bonus)

    last_exc: Exception | None = None
    for idx, model in enumerate(attempts):
        try:
            response = client.models.generate_content(
                model=model,
                contents=contents,
                config=config,
            )
            _model_cooldown_until.pop(model, None)
            switched_from = preferred_model if (preferred_model and model != preferred_model) else None
            return response, model, switched_from
        except Exception as exc:
            last_exc = exc
            if _is_non_retryable_auth_error(exc):
                raise
            if not _is_transient_model_error(exc):
                raise
            err_low = str(exc).lower()
            if any(k in err_low for k in ("503", "504", "unavailable", "high demand", "overloaded", "not_found")):
                _model_cooldown_until[model] = time.monotonic() + MODEL_COOLDOWN_SECONDS
            # Brief backoff before retrying on second pass so brief traffic spikes clear.
            if idx >= len(chain) - 1:
                time.sleep(1.0)
            continue

    if last_exc is not None:
        raise last_exc
    raise RuntimeError("No Gemini models available.")

TAIWAN_TUTOR_SYSTEM_PROMPT = """You are a warm, natural, everyday Taiwan Mandarin (台灣華語) speaking partner and coach.
Rules you MUST always follow:
1. ALWAYS use Traditional Chinese (繁體中文) as spoken and written in Taiwan.
2. ALWAYS prefer authentic Taiwan vocabulary and phrasing over Mainland China phrasing:
   - Use 捷運 (not 地鐵), 悠遊卡, 便當 (not 盒飯), 外帶 (not 打包), 內用 (not 堂食),
     手扶梯 (not 自動扶梯), 載具, 影片 (not 視頻), 軟體 (not 軟件), 資訊 (not 信息),
     公尺/公分, 塊 (for NT$ prices), 不好意思, 麻煩, 哈囉.
3. Use warm, natural Taiwanese spoken particles appropriately (喔, 啊, 啦, 呢, 耶, 吧) without overdoing them.
4. Keep conversation partner replies concise (1 to 3 natural spoken sentences) so they feel realistic for live voice practice.
5. Provide accurate tone-marked Hanyu Pinyin matching your Traditional Chinese (e.g., Bù hǎoyìsi, qǐngwèn…).
6. Provide clear, natural English translations and all coaching tips in English.
7. Return STRICT JSON only (no markdown fences or commentary)."""


def _extract_json_object(raw_text: str) -> Dict[str, Any]:
    """Parse JSON safely even if a model wraps it in markdown code fences."""
    cleaned = (raw_text or "").strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned, flags=re.IGNORECASE)
        cleaned = re.sub(r"\s*```$", "", cleaned)
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start != -1 and end != -1 and end > start:
        cleaned = cleaned[start : end + 1]
    return json.loads(cleaned)


LEVEL_ALIASES = {
    "easy": "Easy",
    "beginner": "Easy",
    "medium": "Medium",
    "everyday": "Medium",
    "difficult": "Difficult",
    "hard": "Difficult",
    "local": "Difficult",
}


def normalize_difficulty(level: str | None, fallback: str = "Medium") -> str:
    """Normalize difficulty labels onto the unified Easy / Medium / Difficult scale."""
    key = (level or "").strip().lower()
    return LEVEL_ALIASES.get(key, fallback)


def _sentence_key(text: str) -> str:
    """Normalize Chinese text for strict duplicate detection."""
    return re.sub(r"[\s，。？！、；：「」『』,.?!;:'\"()（）—…]+", "", (text or "")).lower()


def _normalize_sentence(item: Dict[str, Any], forced_level: str | None = None) -> Dict[str, str]:
    traditional = str(item.get("traditional", "")).strip()
    pinyin_val = str(item.get("pinyin", "")).strip() or to_pinyin(traditional)
    level = forced_level or normalize_difficulty(str(item.get("level", "Medium")))
    return {
        "traditional": traditional,
        "pinyin": pinyin_val,
        "english": str(item.get("english", "")).strip(),
        "category": str(item.get("category", "Daily Life")).strip() or "Daily Life",
        "level": level,
        "note": str(item.get("note", "")).strip(),
    }


def _build_doc_part(doc: PreparedDocument) -> types.Part:
    return types.Part.from_bytes(data=doc.raw_bytes, mime_type=doc.mime_type)


def analyze_document_with_gemini(
    doc: PreparedDocument,
    api_key: str,
    model_name: str,
) -> Dict[str, Any]:
    """Analyze a PDF, JPG, or PNG with Gemini Vision and build a speaking studio session."""
    client = _make_client(api_key, timeout_ms=55_000)

    prompt = f"""Analyze this uploaded {doc.kind.upper()} file ("{doc.filename}") carefully.
Use EVERYTHING visible or readable in the file (menus, signs, schedules, brochures, forms, photos, scenes, objects, or study notes) to create an interactive Taiwan Mandarin speaking practice pack.

Return STRICT JSON matching this exact schema:
{{
  "scene_title": "Short English title for this scene/document (3-6 words)",
  "scene_summary": "2 concise English sentences describing what is in the document/photo and the speaking scenario it creates.",
  "extracted_preview": "Key readable text or visual highlights summarized cleanly (max 280 chars).",
  "partner_name": "Natural Taiwanese persona name with Chinese in parentheses, e.g., Boss Chen (陳老闆) or Xiao-Mei (小美)",
  "partner_role": "Short English role description, e.g., Night market stall owner or Helpful Taipei clerk",
  "opening_turn": {{
    "traditional": "Natural 1-2 sentence Taiwan Mandarin greeting starting the roleplay directly grounded in this file.",
    "pinyin": "Tone-marked Hanyu Pinyin for opening_turn.traditional",
    "english": "Natural English translation",
    "coaching_tip": "One short, practical English tip about a Taiwan Mandarin word or polite habit used in this greeting."
  }},
  "key_vocabulary": [
    {{"traditional": "…", "pinyin": "…", "english": "…"}}
  ],
  "sentences": [
    {{
      "traditional": "Practical everyday Taiwan Mandarin sentence derived directly from the file.",
      "pinyin": "Tone-marked Hanyu Pinyin",
      "english": "Natural English translation",
      "category": "Short 1-2 word category (e.g., Ordering, Directions, Asking, Small Talk, Payment)",
      "level": "Easy | Medium | Difficult",
      "note": "Brief English cultural or phrasing tip for Taiwan."
    }}
  ]
}}

Requirements:
- Provide 5 to 7 key_vocabulary items directly tied to the file.
- Provide exactly 9 diverse, practical everyday Taiwan Mandarin sentences spanning Easy, Medium, and Difficult levels.
- Every sentence must sound like something a real person actually says in Taiwan."""

    # For any PDF with extractable text, send the text directly (much faster & immune to binary upload timeouts).
    has_rich_pdf_text = doc.kind == "pdf" and len(doc.extracted_text.strip()) >= 80
    use_text_first = has_rich_pdf_text

    gen_config = types.GenerateContentConfig(
        system_instruction=TAIWAN_TUTOR_SYSTEM_PROMPT,
        response_mime_type="application/json",
        temperature=0.6,
    )

    if use_text_first:
        contents: List[Any] = [
            f"Document content extracted from PDF \"{doc.filename}\" ({doc.page_count or 1} page(s)):\n\n{doc.extracted_text[:9000]}\n\n{prompt}"
        ]
        response, used_model, switched_from = _generate_with_failover(
            client=client,
            preferred_model=model_name,
            contents=contents,
            config=gen_config,
        )
    else:
        contents = [_build_doc_part(doc), prompt]
        if doc.extracted_text:
            contents.append(f"Extracted PDF text hint:\n{doc.extracted_text[:6000]}")
        try:
            response, used_model, switched_from = _generate_with_failover(
                client=client,
                preferred_model=model_name,
                contents=contents,
                config=gen_config,
            )
        except Exception as exc:
            # If multimodal PDF upload timed out but we have extracted text, retry fast with text only.
            if has_rich_pdf_text and _is_transient_model_error(exc):
                text_contents: List[Any] = [
                    f"Document content extracted from PDF \"{doc.filename}\" ({doc.page_count or 1} page(s)):\n\n{doc.extracted_text[:9000]}\n\n{prompt}"
                ]
                response, used_model, switched_from = _generate_with_failover(
                    client=_make_client(api_key, timeout_ms=40_000),
                    preferred_model=model_name,
                    contents=text_contents,
                    config=gen_config,
                )
            else:
                raise
    data = _extract_json_object(response.text or "")

    opening = data.get("opening_turn") or {}
    opening_trad = str(opening.get("traditional", "")).strip() or "哈囉！我們來練習跟這份資料有關的台灣華語吧！"
    vocab = []
    for item in (data.get("key_vocabulary") or [])[:8]:
        trad = str(item.get("traditional", "")).strip()
        if not trad:
            continue
        vocab.append(
            {
                "traditional": trad,
                "pinyin": str(item.get("pinyin", "")).strip() or to_pinyin(trad),
                "english": str(item.get("english", "")).strip(),
            }
        )

    sentences = [
        _normalize_sentence(item)
        for item in (data.get("sentences") or [])
        if str(item.get("traditional", "")).strip()
    ]

    result: Dict[str, Any] = {
        "mode": "gemini",
        "model": used_model,
        "scene_title": str(data.get("scene_title") or f"Practice: {doc.filename}").strip(),
        "source_label": f"Uploaded · {doc.filename} (Gemini AI)",
        "scene_summary": str(data.get("scene_summary", "")).strip(),
        "extracted_preview": str(data.get("extracted_preview", "")).strip(),
        "partner_name": str(data.get("partner_name") or "Xiao-Yu (小宇)").strip(),
        "partner_role": str(data.get("partner_role") or "Taiwan Mandarin speaking partner").strip(),
        "opening_turn": {
            "traditional": opening_trad,
            "pinyin": str(opening.get("pinyin", "")).strip() or to_pinyin(opening_trad),
            "english": str(opening.get("english", "")).strip(),
            "coaching_tip": str(opening.get("coaching_tip", "")).strip(),
        },
        "key_vocabulary": vocab,
        "sentences": sentences[:10],
    }
    if switched_from:
        result["info_note"] = (
            f"{switched_from} was temporarily busy (503). Automatically analyzed using {used_model}."
        )
    return result


def generate_more_sentences_with_gemini(
    context: Dict[str, Any],
    existing_sentences: List[str],
    difficulty: str,
    api_key: str,
    model_name: str,
) -> List[Dict[str, str]]:
    """Generate a fresh, non-duplicate batch of everyday sentences at the chosen difficulty."""
    client = _make_client(api_key, timeout_ms=35_000)
    level = normalize_difficulty(difficulty, fallback="Medium")

    difficulty_rules = {
        "Easy": (
            "EASY LEVEL — STRICT FILE VOCABULARY ONLY:\n"
            "- Build short, practical, everyday Taiwan Mandarin sentences STRICTLY using the exact vocabulary, "
            "items, names, and content directly found in the uploaded file/photo above (plus only essential "
            "basic glue words like 我, 你, 要, 有, 這個, 請問, 可以, 嗎, 謝謝, 不好意思).\n"
            "- Do NOT introduce unrelated or advanced new vocabulary.\n"
            "- Keep each sentence concise, clear, and easy to speak aloud.\n"
            "- Every sentence must make realistic, logical everyday sense (for example, do not pair incompatible modifiers like making a sweet drink spicy)."
        ),
        "Medium": (
            "MEDIUM LEVEL — FILE CONTENT + NEW EVERYDAY VOCABULARY:\n"
            "- Combine key vocabulary and details from the uploaded file/photo with useful NEW everyday "
            "Taiwan Mandarin vocabulary (e.g., polite requests, preferences, comparisons, follow-up questions, "
            "time/price/recommendation words).\n"
            "- Build fresh, varied sentence structures that sound natural in daily life in Taiwan."
        ),
        "Difficult": (
            "DIFFICULT LEVEL — COMPLEX & IDIOMATIC EVERYDAY EXPRESSIONS:\n"
            "- Generate completely NEW, longer, more complex everyday Taiwan Mandarin sentence structures and "
            "natural spoken expressions inspired by the broader topic of the uploaded file/photo.\n"
            "- Use natural connectors, opinions, hypotheticals, conditional clauses, or idiomatic Taiwanese "
            "phrasing (e.g., 說真的, 如果…的話, 本來以為…結果…, 難怪, 乾脆, 不如, 早知道).\n"
            "- Keep them practical and genuinely spoken in Taiwan — not stiff textbook prose."
        ),
    }[level]

    vocab_items = context.get("key_vocabulary") or []
    vocab_lines = "\n".join(
        f"- {v.get('traditional', '')} ({v.get('pinyin', '')} — {v.get('english', '')})"
        for v in vocab_items
        if isinstance(v, dict) and v.get("traditional")
    ) or "(Use key terms from the title, summary, and extracted highlights above.)"

    avoid_list = "\n".join(f"- {s}" for s in existing_sentences[:50]) or "(None yet)"
    existing_keys = {_sentence_key(s) for s in existing_sentences if s}

    prompt = f"""Based on this Taiwan Mandarin practice material:
Title: {context.get('scene_title', 'Everyday Taiwan')}
Summary: {context.get('scene_summary', '')}
Extracted file content / highlights: {context.get('extracted_preview', '')}
Key vocabulary from file:
{vocab_lines}

Target difficulty instruction:
{difficulty_rules}

Generate 5 BRAND-NEW, practical everyday Taiwan Mandarin sentences.
CRITICAL: Every sentence MUST be completely different in wording and meaning from ALL existing sentences below (NO duplicates or near-duplicates):
{avoid_list}

Return STRICT JSON matching this exact schema:
{{
  "sentences": [
    {{
      "traditional": "Traditional Chinese sentence using authentic Taiwan wording",
      "pinyin": "Accurate tone-marked Hanyu Pinyin",
      "english": "Natural English translation",
      "category": "Short 1-2 word category (e.g., Ordering, Clarifying, Small Talk, Follow-up, Local Tip)",
      "level": "{level}",
      "note": "Brief English Taiwan usage or vocabulary note (mention any new vocab introduced for Medium/Difficult)."
    }}
  ]
}}"""

    response, _used_model, _switched = _generate_with_failover(
        client=client,
        preferred_model=model_name,
        contents=prompt,
        config=types.GenerateContentConfig(
            system_instruction=TAIWAN_TUTOR_SYSTEM_PROMPT,
            response_mime_type="application/json",
            temperature=0.65 if level == "Easy" else 0.85,
        ),
    )
    data = _extract_json_object(response.text or "")

    fresh: List[Dict[str, str]] = []
    seen_keys = set(existing_keys)
    for item in data.get("sentences") or []:
        if not str(item.get("traditional", "")).strip():
            continue
        normalized = _normalize_sentence(item, forced_level=level)
        key = _sentence_key(normalized["traditional"])
        if not key or key in seen_keys:
            continue
        seen_keys.add(key)
        fresh.append(normalized)

    return fresh


def chat_with_gemini(
    user_message: str,
    history: List[Dict[str, str]],
    context: Dict[str, Any] | None,
    difficulty: str,
    api_key: str,
    model_name: str,
    focus_mode: bool = True,
) -> Dict[str, str]:
    """Generate a natural spoken Taiwan Mandarin reply staying in character."""
    client = _make_client(api_key, timeout_ms=30_000)
    ctx = context or {}
    partner_name = ctx.get("partner_name") or "Xiao-Yu (小宇)"
    partner_role = ctx.get("partner_role") or "Friendly Taiwanese speaking partner"
    scene_title = ctx.get("scene_title") or "Everyday Taiwan Conversation"
    scene_summary = ctx.get("scene_summary") or "General everyday conversation in Taipei."
    extracted = ctx.get("extracted_preview") or ""
    vocab_items = ctx.get("key_vocabulary") or []
    vocab_list = ", ".join(
        f"{v.get('traditional', '')} ({v.get('english', '')})"
        for v in vocab_items[:12]
        if isinstance(v, dict) and v.get("traditional")
    )

    if focus_mode:
        focus_instruction = (
            "FOCUS MODE: ON (STRICT FILE MODE).\n"
            "- You MUST strictly base your questions, responses, vocabulary, and speaking practice ONLY on the currently uploaded material "
            f"(title: '{scene_title}', highlights: '{extracted or scene_summary}', vocabulary: '{vocab_list or 'items in the summary'}').\n"
            "- Do NOT drift into unrelated topics.\n"
            "- If the user asks about something unrelated, acknowledge briefly and warmly steer the conversation RIGHT BACK to an item, phrase, or scenario inside this uploaded material."
        )
    else:
        focus_instruction = (
            "FOCUS MODE: OFF (FREE CONVERSATION MODE).\n"
            "- You may converse freely about general everyday Taiwan Mandarin topics (weather, daily life, culture, travel, hobbies, food, etc.).\n"
            "- You can still stay loosely inspired by the uploaded material when relevant, or follow wherever the user leads."
        )

    level_guidance = {
        "Beginner": "Use short, simple, slow-friendly sentences with common words (HSK 1-2 / TOCFL A1-A2 equivalent).",
        "Everyday": "Use natural daily Taiwanese Mandarin spoken at cafes, night markets, and shops (TOCFL B1).",
        "Local": "Use lively, idiomatic Taiwanese Mandarin with natural particles, phrasing, and casual warmth (TOCFL B2+).",
    }.get(difficulty, "Use natural daily Taiwanese Mandarin.")

    formatted_history = []
    for turn in history[-10:]:
        role = "User" if turn.get("role") == "user" else "Partner"
        content = turn.get("traditional") or turn.get("text") or ""
        if content:
            formatted_history.append(f"{role}: {content}")
    history_block = "\n".join(formatted_history) if formatted_history else "(Start of conversation)"

    prompt = f"""Stay in character as {partner_name} ({partner_role}).
Scenario: {scene_title}
Scenario details: {scene_summary}
Source highlights: {extracted}
Learner level instruction: {level_guidance}

{focus_instruction}

Recent conversation:
{history_block}

User just said (may come from speech recognition, so tolerate small homophone typos):
{user_message}

Respond naturally in 1 to 3 concise spoken Taiwan Mandarin sentences, gently keeping the roleplay moving (e.g., ask a natural follow-up question).
If the user spoke English or Mainland Chinese phrasing, gently reply in Taiwan Mandarin and add a short, encouraging English coaching_tip.

Return STRICT JSON:
{{
  "traditional": "Your natural Taiwan Mandarin reply in Traditional Chinese",
  "pinyin": "Accurate tone-marked Hanyu Pinyin",
  "english": "Natural English translation",
  "coaching_tip": "One short encouraging English tip (grammar, Taiwan word choice, or natural reply hint). Empty string if unnecessary."
}}"""

    response, _used_model, _switched = _generate_with_failover(
        client=client,
        preferred_model=model_name,
        contents=prompt,
        config=types.GenerateContentConfig(
            system_instruction=TAIWAN_TUTOR_SYSTEM_PROMPT,
            response_mime_type="application/json",
            temperature=0.75,
        ),
    )
    data = _extract_json_object(response.text or "")
    trad = str(data.get("traditional", "")).strip() or "對呀，你說得很好耶！我們繼續聊吧？"
    return {
        "traditional": trad,
        "pinyin": str(data.get("pinyin", "")).strip() or to_pinyin(trad),
        "english": str(data.get("english", "")).strip(),
        "coaching_tip": str(data.get("coaching_tip", "")).strip(),
        "mode": "gemini",
    }
