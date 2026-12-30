/**
 * Taiwan Mandarin speech synthesis (neural edge-tts + browser fallback)
 * and Web Speech API microphone recognition (zh-TW).
 */

import { fetchTtsAudio } from "./api.js?v=20261234";

let currentAudio = null;
let currentAudioUrl = null;
let currentTtsAbort = null;
let activeTargetEl = null;
let speakingActive = false;
let speakingToken = 0;
let stopListeners = new Set();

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
  setSpeakingControlsState(false, "Stop Speaking");
}

export function isAiSpeaking() {
  return speakingActive;
}

export function stopSpeaking() {
  // Bump token so any in-flight async TTS/fallback resolves as stale and stays silent.
  speakingToken += 1;

  if (currentTtsAbort) {
    currentTtsAbort.abort();
    currentTtsAbort = null;
  }
  if (currentAudio) {
    try {
      currentAudio.onended = null;
      currentAudio.onerror = null;
      currentAudio.pause();
      currentAudio.currentTime = 0;
    } catch {
      // Ignore media element reset errors.
    }
    currentAudio = null;
  }
  if (currentAudioUrl) {
    URL.revokeObjectURL(currentAudioUrl);
    currentAudioUrl = null;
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

export async function speakTaiwanMandarin({
  text,
  voice = "zh-TW-HsiaoChenNeural",
  speed = "normal",
  highlightEl = null,
  showStage = true,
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
  setSpeakingControlsState(true, "Stop Speaking");
  onStatus?.("loading");

  currentTtsAbort = new AbortController();
  const signal = currentTtsAbort.signal;

  try {
    const { blob, engine } = await fetchTtsAudio({ text: cleaned, voice, speed, signal });
    if (myToken !== speakingToken) return;

    currentTtsAbort = null;
    currentAudioUrl = URL.createObjectURL(blob);
    currentAudio = new Audio(currentAudioUrl);
    currentAudio.onended = () => {
      if (myToken === speakingToken) {
        stopSpeaking();
        onStatus?.("ended", engine);
      }
    };
    currentAudio.onerror = () => {
      if (myToken === speakingToken) {
        stopSpeaking();
        onStatus?.("error", engine);
      }
    };
    await currentAudio.play();
    if (myToken === speakingToken) {
      onStatus?.("playing", engine);
    }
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
