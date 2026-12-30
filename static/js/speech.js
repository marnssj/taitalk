/**
 * Taiwan Mandarin speech synthesis (progressive edge-tts streaming, in-memory cache,
 * mobile-safe unlocked Audio element reuse, browser fallback)
 * and Web Speech API microphone recognition (zh-TW).
 */

import { buildTtsStreamUrl, fetchTtsAudio } from "./api.js?v=20261235";

const CLIENT_TTS_CACHE_MAX = 80;
const SILENT_WAV_DATA_URI =
  "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";

// Single reusable Audio element unlocked on the user's first tap so iOS Safari / Android Chrome
// allow asynchronous AI reply playback immediately without autoplay stalls.
let sharedAudio = null;
let sharedAudioUnlocked = false;
let currentTtsAbort = null;
let activeTargetEl = null;
let speakingActive = false;
let speakingToken = 0;
let stopListeners = new Set();

// Client-side LRU cache of object URLs keyed by voice|speed|preferFast|text.
const clientAudioCache = new Map();
// Deduplicate concurrent fetches for the exact same phrase.
const inflightAudioMap = new Map();

function getOrCreateSharedAudio() {
  if (!sharedAudio && typeof Audio !== "undefined") {
    sharedAudio = new Audio();
    sharedAudio.preload = "auto";
    sharedAudio.playsInline = true;
    sharedAudio.setAttribute?.("playsinline", "");
  }
  return sharedAudio;
}

/**
 * Unlock audio playback inside a user gesture (Send, Mic, Listen, Preview).
 * Safe and lightweight on both desktop and mobile browsers.
 */
export function unlockAudioPlayback() {
  const audio = getOrCreateSharedAudio();
  if (!audio || sharedAudioUnlocked) return;
  try {
    // Only prime if nothing is currently speaking.
    if (speakingActive) return;
    audio.muted = true;
    audio.src = SILENT_WAV_DATA_URI;
    const p = audio.play();
    if (p && typeof p.then === "function") {
      p.then(() => {
        if (!speakingActive) {
          audio.pause();
          audio.currentTime = 0;
        }
        audio.muted = false;
        sharedAudioUnlocked = true;
      }).catch(() => {
        audio.muted = false;
      });
    } else {
      audio.muted = false;
      sharedAudioUnlocked = true;
    }
  } catch {
    audio.muted = false;
  }
}

function makeClientCacheKey(text, voice, speed, preferFast) {
  return `${preferFast ? "fast" : "full"}|${voice}|${speed}|${text}`;
}

function getCachedClientAudio(key) {
  const entry = clientAudioCache.get(key);
  if (!entry) return null;
  // Refresh LRU order.
  clientAudioCache.delete(key);
  clientAudioCache.set(key, entry);
  return entry;
}

function putCachedClientAudio(key, entry) {
  if (clientAudioCache.has(key)) {
    const old = clientAudioCache.get(key);
    if (old?.url && old.url !== entry.url) {
      try {
        URL.revokeObjectURL(old.url);
      } catch {
        // Ignore revoke errors.
      }
    }
    clientAudioCache.delete(key);
  }
  clientAudioCache.set(key, entry);
  while (clientAudioCache.size > CLIENT_TTS_CACHE_MAX) {
    const oldestKey = clientAudioCache.keys().next().value;
    const oldest = clientAudioCache.get(oldestKey);
    if (oldest?.url) {
      try {
        URL.revokeObjectURL(oldest.url);
      } catch {
        // Ignore revoke errors.
      }
    }
    clientAudioCache.delete(oldestKey);
  }
}

function fetchAndCacheTts(text, voice, speed, preferFast, signal) {
  const key = makeClientCacheKey(text, voice, speed, preferFast);
  const cached = getCachedClientAudio(key);
  if (cached) {
    return Promise.resolve({ ...cached, fromClientCache: true });
  }
  // Also allow "full" mode to reuse a previously fetched "fast" entry? Keep separate so explicit
  // Gemini voice previews stay faithful, while repeated chat/preload calls hit the exact same key.
  const inflight = inflightAudioMap.get(key);
  if (inflight) {
    return inflight;
  }

  const req = fetchTtsAudio({ text, voice, speed, signal, preferFast })
    .then(({ blob, engine, cache }) => {
      const url = URL.createObjectURL(blob);
      const entry = { url, engine, cache };
      putCachedClientAudio(key, entry);
      return entry;
    })
    .finally(() => {
      inflightAudioMap.delete(key);
    });

  inflightAudioMap.set(key, req);
  return req;
}

