/**
 * Taiwan Mandarin speech synthesis (neural edge-tts + browser fallback)
 * and Web Speech API microphone recognition (zh-TW).
 */

import { fetchTtsAudio } from "./api.js?v=20261231";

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
 * Create a push/toggle microphone recognizer locked to Taiwan Mandarin (zh-TW).
 */
export function createSpeechRecognizer({ onInterim, onFinal, onError, onStateChange }) {
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  const supported = Boolean(SpeechRec);
  let recognition = null;
  let isListening = false;
  let finalBuffer = "";
  let cancelled = false;

  function init() {
    if (!supported) return null;
    const rec = new SpeechRec();
    rec.lang = "zh-TW";
    rec.continuous = false;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    rec.onstart = () => {
      isListening = true;
      cancelled = false;
      finalBuffer = "";
      onStateChange?.(true);
    };

    rec.onresult = (event) => {
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const transcript = event.results[i][0].transcript;
        if (event.results[i].isFinal) {
          finalBuffer += transcript;
        } else {
          interim += transcript;
        }
      }
      onInterim?.((finalBuffer + interim).trim());
    };

    rec.onerror = (event) => {
      const code = event.error;
      if (code === "no-speech") {
        onError?.("No speech detected. Try speaking a bit closer to the mic.");
      } else if (code === "not-allowed" || code === "service-not-allowed") {
        onError?.("Microphone access was denied. Enable mic permission in your browser settings.");
      } else if (code !== "aborted") {
        onError?.(`Speech recognition error: ${code}`);
      }
    };

    rec.onend = () => {
      const text = cancelled ? "" : finalBuffer.trim();
      isListening = false;
      cancelled = false;
      finalBuffer = "";
      onStateChange?.(false);
      if (text) {
        onFinal?.(text);
      }
    };

    return rec;
  }

  function start() {
    if (!supported) {
      onError?.("Your browser does not support voice input. Try Chrome or Edge, or type below.");
      return;
    }
    stopSpeaking();
    if (!recognition) recognition = init();
    try {
      recognition.start();
    } catch {
      // Restart cleanly if browser says recognition was already active.
      recognition.stop();
    }
  }

  function stop() {
    if (recognition && isListening) {
      recognition.stop();
    }
  }

  /** Immediately abort active recording and discard any partial transcript. */
  function cancel() {
    cancelled = true;
    finalBuffer = "";
    if (recognition) {
      try {
        recognition.abort();
      } catch {
        // Ignore if already idle.
      }
    }
    if (isListening) {
      isListening = false;
      onStateChange?.(false);
    }
  }

  function toggle() {
    if (isListening) {
      stop();
    } else {
      start();
    }
  }

  return {
    supported,
    isListening: () => isListening,
    start,
    stop,
    cancel,
    toggle,
  };
}
