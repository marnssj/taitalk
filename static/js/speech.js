/**
 * Taiwan Mandarin speech synthesis (Web Audio API primary with <audio> and browser fallbacks,
 * in-memory ArrayBuffer LRU cache, iOS audio-session settle safeguards)
 * and cross-platform Web Speech API microphone recognition (zh-TW).
 */

import { buildTtsStreamUrl, fetchTtsAudio } from "./api.js?v=20261237";

const CLIENT_TTS_CACHE_MAX = 80;
const IOS_TTS_SETTLE_MS = 280;
const SILENT_WAV_DATA_URI =
  "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";

// Accurate iOS detection (excludes Android and Windows desktop/tablets).
export const isIOS =
  typeof navigator !== "undefined" &&
  (/iPhone|iPad|iPod/i.test(navigator.userAgent || "") ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));

// Shared Web Audio API context (primary TTS path — avoids iOS Safari/Chrome HTMLAudio mic locking).
let audioCtx = null;
let activeBufferSource = null;

// Single reusable <audio> element kept strictly as fallback when Web Audio API fails or is unavailable.
let sharedAudio = null;
let sharedAudioUnlocked = false;
let currentTtsAbort = null;
let activeTargetEl = null;
let speakingActive = false;
let speakingToken = 0;
let stopListeners = new Set();

// iOS-only settle cooldown after TTS ends so WebKit releases the audio session before mic capture.
let iosMicSettleUntil = 0;

// Client-side LRU cache storing { url, arrayBuffer, engine, cache } keyed by voice|speed|preferFast|text.
const clientAudioCache = new Map();
// Deduplicate concurrent fetches for the exact same phrase.
const inflightAudioMap = new Map();

function getOrCreateAudioContext() {
  if (audioCtx) return audioCtx;
  if (typeof window === "undefined") return null;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  try {
    audioCtx = new Ctx();
  } catch {
    audioCtx = null;
  }
  return audioCtx;
}

function getOrCreateSharedAudio() {
  if (!sharedAudio && typeof Audio !== "undefined") {
    sharedAudio = new Audio();
    sharedAudio.preload = "auto";
    sharedAudio.playsInline = true;
    sharedAudio.setAttribute?.("playsinline", "");
  }
  return sharedAudio;
}

function markIosTtsSettling() {
  if (isIOS) {
    iosMicSettleUntil = Math.max(iosMicSettleUntil, Date.now() + IOS_TTS_SETTLE_MS);
  }
}