/**
 * Start fetching/preloading TTS audio immediately (e.g., as soon as AI reply text arrives)
 * without interrupting current playback or creating duplicate requests.
 */
export function preloadTtsAudio({ text, voice = "gemini:Kore", speed = "normal", preferFast = true }) {
  const cleaned = (text || "").trim();
  if (!cleaned) return null;
  const key = makeClientCacheKey(cleaned, voice, speed, preferFast);
  if (getCachedClientAudio(key) || inflightAudioMap.has(key)) {
    return inflightAudioMap.get(key) || Promise.resolve(getCachedClientAudio(key));
  }
  return fetchAndCacheTts(cleaned, voice, speed, preferFast, undefined).catch(() => null);
}

/** Register a callback invoked whenever active speech stops/is cancelled. */
export function onSpeechStop(cb) {
  stopListeners.add(cb);
  return () => stopListeners.delete(cb);
}

function notifyStopListeners() {
  for (const cb of stopListeners) {
    try {
      cb();
    } catch {
      // Ignore listener errors.
    }
  }
}

function setStageLabel(text) {
  const label = document.getElementById("speakingStageLabel");
  if (label && text) {
    label.textContent = text;
  }
}

function setSpeakingControlsState(active, label = "Stop Speaking") {
  speakingActive = Boolean(active);
  const toolbarStop = document.getElementById("toolbarStopSpeakingBtn");
  if (toolbarStop) {
    toolbarStop.disabled = !speakingActive;
    toolbarStop.classList.toggle("is-active", speakingActive);
    toolbarStop.setAttribute("aria-disabled", String(!speakingActive));
    const span = toolbarStop.querySelector("span");
    if (span) span.textContent = label;
  }
  const micBtn = document.getElementById("micBtn");
  if (micBtn && !speakingActive) {
    micBtn.disabled = false;
  }
  const endBtn = document.getElementById("endStopBtn");
  if (endBtn) {
    endBtn.classList.toggle("is-active", speakingActive);
  }
}

function clearSpeakingVisuals() {
  if (activeTargetEl) {
    activeTargetEl.classList.remove("is-speaking");
    activeTargetEl = null;
  }
  document.getElementById("speakingStage")?.classList.add("hidden");
  setStageLabel("Speaking Taiwan Mandarin…");
  setSpeakingControlsState(false, "Stop Speaking");
}

export function isAiSpeaking() {
  return speakingActive;
}

/** Attach or replace the highlighted DOM bubble for the currently active speech turn. */
export function setActiveHighlightEl(el) {
  if (activeTargetEl && activeTargetEl !== el) {
    activeTargetEl.classList.remove("is-speaking");
  }
  activeTargetEl = speakingActive ? el || null : null;
  if (activeTargetEl) {
    activeTargetEl.classList.add("is-speaking");
  }
}

export function stopSpeaking() {
  // Bump token so any in-flight async TTS/fallback resolves as stale and stays silent.
  speakingToken += 1;

  if (currentTtsAbort) {
    currentTtsAbort.abort();
    currentTtsAbort = null;
  }
  if (sharedAudio) {
    try {
      sharedAudio.onplaying = null;
      sharedAudio.oncanplay = null;
      sharedAudio.onended = null;
      sharedAudio.onerror = null;
      sharedAudio.pause();
      sharedAudio.currentTime = 0;
    } catch {
      // Ignore media element reset errors.
    }
  }
  if ("speechSynthesis" in window) {
    window.speechSynthesis.cancel();
  }
  clearSpeakingVisuals();
  notifyStopListeners();
}

