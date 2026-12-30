/**
 * API client helpers for the TaiTalk backend.
 * Sends optional client-held Gemini key/model via headers so secrets never sit in URLs.
 */

const STORAGE_KEY_API = "taitalk.geminiKey";
const STORAGE_KEY_MODEL = "taitalk.geminiModel";

export function getStoredApiKey() {
  return localStorage.getItem(STORAGE_KEY_API) || "";
}

export function setStoredApiKey(key) {
  if (key && key.trim()) {
    localStorage.setItem(STORAGE_KEY_API, key.trim());
  } else {
    localStorage.removeItem(STORAGE_KEY_API);
  }
}

export function getStoredModel() {
  return localStorage.getItem(STORAGE_KEY_MODEL) || "";
}

export function setStoredModel(model) {
  if (model && model.trim()) {
    localStorage.setItem(STORAGE_KEY_MODEL, model.trim());
  } else {
    localStorage.removeItem(STORAGE_KEY_MODEL);
  }
}

function authHeaders(extra = {}) {
  const headers = { ...extra };
  const key = getStoredApiKey();
  const model = getStoredModel();
  if (key) headers["X-Gemini-Key"] = key;
  if (model) headers["X-Gemini-Model"] = model;
  return headers;
}

async function parseJsonOrThrow(res) {
  if (!res.ok) {
    let detail = `Request failed (${res.status})`;
    try {
      const data = await res.json();
      if (data?.detail) detail = data.detail;
    } catch {
      // Ignore non-JSON error bodies.
    }
    const err = new Error(detail);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

export async function fetchConfig(idToken = null) {
  const headers = idToken ? { Authorization: `Bearer ${idToken}` } : {};
  const res = await fetch("/api/config", { headers });
  return parseJsonOrThrow(res);
}

export async function saveSettings({ apiKey, model, maxDailyPdfUploads, persistToEnv, idToken = null }) {
  const payload = {
    persist_to_env: Boolean(persistToEnv),
  };
  if (apiKey !== undefined && apiKey !== null) {
    payload.gemini_api_key = apiKey;
  }
  if (model !== undefined && model !== null && String(model).trim()) {
    payload.gemini_model = model;
  }
  if (Number.isFinite(maxDailyPdfUploads)) {
    payload.max_daily_pdf_uploads = Math.round(maxDailyPdfUploads);
  }
  const headers = { "Content-Type": "application/json" };
  if (idToken) headers.Authorization = `Bearer ${idToken}`;
  const res = await fetch("/api/settings", {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });
  return parseJsonOrThrow(res);
}

export async function fetchUsage() {
  const res = await fetch("/api/usage");
  return parseJsonOrThrow(res);
}

export async function resetUsageCounter() {
  const res = await fetch("/api/usage/reset", { method: "POST" });
  return parseJsonOrThrow(res);
}

export async function fetchSample(sampleId) {
  const res = await fetch(`/api/samples/${encodeURIComponent(sampleId)}`);
  return parseJsonOrThrow(res);
}

export async function analyzeDocument(file) {
  const form = new FormData();
  form.append("file", file);
  const res = await fetch("/api/analyze", {
    method: "POST",
    headers: authHeaders(),
    body: form,
  });
  return parseJsonOrThrow(res);
}

export async function sendChatTurn({ message, history, context, difficulty, focusMode = true, signal = null }) {
  const res = await fetch("/api/chat", {
    method: "POST",
    headers: authHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ message, history, context, difficulty, focus_mode: Boolean(focusMode) }),
    signal,
  });
  return parseJsonOrThrow(res);
}

export async function generateMoreSentences({ context, existingSentences, difficulty }) {
  const res = await fetch("/api/generate-sentences", {
    method: "POST",
    headers: authHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({
      context,
      existing_sentences: existingSentences,
      difficulty,
    }),
  });
  return parseJsonOrThrow(res);
}

export function buildTtsStreamUrl({ text, voice, speed }) {
  const params = new URLSearchParams({
    text,
    voice: voice || "gemini:Kore",
    speed: speed || "normal",
  });
  return `/api/tts/stream?${params.toString()}`;
}

export async function fetchTtsAudio({ text, voice, speed, signal, preferFast = false }) {
  const res = await fetch("/api/tts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, voice, speed, prefer_fast: Boolean(preferFast) }),
    signal,
  });
  if (!res.ok) {
    throw new Error(`TTS unavailable (${res.status})`);
  }
  const engine = res.headers.get("X-TTS-Engine") || "unknown";
  const cache = res.headers.get("X-TTS-Cache") || "MISS";
  const blob = await res.blob();
  return { blob, engine, cache };
}

export async function sendContactMessage({ subject, message, senderEmail, senderName, idToken = null }) {
  const headers = { "Content-Type": "application/json" };
  if (idToken) {
    headers.Authorization = `Bearer ${idToken}`;
  }
  const res = await fetch("/api/contact", {
    method: "POST",
    headers,
    body: JSON.stringify({
      subject,
      message,
      sender_email: senderEmail || null,
      sender_name: senderName || null,
    }),
  });
  return parseJsonOrThrow(res);
}