function playSilentBufferToPrime(ctx) {
  try {
    const buffer = ctx.createBuffer(1, 1, 22050);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    source.onended = () => {
      try {
        source.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
    };
    source.start(0);
  } catch {
    // Ignore priming failures on restricted contexts.
  }
}

/**
 * Unlock/resume the shared AudioContext (and fallback <audio> element on non-iOS)
 * inside a user gesture so async AI replies play immediately on iOS, Android, and Windows.
 */
export async function unlockAudioPlayback() {
  const ctx = getOrCreateAudioContext();
  if (ctx) {
    try {
      if (ctx.state === "suspended") {
        await ctx.resume();
      }
      if (!sharedAudioUnlocked && ctx.state === "running") {
        playSilentBufferToPrime(ctx);
        sharedAudioUnlocked = true;
      }
    } catch {
      // Non-fatal; fallback path handles restricted playback.
    }
  }

  // Keep fallback <audio> primed on Android/Windows; skip on iOS to avoid contending with SpeechRecognition.
  if (isIOS || sharedAudioUnlocked) return;
  const audio = getOrCreateSharedAudio();
  if (!audio || speakingActive) return;
  try {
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

async function fetchAndCacheTts(text, voice, speed, preferFast, signal) {
  const key = makeClientCacheKey(text, voice, speed, preferFast);
  const cached = getCachedClientAudio(key);
  if (cached) {
    return { ...cached, fromClientCache: true };
  }
  const inflight = inflightAudioMap.get(key);
  if (inflight) {
    return inflight;
  }

  const req = fetchTtsAudio({ text, voice, speed, signal, preferFast })
    .then(async ({ blob, engine, cache }) => {
      const arrayBuffer = typeof blob.arrayBuffer === "function" ? await blob.arrayBuffer() : null;
      const url = typeof URL !== "undefined" && URL.createObjectURL ? URL.createObjectURL(blob) : "";
      const entry = { url, arrayBuffer, engine, cache };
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
 * Convert a Blob, ArrayBuffer, URL string, or base64 data URI into a fresh ArrayBuffer.
 */
async function resolveAudioArrayBuffer(source, signal) {
  if (!source) return null;
  if (source instanceof ArrayBuffer) {
    return source.slice(0);
  }
  if (typeof Blob !== "undefined" && source instanceof Blob) {
    return source.arrayBuffer();
  }
  if (typeof source === "string") {
    const res = await fetch(source, { signal });
    if (!res.ok) throw new Error(`Audio fetch failed (${res.status})`);
    return res.arrayBuffer();
  }
  return null;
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

function ensureMicButtonEnabled() {
  const micBtn = document.getElementById("micBtn");
  if (micBtn) {
    micBtn.disabled = false;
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
  // Always keep the microphone enabled and ready for the next turn on all platforms.
  ensureMicButtonEnabled();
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

function cleanupBufferSource() {
  if (!activeBufferSource) return;
  const src = activeBufferSource;
  activeBufferSource = null;
  try {
    src.onended = null;
    src.stop(0);
  } catch {
    // Ignore if already stopped or never started.
  }
  try {
    src.disconnect();
  } catch {
    // Ignore disconnect errors.
  }
}

export function stopSpeaking() {
  const wasSpeaking = speakingActive || Boolean(activeBufferSource);
  // Bump token so any in-flight async TTS/fallback resolves as stale and stays silent.
  speakingToken += 1;

  if (currentTtsAbort) {
    currentTtsAbort.abort();
    currentTtsAbort = null;
  }
  cleanupBufferSource();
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
  if (wasSpeaking) {
    markIosTtsSettling();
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
    markIosTtsSettling();
    ensureMicButtonEnabled();
    if (token === speakingToken) onEnd?.();
  };
  utter.onerror = () => {
    markIosTtsSettling();
    ensureMicButtonEnabled();
    if (token === speakingToken) onEnd?.();
  };
  window.speechSynthesis.speak(utter);
  return true;
}

/**
 * Primary TTS playback path via the shared Web Audio API AudioContext.
 * Copies the ArrayBuffer before decoding so cached buffers remain reusable.
 */
async function playViaWebAudio(sourceData, token, engineLabel, onStatus, signal) {
  const ctx = getOrCreateAudioContext();
  if (!ctx || token !== speakingToken) {
    throw new Error("Web Audio API unavailable");
  }

  try {
    if (ctx.state === "suspended") {
      await ctx.resume();
    }
    if (token !== speakingToken) return;

    const rawBuffer = await resolveAudioArrayBuffer(sourceData, signal);
    if (!rawBuffer || rawBuffer.byteLength === 0 || token !== speakingToken) {
      throw new Error("Empty audio buffer");
    }

    // Always decode a copy because decodeAudioData detaches its input ArrayBuffer.
    const decoded = await ctx.decodeAudioData(rawBuffer.slice(0));
    if (token !== speakingToken) return;

    cleanupBufferSource();
    const source = ctx.createBufferSource();
    source.buffer = decoded;
    source.connect(ctx.destination);
    activeBufferSource = source;

    source.onended = () => {
      try {
        source.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
      if (activeBufferSource === source) {
        activeBufferSource = null;
      }
      markIosTtsSettling();
      ensureMicButtonEnabled();
      if (token === speakingToken) {
        stopSpeaking();
        onStatus?.("ended", engineLabel);
      }
    };

    source.start(0);
    setStageLabel("Speaking Taiwan Mandarin…");
    onStatus?.("playing", engineLabel);
  } catch (err) {
    cleanupBufferSource();
    ensureMicButtonEnabled();
    if (token === speakingToken) {
      markIosTtsSettling();
    }
    throw err;
  }
}

/** Fallback HTMLAudioElement playback when Web Audio API is unavailable or fails to decode. */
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
      markIosTtsSettling();
      ensureMicButtonEnabled();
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
      markIosTtsSettling();
      ensureMicButtonEnabled();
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

  // 1. Instant playback from cached ArrayBuffer via Web Audio API (fallback to cached URL).
  if (cached?.arrayBuffer || cached?.url) {
    if (cached.arrayBuffer) {
      try {
        await playViaWebAudio(cached.arrayBuffer, myToken, cached.engine, onStatus);
        return;
      } catch {
        if (myToken !== speakingToken) return;
      }
    }
    if (cached.url) {
      try {
        await playOnSharedAudio(cached.url, myToken, cached.engine, onStatus);
        return;
      } catch {
        if (myToken !== speakingToken) return;
      }
    }
  }

  // 2. Fetch TTS audio and play via shared Web Audio API AudioContext (works reliably on iOS, Android, Windows).
  currentTtsAbort = new AbortController();
  const signal = currentTtsAbort.signal;

  try {
    const entry = await fetchAndCacheTts(cleaned, voice, speed, preferFast, signal);
    if (myToken !== speakingToken) return;
    currentTtsAbort = null;

    // Primary: Web Audio API decodeAudioData + AudioBufferSourceNode.
    if (entry.arrayBuffer || entry.url) {
      try {
        await playViaWebAudio(entry.arrayBuffer || entry.url, myToken, entry.engine, onStatus, signal);
        return;
      } catch {
        if (myToken !== speakingToken) return;
      }
    }

    // Fallback: standard HTMLAudioElement.
    if (entry.url) {
      await playOnSharedAudio(entry.url, myToken, entry.engine, onStatus);
      return;
    }

    throw new Error("No playable audio returned");
  } catch (err) {
    if (err?.name === "AbortError" || myToken !== speakingToken) {
      onStatus?.("stopped");
      return;
    }
    currentTtsAbort = null;

    // Secondary fallback for fast replies: direct streaming <audio> element (non-iOS preferred).
    if (preferFast && !isIOS) {
      try {
        const streamUrl = buildTtsStreamUrl({ text: cleaned, voice, speed });
        await playOnSharedAudio(streamUrl, myToken, "edge-tts", onStatus);
        return;
      } catch {
        if (myToken !== speakingToken) {
          onStatus?.("stopped");
          return;
        }
      }
    }

    // Final offline fallback: browser SpeechSynthesis (zh-TW).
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
  } finally {
    if (myToken === speakingToken && !activeBufferSource && !sharedAudio?.paused) {
      ensureMicButtonEnabled();
    } else if (myToken !== speakingToken) {
      ensureMicButtonEnabled();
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
 * Key multi-turn & Web Speech API safeguards:
 * - Creates a brand-new SpeechRecognition instance per turn (prevents stuck dead instances on iOS Safari / Android Chrome).
 * - Detaches event handlers on old instances so delayed ghost `onend`/`onerror` events cannot corrupt the next turn.
 * - Includes start/stop watchdog timers so the UI never freezes in "starting" or "stopping" if a mobile browser drops `onend`.
 * - Catches `InvalidStateError` on `start()` by resetting/aborting and retrying once cleanly after a short delay.
 * - Avoids disrupting audio sessions unnecessarily when TTS is already idle.
 * - Rebuilds transcripts across 0..event.results.length - 1 to avoid duplicate chunks on Android Chrome.
 * - Preserves `lastCombined` fallback text when mobile browsers end without marking the last chunk isFinal.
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
  let stopTimer = null;
  let startTimer = null;
  let retryTimer = null;
  let hangTimer = null;

  function clearTimers() {
    if (stopTimer) {
      clearTimeout(stopTimer);
      stopTimer = null;
    }
    if (startTimer) {
      clearTimeout(startTimer);
      startTimer = null;
    }
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    if (hangTimer) {
      clearTimeout(hangTimer);
      hangTimer = null;
    }
  }

  function resetIosHangWatchdog(mySessionId) {
    if (!isIOS) return;
    if (hangTimer) clearTimeout(hangTimer);
    // Recover gracefully if iOS WebKit hangs silently with no onresult/onerror/onend.
    hangTimer = setTimeout(() => {
      if (mySessionId === sessionId && state === "listening") {
        if (!lastCombined && !finalBuffer) {
          pendingError = "Microphone timed out. Please tap the mic and try again.";
        }
        finalizeTurn(mySessionId, { force: true });
      }
    }, 15000);
  }

  function detachAndDispose(rec, shouldAbort = false) {
    if (!rec) return;
    try {
      rec.onstart = null;
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
    } catch {
      // Ignore handler cleanup errors.
    }
    if (shouldAbort) {
      try {
        rec.abort();
      } catch {
        // Ignore if already stopped or dead.
      }
    }
  }

  function emitState(nextState) {
    state = nextState;
    const active = nextState === "starting" || nextState === "listening";
    onStateChange?.(active, nextState);
  }

  function finalizeTurn(mySessionId, { force = false } = {}) {
    if (mySessionId !== sessionId) return;
    clearTimers();
    const prevRec = recognition;
    recognition = null;
    if (force && prevRec) {
      detachAndDispose(prevRec, true);
    } else if (prevRec) {
      detachAndDispose(prevRec, false);
    }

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
  }

  function createSessionRecognition(mySessionId) {
    const rec = new SpeechRec();
    rec.lang = "zh-TW";
    rec.continuous = false;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    rec.onstart = () => {
      if (mySessionId !== sessionId) return;
      if (startTimer) {
        clearTimeout(startTimer);
        startTimer = null;
      }
      emitState("listening");
      resetIosHangWatchdog(mySessionId);
    };

    rec.onresult = (event) => {
      if (mySessionId !== sessionId || cancelled) return;
      resetIosHangWatchdog(mySessionId);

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
      finalizeTurn(mySessionId);
    };

    return rec;
  }

  function launchAttempt(mySessionId, allowRetry) {
    if (mySessionId !== sessionId || cancelled) return;

    const rec = createSessionRecognition(mySessionId);
    recognition = rec;

    // Watchdog: recover if a mobile browser silently swallows onstart/onerror/onend.
    startTimer = setTimeout(() => {
      if (mySessionId !== sessionId || state !== "starting") return;
      pendingError = "Microphone took too long to open. Please tap the mic to try again.";
      finalizeTurn(mySessionId, { force: true });
    }, 3500);

    try {
      rec.start();
    } catch (err) {
      if (startTimer) {
        clearTimeout(startTimer);
        startTimer = null;
      }
      detachAndDispose(rec, true);
      recognition = null;

      const isBusy = err?.name === "InvalidStateError" || /already started|state/i.test(String(err?.message || ""));
      if (allowRetry && isBusy) {
        // Allow the OS/browser audio capture pipeline a brief moment to release the previous session.
        retryTimer = setTimeout(() => {
          retryTimer = null;
          launchAttempt(mySessionId, false);
        }, 250);
        return;
      }

      const preserved = baseText;
      cancelled = false;
      pendingError = null;
      finalBuffer = "";
      lastCombined = "";
      baseText = "";
      emitState("idle");
      onError?.("Microphone is resetting. Please tap the mic again.", preserved);
    }
  }

  function start(existingText = "") {
    if (!supported) {
      onError?.("Your browser does not support voice input. Try Chrome, Edge, or Safari, or type below.", existingText);
      return;
    }
    if (state === "starting" || state === "listening") {
      return;
    }

    // Cleanly dispose any leftover instance or pending timers before beginning a new turn.
    clearTimers();
    if (recognition) {
      detachAndDispose(recognition, true);
      recognition = null;
    }

    // Only interrupt TTS/speechSynthesis when actively playing to avoid needless audio-session resets.
    const synthSpeaking = Boolean("speechSynthesis" in window && (window.speechSynthesis.speaking || window.speechSynthesis.pending));
    if (speakingActive || synthSpeaking) {
      stopSpeaking();
    }

    sessionId += 1;
    const mySessionId = sessionId;
    baseText = String(existingText || "").trim();
    finalBuffer = "";
    lastCombined = "";
    cancelled = false;
    pendingError = null;

    emitState("starting");
    // On iOS only, honor the brief settle delay (~280ms) after TTS ends so WebKit finishes
    // releasing its playback audio session before opening microphone capture.
    const settleWait = isIOS ? Math.max(0, iosMicSettleUntil - Date.now()) : 0;
    if (settleWait > 0) {
      retryTimer = setTimeout(() => {
        retryTimer = null;
        launchAttempt(mySessionId, true);
      }, settleWait);
    } else {
      launchAttempt(mySessionId, true);
    }
  }

  /** Stop recording gracefully while keeping any recognized transcript. */
  function stop() {
    if (state === "idle" || state === "stopping") return;
    const mySessionId = sessionId;
    if (!recognition) {
      finalizeTurn(mySessionId, { force: true });
      return;
    }

    if (startTimer) {
      clearTimeout(startTimer);
      startTimer = null;
    }
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
      finalizeTurn(mySessionId, { force: true });
      return;
    }

    emitState("stopping");

    // Watchdog: mobile browsers sometimes drop `onend` after turn 1 — never leave UI stuck in "stopping".
    stopTimer = setTimeout(() => {
      if (mySessionId === sessionId && state === "stopping") {
        finalizeTurn(mySessionId, { force: true });
      }
    }, 900);

    try {
      recognition.stop();
    } catch {
      finalizeTurn(mySessionId, { force: true });
    }
  }

  /** Immediately abort active recording and discard any in-progress turn transcript. */
  function cancel() {
    clearTimers();
    cancelled = true;
    pendingError = null;
    finalBuffer = "";
    lastCombined = "";
    baseText = "";
    sessionId += 1;

    if (recognition) {
      const rec = recognition;
      recognition = null;
      detachAndDispose(rec, true);
    }
    cancelled = false;
    if (state !== "idle") {
      emitState("idle");
    }
  }

  function toggle(existingText = "") {
    if (state === "starting" || state === "listening") {
      stop();
    } else if (state === "stopping") {
      // Force-reset a sluggish stopping state so a follow-up tap always recovers cleanly.
      finalizeTurn(sessionId, { force: true });
      start(existingText);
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
    reset: cancel,
    toggle,
  };
}