function speakWithBrowserFallback(text, speed, token, onEnd) {
  if (!("speechSynthesis" in window) || token !== speakingToken) {
    onEnd?.();
    return false;
  }
  const utter = new SpeechSynthesisUtterance(text);
  utter.lang = "zh-TW";
  const rateMap = { slow: 0.78, normal: 0.98, fast: 1.15 };
  utter.rate = rateMap[speed] ?? 0.98;

  const voices = window.speechSynthesis.getVoices();
  const twVoice =
    voices.find((v) => v.lang.toLowerCase() === "zh-tw") ||
    voices.find((v) => v.lang.toLowerCase().startsWith("zh-hant")) ||
    voices.find((v) => v.lang.toLowerCase().startsWith("zh"));
  if (twVoice) utter.voice = twVoice;

  utter.onend = () => {
    if (token === speakingToken) onEnd?.();
  };
  utter.onerror = () => {
    if (token === speakingToken) onEnd?.();
  };
  window.speechSynthesis.speak(utter);
  return true;
}

function playOnSharedAudio(srcUrl, token, engineLabel, onStatus) {
  return new Promise((resolve, reject) => {
    const audio = getOrCreateSharedAudio();
    if (!audio || token !== speakingToken) {
      reject(new Error("Audio element unavailable"));
      return;
    }

    let settled = false;
    const finishPlay = () => {
      if (token !== speakingToken) return;
      setStageLabel("Speaking Taiwan Mandarin…");
      onStatus?.("playing", engineLabel);
    };

    audio.muted = false;
    audio.onplaying = finishPlay;
    audio.onended = () => {
      if (token === speakingToken) {
        stopSpeaking();
        onStatus?.("ended", engineLabel);
      }
      if (!settled) {
        settled = true;
        resolve();
      }
    };
    audio.onerror = () => {
      if (!settled) {
        settled = true;
        reject(new Error("Audio stream playback error"));
      }
    };

    audio.src = srcUrl;
    audio.load();
    const playPromise = audio.play();
    if (playPromise && typeof playPromise.then === "function") {
      playPromise
        .then(() => {
          if (token === speakingToken) {
            settled = true;
            setStageLabel("Speaking Taiwan Mandarin…");
            onStatus?.("playing", engineLabel);
            resolve();
          }
        })
        .catch((err) => {
          if (!settled) {
            settled = true;
            reject(err);
          }
        });
    } else {
      settled = true;
      finishPlay();
      resolve();
    }
  });
}

export async function speakTaiwanMandarin({
  text,
  voice = "gemini:Kore",
  speed = "normal",
  highlightEl = null,
  showStage = true,
  preferFast = false,
  onStatus = null,
}) {
  const cleaned = (text || "").trim();
  if (!cleaned) return;

  stopSpeaking();
  const myToken = speakingToken;

  if (highlightEl) {
    highlightEl.classList.add("is-speaking");
    activeTargetEl = highlightEl;
  }
  if (showStage) {
    document.getElementById("speakingStage")?.classList.remove("hidden");
  }
  setStageLabel("Loading audio…");
  setSpeakingControlsState(true, "Stop Speaking");
  onStatus?.("loading");

  const key = makeClientCacheKey(cleaned, voice, speed, preferFast);
  const cached = getCachedClientAudio(key);

  // Instant playback when already cached or preloaded in memory.
  if (cached?.url) {
    try {
      await playOnSharedAudio(cached.url, myToken, cached.engine, onStatus);
      return;
    } catch {
      if (myToken !== speakingToken) return;
      // Fall through to stream / browser fallback if cached blob failed.
    }
  }

  // Low-latency progressive streaming path for AI replies (starts playing on first MP3 chunk).
  if (preferFast) {
    const streamUrl = buildTtsStreamUrl({ text: cleaned, voice, speed });
    try {
      await playOnSharedAudio(streamUrl, myToken, "edge-tts", onStatus);
      return;
    } catch (err) {
      if (myToken !== speakingToken) {
        onStatus?.("stopped");
        return;
      }
      // Fall back to cached/buffered POST or browser speech synthesis.
    }
  }

  currentTtsAbort = new AbortController();
  const signal = currentTtsAbort.signal;

  try {
    const entry = await fetchAndCacheTts(cleaned, voice, speed, preferFast, signal);
    if (myToken !== speakingToken) return;

    currentTtsAbort = null;
    await playOnSharedAudio(entry.url, myToken, entry.engine, onStatus);
  } catch (err) {
    if (err?.name === "AbortError" || myToken !== speakingToken) {
      onStatus?.("stopped");
      return;
    }
    currentTtsAbort = null;
    // Seamless offline fallback to browser SpeechSynthesis (zh-TW).
    const started = speakWithBrowserFallback(cleaned, speed, myToken, () => {
      clearSpeakingVisuals();
      onStatus?.("ended", "browser");
    });
    if (!started) {
      clearSpeakingVisuals();
      onStatus?.("unavailable");
    } else {
      setStageLabel("Speaking Taiwan Mandarin…");
      onStatus?.("playing", "browser");
    }
  }
}

/**
 * Combine an existing text prefix with a newly recognized Mandarin snippet cleanly.
 */
function mergeTranscript(baseText, snippet) {
  const base = String(baseText || "").trim();
  const next = String(snippet || "").trim();
  if (!base) return next;
  if (!next) return base;
  // Avoid adding an extra space between consecutive Chinese characters.
  const endsWithCjk = /[\u3400-\u9fff\u3000-\u303f\uff00-\uffef]$/.test(base);
  const startsWithCjk = /^[\u3400-\u9fff\u3000-\u303f\uff00-\uffef]/.test(next);
  return endsWithCjk && startsWithCjk ? `${base}${next}` : `${base} ${next}`;
}

/**
 * Create a mobile- and desktop-reliable toggle microphone recognizer locked to Taiwan Mandarin (zh-TW).
 *
 * Key Web Speech API safeguards:
 * - Creates a fresh SpeechRecognition instance per session to prevent Android/iOS InvalidStateError freezes.
 * - Rebuilds transcripts across 0..event.results.length - 1 to avoid duplicate chunks on Android Chrome.
 * - Uses continuous=false and interimResults=true for reliable mobile turn endings.
 * - Keeps lastCombined fallback text when mobile browsers end without marking the last chunk isFinal.
 * - Never auto-sends or wipes captured text on onend/onerror; emits onPaused(text) so the user can review and tap Send.
 */
export function createSpeechRecognizer({ onInterim, onPaused, onFinal, onError, onStateChange }) {
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  const supported = Boolean(SpeechRec);

  let recognition = null;
  let state = "idle"; // "idle" | "starting" | "listening" | "stopping"
  let sessionId = 0;
  let baseText = "";
  let finalBuffer = "";
  let lastCombined = "";
  let cancelled = false;
  let pendingError = null;

  function emitState(nextState) {
    state = nextState;
    const active = nextState === "starting" || nextState === "listening";
    onStateChange?.(active, nextState);
  }

  function createSessionRecognition(mySessionId) {
    const rec = new SpeechRec();
    rec.lang = "zh-TW";
    rec.continuous = false;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    rec.onstart = () => {
      if (mySessionId !== sessionId) return;
      emitState("listening");
    };

    rec.onresult = (event) => {
      if (mySessionId !== sessionId || cancelled) return;

      // Rebuild from index 0 every time so Android Chrome cumulative results never duplicate words.
      let fullFinal = "";
      let fullInterim = "";
      for (let i = 0; i < event.results.length; i += 1) {
        const result = event.results[i];
        const piece = (result?.[0]?.transcript || "").trim();
        if (!piece) continue;
        if (result.isFinal) {
          fullFinal = fullFinal ? mergeTranscript(fullFinal, piece) : piece;
        } else {
          fullInterim = fullInterim ? mergeTranscript(fullInterim, piece) : piece;
        }
      }

      if (fullFinal) {
        finalBuffer = fullFinal;
      }
      const sessionText = mergeTranscript(fullFinal || finalBuffer, fullInterim);
      if (sessionText) {
        lastCombined = sessionText;
      }
      const merged = mergeTranscript(baseText, sessionText);
      onInterim?.(merged);
    };

    rec.onerror = (event) => {
      if (mySessionId !== sessionId) return;
      const code = event?.error || "";
      if (code === "aborted") return;

      if (code === "no-speech") {
        // Keep whatever text the user already had; only inform if nothing was captured this turn.
        if (!lastCombined) {
          pendingError = "No speech detected. Tap the mic and try speaking a bit closer.";
        }
      } else if (code === "not-allowed" || code === "service-not-allowed") {
        pendingError = "Microphone access was denied. Enable mic permission in your browser settings.";
      } else if (code === "audio-capture") {
        pendingError = "No microphone found. Check that your device microphone is connected and available.";
      } else if (code === "network") {
        pendingError = "Network error during speech recognition. Your text so far was kept.";
      } else {
        pendingError = `Speech recognition stopped (${code}). Any captured text was kept.`;
      }
    };

    rec.onend = () => {
      if (mySessionId !== sessionId) return;
      recognition = null;

      const capturedSession = (lastCombined || finalBuffer).trim();
      const mergedText = cancelled ? "" : mergeTranscript(baseText, capturedSession);
      const errToReport = cancelled ? null : pendingError;
      const wasCancelled = cancelled;

      cancelled = false;
      pendingError = null;
      finalBuffer = "";
      lastCombined = "";
      baseText = "";

      emitState("idle");

      if (errToReport) {
        onError?.(errToReport, mergedText);
      }
      if (!wasCancelled) {
        // Keep transcript ready in the input box for review/editing — never auto-send.
        if (onPaused) {
          onPaused(mergedText, Boolean(capturedSession));
        } else if (mergedText && onFinal) {
          onFinal(mergedText);
        }
      }
    };

    return rec;
  }

  function start(existingText = "") {
    if (!supported) {
      onError?.("Your browser does not support voice input. Try Chrome, Edge, or Safari, or type below.", existingText);
      return;
    }
    if (state === "starting" || state === "listening") {
      return;
    }
    // If browser is still finishing a stop transition, abort cleanly before starting fresh.
    if (recognition) {
      try {
        recognition.abort();
      } catch {
        // Ignore stale instance errors.
      }
      recognition = null;
    }

    stopSpeaking();

    sessionId += 1;
    const mySessionId = sessionId;
    baseText = String(existingText || "").trim();
    finalBuffer = "";
    lastCombined = "";
    cancelled = false;
    pendingError = null;

    emitState("starting");
    const rec = createSessionRecognition(mySessionId);
    recognition = rec;

    try {
      rec.start();
    } catch {
      // One clean recovery attempt with a brand-new instance if browser reports busy state.
      recognition = null;
      emitState("idle");
      onError?.("Microphone is resetting. Please tap the mic again.", baseText);
    }
  }

  /** Stop recording gracefully while keeping any recognized transcript. */
  function stop() {
    if (!recognition || state === "idle" || state === "stopping") return;
    emitState("stopping");
    try {
      recognition.stop();
    } catch {
      const mergedText = mergeTranscript(baseText, (lastCombined || finalBuffer).trim());
      recognition = null;
      emitState("idle");
      onPaused?.(mergedText, Boolean(lastCombined || finalBuffer));
    }
  }

  /** Immediately abort active recording and discard any in-progress turn transcript. */
  function cancel() {
    cancelled = true;
    pendingError = null;
    finalBuffer = "";
    lastCombined = "";
    baseText = "";
    sessionId += 1;
    if (recognition) {
      const rec = recognition;
      recognition = null;
      try {
        rec.abort();
      } catch {
        // Ignore if already idle.
      }
    }
    if (state !== "idle") {
      emitState("idle");
    }
  }

  function toggle(existingText = "") {
    if (state === "starting" || state === "listening") {
      stop();
    } else if (state === "stopping") {
      // Wait for browser onend transition rather than colliding on mobile.
      return;
    } else {
      start(existingText);
    }
  }

  return {
    supported,
    isListening: () => state === "starting" || state === "listening",
    getState: () => state,
    start,
    stop,
    cancel,
    toggle,
  };
}
