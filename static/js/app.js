/**
 * TaiTalk — Main application controller.
 * Coordinates file/camera analysis, Taiwan Mandarin display toggles,
 * AI conversation partner, voice input/output, and daily sentence generator.
 */

import {
  analyzeDocument,
  fetchConfig,
  fetchSample,
  generateMoreSentences,
  getStoredApiKey,
  getStoredModel,
  resetUsageCounter,
  saveSettings,
  sendChatTurn,
  sendContactMessage,
  setStoredApiKey,
  setStoredModel,
} from "./api.js?v=20261237";
import { createCaptureController } from "./capture.js?v=20261237";
import {
  deleteCurrentUserAccount,
  deleteHistoryItem,
  fetchUserHistory,
  getCurrentUser,
  getIdToken,
  getUserAuthProviders,
  initFirebase,
  isFirebaseConfigured,
  onAuthChange,
  saveUploadToHistory,
  signInWithEmail,
  signInWithGoogle,
  signOutUser,
  signUpWithEmail,
  updateHistorySentences,
  waitForAuthReady,
} from "./firebase_service.js?v=20261237";
import {
  createSpeechRecognizer,
  isAiSpeaking,
  onSpeechStop,
  preloadTtsAudio,
  setActiveHighlightEl,
  speakTaiwanMandarin,
  stopSpeaking,
  unlockAudioPlayback,
} from "./speech.js?v=20261237";
import { createDisplayController } from "./toggles.js?v=20261237";

const VOICE_PREVIEW_TEXT = "哈囉！你好，我是你的台灣華語練習夥伴，今天想聊什麼呢？";
const FAREWELL_MESSAGE = {
  traditional: "謝謝你跟我聊天！期待下次再一起練習喔，掰掰！",
  pinyin: "Xièxie nǐ gēn wǒ liáotiān! Qídài xià cì zài yìqǐ liànxí o, bāibāi!",
  english: "Thank you for chatting with me! Looking forward to practicing together again next time, bye-bye!",
};
const GUEST_SESSION_KEY = "taitalk.guestAccepted";

const SAMPLE_ICONS = {
  utensils: "🍜",
  cup: "🧋",
  train: "🚇",
  store: "🏪",
  pdf: "📄",
  image: "📷",
};

const LEVEL_HINTS = {
  Easy: "Easy: Strictly uses vocabulary and content found directly in your file or photo.",
  Medium: "Medium: Combines your file's content with new everyday Taiwan Mandarin vocabulary.",
  Difficult: "Difficult: Completely new, more complex everyday expressions inspired by the file's topic.",
};

const LEVEL_MAP = {
  easy: "Easy",
  beginner: "Easy",
  medium: "Medium",
  everyday: "Medium",
  difficult: "Difficult",
  hard: "Difficult",
  local: "Difficult",
};

function normalizeLevel(level) {
  return LEVEL_MAP[(level || "").trim().toLowerCase()] || "Medium";
}

function sentenceKey(text) {
  return String(text || "")
    .replace(/[\s，。？！、；：「」『』,.?!;:'"()（）—…]+/g, "")
    .toLowerCase();
}

const state = {
  config: null,
  usage: null,
  session: null,
  activeHistoryId: null,
  sourceThumbUrl: null,
  messages: [],
  sentences: [],
  practicedIds: new Set(),
  newSentenceIds: new Set(),
  peekedMessages: new Set(),
  peekedSentences: new Set(),
  levelFilter: "All",
  focusMode: true,
  authMode: "signin",
  historyItems: [],
  isSending: false,
  isGeneratingMore: false,
  isOwner: false,
  chatAbortController: null,
  lastAiText: "",
};

// ---------------- Toast & Loading Helpers ----------------
function showToast(message, type = "info") {
  const container = document.getElementById("toastContainer");
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 3600);
}

function setLoading(active, title = "Analyzing your material…", subtitle = "Extracting context and crafting natural Taiwan Mandarin dialogue.") {
  const overlay = document.getElementById("loadingOverlay");
  document.getElementById("loadingTitle").textContent = title;
  document.getElementById("loadingSubtitle").textContent = subtitle;
  overlay.classList.toggle("hidden", !active);
}

// ---------------- Display Toggles ----------------
const display = createDisplayController({
  onChange: () => {
    // Re-render both chat and daily sentences instantly while AI may be speaking!
    renderChatMessages();
    renderSentences();
    updateSpeakingStageHint();
  },
});

function updateSpeakingStageHint() {
  const hint = document.getElementById("speakingStageHint");
  if (!hint) return;
  if (display.isAudioOnly()) {
    hint.textContent = "Audio-only listening mode active — tap Peek on any card to check your comprehension";
  } else {
    hint.textContent = "Toggle Traditional, Pinyin, English, or Audio Only anytime";
  }
}

// ---------------- Speech Recognition (Mobile & Desktop Reliable) ----------------
function setTranscriptBar({ visible, mode = "listening", statusLabel = "", text = "", showClear = false }) {
  const bar = document.getElementById("interimTranscript");
  const statusEl = document.getElementById("interimStatusLabel");
  const txtEl = document.getElementById("interimText");
  const clearBtn = document.getElementById("clearTranscriptBtn");
  const sendBtn = document.getElementById("sendChatBtn");

  if (!bar) return;
  bar.classList.toggle("hidden", !visible);
  bar.classList.toggle("ready", mode === "ready");
  if (statusEl && statusLabel) statusEl.textContent = statusLabel;
  if (txtEl) txtEl.textContent = text;
  clearBtn?.classList.toggle("hidden", !showClear);
  sendBtn?.classList.toggle("send-ready", visible && mode === "ready");
}

function updateMicButtonUI(recState) {
  const micBtn = document.getElementById("micBtn");
  const micLabel = document.getElementById("micBtnLabel");
  if (!micBtn) return;

  // Keep the mic button clickable across turns so users can always recover or interrupt.
  micBtn.disabled = false;
  const isActive = recState === "starting" || recState === "listening";
  const isStopping = recState === "stopping";
  micBtn.classList.toggle("recording", isActive);
  micBtn.classList.toggle("stopping", isStopping);

  if (recState === "listening") {
    micBtn.setAttribute("aria-label", "Stop recording");
    if (micLabel) micLabel.textContent = "Stop";
  } else if (recState === "starting") {
    micBtn.setAttribute("aria-label", "Starting microphone");
    if (micLabel) micLabel.textContent = "…";
  } else if (recState === "stopping") {
    micBtn.setAttribute("aria-label", "Finishing transcript");
    if (micLabel) micLabel.textContent = "…";
  } else {
    micBtn.setAttribute("aria-label", "Speak using microphone");
    if (micLabel) micLabel.textContent = "Mic";
  }
}

const recognizer = createSpeechRecognizer({
  onInterim: (text) => {
    const input = document.getElementById("chatInput");
    if (input && text) {
      input.value = text;
    }
    setTranscriptBar({
      visible: true,
      mode: "listening",
      statusLabel: "Listening… tap Stop when finished",
      text: text || "Speak in Taiwan Mandarin…",
      showClear: false,
    });
  },
  onPaused: (text, hadNewSpeech) => {
    const input = document.getElementById("chatInput");
    const finalValue = (text || input?.value || "").trim();
    if (input && finalValue) {
      input.value = finalValue;
    }
    if (finalValue) {
      setTranscriptBar({
        visible: true,
        mode: "ready",
        statusLabel: hadNewSpeech ? "Paused · Ready to send" : "Ready to send",
        text: "Review or edit your message above, then tap Send (or tap Mic to keep adding).",
        showClear: true,
      });
    } else {
      setTranscriptBar({ visible: false });
    }
  },
  onError: (msg, preservedText) => {
    const input = document.getElementById("chatInput");
    if (input && preservedText) {
      input.value = preservedText;
    }
    showToast(msg, "error");
  },
  onStateChange: (_listening, recState) => {
    updateMicButtonUI(recState);
    if (recState === "starting" || recState === "listening") {
      const current = document.getElementById("chatInput")?.value.trim() || "";
      setTranscriptBar({
        visible: true,
        mode: "listening",
        statusLabel: recState === "starting" ? "Opening microphone…" : "Listening… tap Stop when finished",
        text: current || "Speak in Taiwan Mandarin…",
        showClear: false,
      });
    } else if (recState === "stopping") {
      setTranscriptBar({
        visible: true,
        mode: "listening",
        statusLabel: "Finishing transcript…",
        text: document.getElementById("chatInput")?.value.trim() || "Saving what you said…",
        showClear: false,
      });
    }
  },
});

// ---------------- Capture Controller ----------------
const capture = createCaptureController({
  onAnalyze: async (file, thumbUrl) => {
    await runFileAnalysis(file, thumbUrl);
  },
  onToast: showToast,
});

/** Keep only Chinese characters (and digits/ASCII letters if part of a term) — strips punctuation, pinyin marks, markdown, and emojis. */
function cleanWordForTts(raw) {
  return String(raw || "")
    .replace(/[*_`~#>]+/g, "")
    .replace(/[\s，。？！、；：「」『』（）(),.?!;:'"…—\-·]+/g, "")
    .trim();
}

const zhSegmenter =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter("zh-TW", { granularity: "word" })
    : null;

/** Render Traditional Chinese text with individually clickable auto-speak words. */
function appendClickableMandarin(targetEl, text) {
  const source = String(text || "");
  if (!source) return;

  const segments = zhSegmenter
    ? Array.from(zhSegmenter.segment(source), (s) => s.segment)
    : source.match(/[\u4e00-\u9fff]+|[^\u4e00-\u9fff]+/g) || [source];

  for (const seg of segments) {
    const hasCjk = /[\u4e00-\u9fff]/.test(seg);
    if (!hasCjk) {
      targetEl.appendChild(document.createTextNode(seg));
      continue;
    }
    const cleanWord = cleanWordForTts(seg);
    if (!cleanWord) {
      targetEl.appendChild(document.createTextNode(seg));
      continue;
    }
    const span = document.createElement("span");
    span.className = "zh-word";
    span.textContent = seg;
    span.title = `Tap to hear "${cleanWord}"`;
    span.addEventListener("click", (e) => {
      e.stopPropagation();
      speakTaiwanMandarin({
        text: cleanWord,
        voice: getSelectedVoice(),
        speed: getSelectedSpeed(),
        highlightEl: span,
        showStage: false,
      });
    });
    targetEl.appendChild(span);
  }
}

// ---------------- Helper: Render Multilingual Block ----------------
function buildTextLayers({ item, peeked, includeNote = false }) {
  const wrapper = document.createElement("div");
  const audioOnly = display.isAudioOnly() && !peeked;

  if (audioOnly) {
    const box = document.createElement("div");
    box.className = "audio-only-box";
    const pill = document.createElement("span");
    pill.className = "audio-only-pill";
    pill.innerHTML = "🎧 Audio-Only Listening Mode";
    const sub = document.createElement("span");
    sub.textContent = "Listen carefully, or click Peek to reveal text.";
    box.append(pill, sub);
    wrapper.appendChild(box);
    return wrapper;
  }

  const showTrad = peeked || display.isVisible("traditional");
  const showPy = peeked || display.isVisible("pinyin");
  const showEn = peeked || display.isVisible("english");

  if (showTrad && item.traditional) {
    const p = document.createElement("p");
    p.className = "zh-text";
    appendClickableMandarin(p, item.traditional);
    wrapper.appendChild(p);
  }
  if (showPy && item.pinyin) {
    const p = document.createElement("p");
    p.className = "py-text";
    p.textContent = item.pinyin;
    wrapper.appendChild(p);
  }
  if (showEn && item.english) {
    const p = document.createElement("p");
    p.className = "en-text";
    p.textContent = item.english;
    wrapper.appendChild(p);
  }
  if (includeNote && item.note && (peeked || showEn)) {
    const note = document.createElement("p");
    note.className = "sentence-note";
    note.textContent = item.note;
    wrapper.appendChild(note);
  }
  return wrapper;
}

function getSelectedVoice() {
  return document.getElementById("voiceSelect")?.value || "zh-TW-HsiaoChenNeural";
}

function getSelectedSpeed() {
  return document.getElementById("speedSelect")?.value || "normal";
}

// ---------------- Home Samples ----------------
function renderSamples(samples) {
  const grid = document.getElementById("samplesGrid");
  grid.innerHTML = "";
  for (const s of samples || []) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "sample-card";
    card.innerHTML = `
      <div class="sample-top">
        <span class="sample-icon">${SAMPLE_ICONS[s.icon] || "🇹🇼"}</span>
        <span class="sample-tag">${escapeHtml(s.tag)}</span>
      </div>
      <h3 class="sample-title">${escapeHtml(s.title)}</h3>
      <p class="sample-desc">${escapeHtml(s.short_desc)}</p>
    `;
    card.addEventListener("click", () => loadSample(s.id, s.icon));
    grid.appendChild(card);
  }
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// ---------------- Views & Session Loading ----------------
function showHomeView({ updateUrl = true } = {}) {
  endConversationActivity({ silent: true });
  capture.reset();
  document.getElementById("studioView").classList.add("hidden");
  document.getElementById("authView").classList.add("hidden");
  document.getElementById("homeView").classList.remove("hidden");
  document.getElementById("newMaterialBtn").classList.add("hidden");
  if (updateUrl && window.location.pathname !== "/") {
    history.pushState({}, "", "/");
  }
  window.scrollTo({ top: 0, behavior: "auto" });
}

function showStudioView({ updateUrl = true } = {}) {
  capture.stopCamera();
  document.getElementById("homeView").classList.add("hidden");
  document.getElementById("authView").classList.add("hidden");
  document.getElementById("studioView").classList.remove("hidden");
  document.getElementById("newMaterialBtn").classList.remove("hidden");
  if (updateUrl && window.location.pathname !== "/") {
    history.pushState({}, "", "/");
  }
  window.scrollTo({ top: 0, behavior: "auto" });
}

let isPlayingFarewell = false;
let startingFarewell = false;

function resetEndButtonLabel() {
  const endBtn = document.getElementById("endStopBtn");
  const span = endBtn?.querySelector("span");
  if (span) span.textContent = "End";
  endBtn?.classList.remove("is-active");
  endBtn?.setAttribute("title", "Stop active audio/mic/AI request and say goodbye (Esc)");
}

function finalizeIdleState() {
  isPlayingFarewell = false;
  state.isSending = false;
  const sendBtn = document.getElementById("sendChatBtn");
  if (sendBtn) {
    sendBtn.disabled = false;
    sendBtn.textContent = "Send";
  }
  const micBtn = document.getElementById("micBtn");
  if (micBtn) {
    micBtn.disabled = false;
    updateMicButtonUI("idle");
  }
  setTranscriptBar({ visible: false });
  resetEndButtonLabel();
}

/**
 * Immediately abort pending AI requests, stop active mic recording, and halt current audio.
 * When triggered by the user clicking End/Stop (playFarewell: true), speaks a warm Taiwanese
 * Mandarin farewell first and resets to idle when it finishes — or cuts it short immediately
 * if clicked a second time.
 */
function endConversationActivity({ silent = false, playFarewell = false } = {}) {
  // Second click while farewell is playing: cut it short immediately and reset to idle.
  if (isPlayingFarewell) {
    isPlayingFarewell = false;
    stopSpeaking();
    finalizeIdleState();
    if (!silent) {
      showToast("Stopped and reset to idle.");
    }
    return;
  }

  // 1. Immediately cancel active AI request, mic recording, and current TTS audio.
  if (state.chatAbortController) {
    try {
      state.chatAbortController.abort();
    } catch {
      // Ignore abort errors.
    }
    state.chatAbortController = null;
  }

  recognizer.cancel();
  stopSpeaking();
  finalizeIdleState();

  if (!playFarewell) {
    return;
  }

  // 2. Display farewell bubble in chat (Traditional Chinese, Pinyin, English)
  //    and speak ONLY the Mandarin characters — zero pinyin, English, or instructions.
  const farewellMsg = {
    id: `msg-${Date.now()}-farewell`,
    role: "assistant",
    traditional: FAREWELL_MESSAGE.traditional,
    pinyin: FAREWELL_MESSAGE.pinyin,
    english: FAREWELL_MESSAGE.english,
    coaching_tip: "",
  };
  let farewellBubble = null;
  if (state.session) {
    state.messages.push(farewellMsg);
    state.lastAiText = farewellMsg.traditional;
    renderChatMessages();
    const bubbles = document.querySelectorAll("#chatMessages .msg.assistant .msg-bubble");
    farewellBubble = bubbles[bubbles.length - 1] || null;
  }

  startingFarewell = true;
  isPlayingFarewell = true;
  const endBtn = document.getElementById("endStopBtn");
  const endSpan = endBtn?.querySelector("span");
  if (endSpan) endSpan.textContent = "Stop";
  endBtn?.classList.add("is-active");
  endBtn?.setAttribute("title", "Click again to skip farewell and reset immediately");

  if (!silent) {
    showToast("掰掰！Thank you for chatting!");
  }

  speakTaiwanMandarin({
    text: FAREWELL_MESSAGE.traditional,
    voice: getSelectedVoice(),
    speed: getSelectedSpeed(),
    highlightEl: farewellBubble,
    showStage: true,
    onStatus: (st) => {
      if (st === "loading" || st === "playing") {
        startingFarewell = false;
        isPlayingFarewell = true;
        if (endSpan) endSpan.textContent = "Stop";
        endBtn?.classList.add("is-active");
      } else if (st === "ended" || st === "stopped" || st === "unavailable" || st === "error") {
        startingFarewell = false;
        finalizeIdleState();
      }
    },
  });
  startingFarewell = false;
}

async function runFileAnalysis(file, thumbUrl) {
  setLoading(true, "Analyzing your material…", "Reading content and crafting everyday Taiwan Mandarin phrases.");
  try {
    const data = await analyzeDocument(file);
    if (data.usage) {
      renderUsage(data.usage, { rateLimited: Boolean(data.rate_limited) });
    }
    const isImage = file.type.startsWith("image/") || /\.(jpg|jpeg|png)$/i.test(file.name);
    state.activeHistoryId = null;
    openSession(data, isImage ? thumbUrl : null, isImage ? "image" : "pdf");

    // Persist upload & generated sentences to Firebase when signed in.
    if (getCurrentUser()) {
      saveUploadToHistory({
        file,
        sessionData: data,
        sentences: state.sentences,
      })
        .then((historyId) => {
          if (historyId) {
            state.activeHistoryId = historyId;
          }
        })
        .catch((err) => console.warn("Could not save upload to history:", err));
    }

    if (data.rate_limited) {
      showToast(data.warning || "Gemini API rate limit reached (HTTP 429).", "error");
    } else if (data.warning) {
      showToast(data.warning, "error");
    } else if (data.info_note) {
      showToast(data.info_note);
    } else {
      showToast("Practice session ready!", "success");
    }
  } catch (err) {
    showToast(err.message || "Failed to analyze file.", "error");
  } finally {
    setLoading(false);
  }
}

async function loadSample(sampleId, iconKey) {
  setLoading(true, "Loading Taiwan scenario…", "Preparing your AI partner and daily conversation pack.");
  try {
    const data = await fetchSample(sampleId);
    state.activeHistoryId = null;
    openSession(data, null, iconKey || "utensils");
  } catch (err) {
    showToast(err.message || "Could not load sample.", "error");
  } finally {
    setLoading(false);
  }
}

function openSession(data, thumbUrl, iconKey) {
  state.session = data;
  state.sourceThumbUrl = thumbUrl;
  state.practicedIds = new Set();
  state.newSentenceIds = new Set();
  state.peekedMessages = new Set();
  state.peekedSentences = new Set();
  state.levelFilter = "All";
  state.sentences = (data.sentences || []).map((s, idx) => ({
    ...s,
    level: normalizeLevel(s.level),
    id: `sent-${Date.now()}-${idx}`,
  }));
  hideGenerateError();

  // Reset filter chips
  document.querySelectorAll(".filter-chips .chip").forEach((chip) => {
    chip.classList.toggle("active", chip.dataset.level === "All");
  });

  // Notice banner for offline mode
  const notice = document.getElementById("studioNotice");
  const noticeText = document.getElementById("studioNoticeText");
  if (data.warning) {
    noticeText.textContent = data.warning;
    notice.classList.remove("hidden");
  } else if (data.mode === "offline") {
    noticeText.textContent =
      "Running in Offline Fallback Mode. Add a Gemini API key in Settings for full AI image/PDF reading and dynamic roleplay.";
    notice.classList.remove("hidden");
  } else {
    notice.classList.add("hidden");
  }

  // Context card
  const thumb = document.getElementById("contextThumbImg");
  const iconBadge = document.getElementById("contextIconBadge");
  if (thumbUrl) {
    thumb.src = thumbUrl;
    thumb.classList.remove("hidden");
    iconBadge.classList.add("hidden");
  } else {
    thumb.classList.add("hidden");
    iconBadge.textContent = SAMPLE_ICONS[iconKey] || "🇹🇼";
    iconBadge.classList.remove("hidden");
  }

  document.getElementById("contextSourceBadge").textContent = data.source_label || "Practice Session";
  document.getElementById("contextModeBadge").textContent =
    data.mode === "gemini"
      ? `AI · ${data.model || "Gemini"}`
      : data.mode === "sample"
        ? "Curated Taiwan Scenario"
        : "Offline Fallback";
  document.getElementById("contextTitle").textContent = data.scene_title || "Taiwan Mandarin Practice";
  document.getElementById("contextSummary").textContent = data.scene_summary || "";
  document.getElementById("extractedPreviewText").textContent =
    data.extracted_preview || "No additional text extracted.";

  // Key vocabulary strip
  renderVocabStrip(data.key_vocabulary || []);

  // Partner info
  const pName = data.partner_name || "Xiao-Yu (小宇)";
  document.getElementById("partnerName").textContent = pName;
  document.getElementById("partnerRole").textContent = data.partner_role || "Taiwan Mandarin partner";
  const cjkMatch = pName.match(/[\u4e00-\u9fff]/);
  document.getElementById("partnerAvatar").textContent = cjkMatch ? cjkMatch[0] : "台";

  // Seed opening AI message
  const opening = data.opening_turn || {
    traditional: "哈囉！我們來練習台灣華語吧！",
    pinyin: "Hāluō! Wǒmen lái liànxí Táiwān Huáyǔ ba!",
    english: "Hi! Let's practice Taiwan Mandarin!",
    coaching_tip: "",
  };
  state.messages = [
    {
      id: `msg-${Date.now()}`,
      role: "assistant",
      traditional: opening.traditional,
      pinyin: opening.pinyin,
      english: opening.english,
      coaching_tip: opening.coaching_tip || "",
    },
  ];
  state.lastAiText = opening.traditional;

  showStudioView();
  renderChatMessages();
  renderSentences();
  updateSpeakingStageHint();

  if (display.getPrefs().autoSpeak) {
    setTimeout(() => {
      const firstBubble = document.querySelector("#chatMessages .msg.assistant .msg-bubble");
      speakTaiwanMandarin({
        text: opening.traditional,
        voice: getSelectedVoice(),
        speed: getSelectedSpeed(),
        highlightEl: firstBubble,
      });
    }, 260);
  }
}

function renderVocabStrip(items) {
  const strip = document.getElementById("vocabStrip");
  strip.innerHTML = "";
  for (const v of items) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "vocab-chip";
    btn.title = `Tap to hear "${v.traditional}"`;
    btn.innerHTML = `
      <span class="zh">${escapeHtml(v.traditional)}</span>
      <span class="py">${escapeHtml(v.pinyin)}</span>
      <span class="en">${escapeHtml(v.english)}</span>
    `;
    btn.addEventListener("click", () => {
      const exactWord = cleanWordForTts(v.traditional);
      if (!exactWord) return;
      speakTaiwanMandarin({
        text: exactWord,
        voice: getSelectedVoice(),
        speed: getSelectedSpeed(),
        highlightEl: btn,
        showStage: false,
      });
    });
    strip.appendChild(btn);
  }
}

// ---------------- Chat Rendering & Actions ----------------
function renderChatMessages() {
  const container = document.getElementById("chatMessages");
  container.innerHTML = "";

  for (const msg of state.messages) {
    const row = document.createElement("div");
    row.className = `msg ${msg.role}`;

    const bubble = document.createElement("div");
    bubble.className = "msg-bubble";

    if (msg.role === "user") {
      const p = document.createElement("p");
      p.className = "zh-text";
      p.textContent = msg.traditional;
      bubble.appendChild(p);
      row.appendChild(bubble);
    } else {
      const isPeeked = state.peekedMessages.has(msg.id);
      bubble.appendChild(buildTextLayers({ item: msg, peeked: isPeeked }));

      const actions = document.createElement("div");
      actions.className = "msg-actions";

      const listenBtn = document.createElement("button");
      listenBtn.type = "button";
      listenBtn.className = "mini-btn";
      listenBtn.innerHTML = `▶ <span>Listen</span>`;
      listenBtn.addEventListener("click", () => {
        speakTaiwanMandarin({
          text: msg.traditional,
          voice: getSelectedVoice(),
          speed: getSelectedSpeed(),
          highlightEl: bubble,
        });
      });

      const slowBtn = document.createElement("button");
      slowBtn.type = "button";
      slowBtn.className = "mini-btn";
      slowBtn.textContent = "0.8× Slow";
      slowBtn.addEventListener("click", () => {
        speakTaiwanMandarin({
          text: msg.traditional,
          voice: getSelectedVoice(),
          speed: "slow",
          highlightEl: bubble,
        });
      });

      actions.append(listenBtn, slowBtn);

      if (display.isAudioOnly()) {
        const peekBtn = document.createElement("button");
        peekBtn.type = "button";
        peekBtn.className = `mini-btn ${isPeeked ? "active" : ""}`;
        peekBtn.textContent = isPeeked ? "Hide Text" : "Peek";
        peekBtn.addEventListener("click", () => {
          if (state.peekedMessages.has(msg.id)) {
            state.peekedMessages.delete(msg.id);
          } else {
            state.peekedMessages.add(msg.id);
          }
          renderChatMessages();
        });
        actions.appendChild(peekBtn);
      }

      bubble.appendChild(actions);
      row.appendChild(bubble);

      if (msg.coaching_tip && (!display.isAudioOnly() || isPeeked)) {
        const tip = document.createElement("div");
        tip.className = "coaching-tip";
        tip.textContent = `💡 Taiwan Tip: ${msg.coaching_tip}`;
        row.appendChild(tip);
      }
    }

    container.appendChild(row);
  }

  requestAnimationFrame(() => {
    container.scrollTop = container.scrollHeight;
  });
}

async function handleSendChat(overrideText = null) {
  if (state.isSending || !state.session) return;
  const input = document.getElementById("chatInput");
  const text = (overrideText !== null ? overrideText : input.value).trim();
  if (!text) return;

  // Unlock the shared mobile Audio element right inside the user tap gesture so
  // the AI reply audio starts immediately without autoplay stalling.
  unlockAudioPlayback();

  // If the user taps Send while the mic is active or still shutting down, cleanly reset
  // recognition without discarding their captured text so the next turn starts fresh.
  if (recognizer.getState() !== "idle") {
    recognizer.cancel();
  }
  updateMicButtonUI("idle");
  setTranscriptBar({ visible: false });

  input.value = "";
  const userMsg = {
    id: `msg-${Date.now()}-u`,
    role: "user",
    traditional: text,
  };
  state.messages.push(userMsg);
  renderChatMessages();

  if (state.chatAbortController) {
    state.chatAbortController.abort();
  }
  const abortController = new AbortController();
  state.chatAbortController = abortController;

  state.isSending = true;
  const sendBtn = document.getElementById("sendChatBtn");
  sendBtn.disabled = true;
  sendBtn.textContent = "…";

  try {
    const reply = await sendChatTurn({
      message: text,
      history: state.messages.slice(-10).map((m) => ({
        role: m.role,
        traditional: m.traditional,
      })),
      context: {
        scene_title: state.session.scene_title,
        scene_summary: state.session.scene_summary,
        extracted_preview: state.session.extracted_preview,
        key_vocabulary: state.session.key_vocabulary || [],
        partner_name: state.session.partner_name,
        partner_role: state.session.partner_role,
      },
      difficulty: document.getElementById("difficultySelect").value,
      focusMode: state.focusMode,
      signal: abortController.signal,
    });

    if (abortController.signal.aborted) return;

    const aiMsg = {
      id: `msg-${Date.now()}-a`,
      role: "assistant",
      traditional: reply.traditional,
      pinyin: reply.pinyin,
      english: reply.english,
      coaching_tip: reply.coaching_tip || "",
    };
    state.messages.push(aiMsg);
    state.lastAiText = aiMsg.traditional;

    const selectedVoice = getSelectedVoice();
    const selectedSpeed = getSelectedSpeed();
    const shouldAutoSpeak = display.getPrefs().autoSpeak;

    // Start fetching/streaming audio in parallel with rendering the message so playback
    // begins immediately instead of waiting for sequential DOM work or clicks.
    if (shouldAutoSpeak) {
      speakTaiwanMandarin({
        text: aiMsg.traditional,
        voice: selectedVoice,
        speed: selectedSpeed,
        preferFast: true,
      });
    } else {
      preloadTtsAudio({
        text: aiMsg.traditional,
        voice: selectedVoice,
        speed: selectedSpeed,
        preferFast: true,
      });
    }

    renderChatMessages();
    if (shouldAutoSpeak) {
      const bubbles = document.querySelectorAll("#chatMessages .msg.assistant .msg-bubble");
      const lastBubble = bubbles[bubbles.length - 1] || null;
      if (lastBubble) {
        setActiveHighlightEl(lastBubble);
      }
    }
  } catch (err) {
    if (err?.name === "AbortError") {
      return;
    }
    showToast(err.message || "Could not get a reply.", "error");
  } finally {
    if (state.chatAbortController === abortController) {
      state.chatAbortController = null;
    }
    state.isSending = false;
    sendBtn.disabled = false;
    sendBtn.textContent = "Send";
    updateMicButtonUI(recognizer.getState());
  }
}

// ---------------- Daily Conversation Generator ----------------
function renderSentences() {
  const list = document.getElementById("sentencesList");
  list.innerHTML = "";

  const total = state.sentences.length;
  const practicedCount = state.sentences.filter((s) => state.practicedIds.has(s.id)).length;
  document.getElementById("practiceProgressBadge").textContent = `${practicedCount} / ${total} practiced`;

  const visible = state.sentences.filter(
    (s) => state.levelFilter === "All" || s.level === state.levelFilter
  );

  if (!visible.length) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.style.textAlign = "center";
    empty.style.padding = "24px 0";
    empty.textContent = "No sentences match this level filter.";
    list.appendChild(empty);
    return;
  }

  for (const s of visible) {
    const isPracticed = state.practicedIds.has(s.id);
    const isPeeked = state.peekedSentences.has(s.id);
    const isNew = state.newSentenceIds.has(s.id);
    const card = document.createElement("article");
    card.dataset.sentenceId = s.id;
    card.className = `sentence-card ${isPracticed ? "practiced" : ""} ${isNew ? "is-new" : ""}`.trim();

    const normalizedLevel = normalizeLevel(s.level);
    const levelClass = `badge-${normalizedLevel.toLowerCase()}`;
    const meta = document.createElement("div");
    meta.className = "sentence-meta";
    meta.innerHTML = `
      <div class="sentence-badges">
        <span class="badge badge-subtle">${escapeHtml(s.category || "Daily")}</span>
        <span class="badge ${levelClass}">${escapeHtml(normalizedLevel)}</span>
      </div>
    `;
    card.appendChild(meta);

    card.appendChild(buildTextLayers({ item: s, peeked: isPeeked, includeNote: true }));

    const actions = document.createElement("div");
    actions.className = "sentence-actions";

    const listenBtn = document.createElement("button");
    listenBtn.type = "button";
    listenBtn.className = "mini-btn";
    listenBtn.textContent = "▶ Listen";
    listenBtn.addEventListener("click", () => {
      speakTaiwanMandarin({
        text: s.traditional,
        voice: getSelectedVoice(),
        speed: getSelectedSpeed(),
        highlightEl: card,
      });
    });

    const practiceBtn = document.createElement("button");
    practiceBtn.type = "button";
    practiceBtn.className = "mini-btn";
    practiceBtn.textContent = "💬 Say in Chat";
    practiceBtn.addEventListener("click", () => {
      state.practicedIds.add(s.id);
      renderSentences();
      handleSendChat(s.traditional);
    });

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "mini-btn";
    copyBtn.textContent = "Copy";
    copyBtn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(`${s.traditional}\n${s.pinyin}\n${s.english}`);
        showToast("Copied sentence to clipboard.", "success");
      } catch {
        showToast("Could not access clipboard.", "error");
      }
    });

    const doneBtn = document.createElement("button");
    doneBtn.type = "button";
    doneBtn.className = `mini-btn ${isPracticed ? "active" : ""}`;
    doneBtn.textContent = isPracticed ? "✓ Practiced" : "Mark Done";
    doneBtn.addEventListener("click", () => {
      if (state.practicedIds.has(s.id)) {
        state.practicedIds.delete(s.id);
      } else {
        state.practicedIds.add(s.id);
      }
      renderSentences();
    });

    actions.append(listenBtn, practiceBtn, copyBtn, doneBtn);

    if (display.isAudioOnly()) {
      const peekBtn = document.createElement("button");
      peekBtn.type = "button";
      peekBtn.className = `mini-btn ${isPeeked ? "active" : ""}`;
      peekBtn.textContent = isPeeked ? "Hide" : "Peek";
      peekBtn.addEventListener("click", () => {
        if (state.peekedSentences.has(s.id)) {
          state.peekedSentences.delete(s.id);
        } else {
          state.peekedSentences.add(s.id);
        }
        renderSentences();
      });
      actions.appendChild(peekBtn);
    }

    card.appendChild(actions);
    list.appendChild(card);
  }
}

const GENERATE_BTN_DEFAULT_HTML = `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/></svg><span>Generate More Sentences</span>`;

function showGenerateError(message) {
  const banner = document.getElementById("generateErrorBanner");
  const text = document.getElementById("generateErrorText");
  if (!banner || !text) return;
  text.textContent = message;
  banner.classList.remove("hidden");
}

function hideGenerateError() {
  document.getElementById("generateErrorBanner")?.classList.add("hidden");
}

function updateDifficultyHint() {
  const sel = document.getElementById("generateDifficultySelect");
  const hint = document.getElementById("generateDifficultyHint");
  if (!sel || !hint) return;
  hint.textContent = LEVEL_HINTS[sel.value] || LEVEL_HINTS.Medium;
}

async function handleGenerateMore() {
  if (!state.session || state.isGeneratingMore) return;
  const btn = document.getElementById("generateMoreBtn");
  const select = document.getElementById("generateDifficultySelect");
  const difficulty = select?.value || "Medium";

  hideGenerateError();
  state.isGeneratingMore = true;
  btn.disabled = true;
  if (select) select.disabled = true;
  btn.innerHTML = `<span class="btn-spinner" aria-hidden="true"></span><span>Generating ${escapeHtml(difficulty)}…</span>`;

  try {
    const res = await generateMoreSentences({
      context: {
        scene_title: state.session.scene_title,
        scene_summary: state.session.scene_summary,
        extracted_preview: state.session.extracted_preview,
        key_vocabulary: state.session.key_vocabulary || [],
      },
      existingSentences: state.sentences.map((s) => s.traditional),
      difficulty,
    });

    // Final client-side deduplication safety net before appending.
    const seen = new Set(state.sentences.map((s) => sentenceKey(s.traditional)));
    const added = [];
    for (const [idx, s] of (res.sentences || []).entries()) {
      const k = sentenceKey(s.traditional);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      added.push({
        ...s,
        level: normalizeLevel(s.level || difficulty),
        id: `sent-more-${Date.now()}-${idx}`,
      });
    }

    if (added.length) {
      state.newSentenceIds = new Set(added.map((s) => s.id));
      state.sentences.push(...added);

      // Ensure newly appended sentences are immediately visible if filtered out.
      if (state.levelFilter !== "All" && state.levelFilter !== difficulty) {
        state.levelFilter = "All";
        document.querySelectorAll(".filter-chips .chip").forEach((c) => {
          c.classList.toggle("active", c.dataset.level === "All");
        });
      }

      renderSentences();

      // Sync appended sentences back to Firebase History if viewing a saved upload.
      if (state.activeHistoryId && getCurrentUser()) {
        updateHistorySentences(state.activeHistoryId, state.sentences).catch((err) =>
          console.warn("Could not update saved history sentences:", err)
        );
      }

      requestAnimationFrame(() => {
        const firstNew = document.querySelector(`[data-sentence-id="${added[0].id}"]`);
        firstNew?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      });

      setTimeout(() => {
        added.forEach((s) => state.newSentenceIds.delete(s.id));
        document.querySelectorAll(".sentence-card.is-new").forEach((el) => {
          el.classList.remove("is-new");
        });
      }, 2800);

      showToast(`Added ${added.length} new ${difficulty} sentence${added.length === 1 ? "" : "s"}!`, "success");
    } else {
      showToast(
        res.notice || `No additional unique ${difficulty} sentences available right now.`
      );
    }
  } catch (err) {
    const isTransient =
      err?.status === 503 ||
      err?.status === 429 ||
      err?.status === 504 ||
      /503|429|high demand|overloaded|unavailable|timeout/i.test(err?.message || "");
    const message = isTransient
      ? "The AI service is temporarily busy (high demand). Please wait a moment and click Retry."
      : err?.message || "Could not generate more sentences. Please try again.";
    showGenerateError(message);
    showToast(message, "error");
  } finally {
    state.isGeneratingMore = false;
    btn.disabled = false;
    if (select) select.disabled = false;
    btn.innerHTML = GENERATE_BTN_DEFAULT_HTML;
  }
}

// ---------------- Upload Usage Indicator (Feature 2) ----------------
function renderUsage(usage, { rateLimited = false } = {}) {
  if (!usage) return;
  state.usage = usage;

  const used = Number(usage.used ?? 0);
  const limit = Math.max(1, Number(usage.limit ?? 20));
  const remaining = Math.max(0, Number(usage.remaining ?? Math.max(0, limit - used)));
  const pct = Math.min(100, Number(usage.percent ?? Math.round((used / limit) * 100)));
  const status = usage.status || (used >= limit ? "limit_reached" : pct >= 75 ? "approaching" : "normal");
  const maxMb = Number(usage.max_upload_mb ?? state.config?.max_upload_mb ?? 20);

  capture.setMaxUploadMb(maxMb);

  const countEl = document.getElementById("usageCountText");
  const remEl = document.getElementById("usageRemainingBadge");
  const barEl = document.getElementById("usageProgressBar");
  const fillEl = document.getElementById("usageProgressFill");
  const metaEl = document.getElementById("usageMetaText");
  const warnEl = document.getElementById("usageWarningBanner");
  const warnTextEl = document.getElementById("usageWarningText");
  const sizeBadge = document.getElementById("maxFileSizeBadge");
  const dropHint = document.getElementById("dropzoneHint");
  const settingsSummary = document.getElementById("settingsUsageSummary");

  if (countEl) countEl.textContent = `Uploads today: ${used} / ${limit}`;
  if (remEl) {
    remEl.textContent = `${remaining} remaining`;
    remEl.className = `badge ${status === "limit_reached" ? "badge-difficult" : status === "approaching" ? "badge-subtle" : "badge-jade"}`;
  }
  if (barEl) {
    barEl.setAttribute("aria-valuemax", String(limit));
    barEl.setAttribute("aria-valuenow", String(used));
  }
  if (fillEl) {
    fillEl.style.width = `${pct}%`;
    fillEl.className = `usage-bar-fill ${status === "normal" ? "" : status}`.trim();
  }
  if (sizeBadge) sizeBadge.textContent = `Max file size: ${maxMb} MB`;
  if (dropHint) dropHint.textContent = `Supports PDF, JPG, and PNG · Max file size: ${maxMb} MB`;

  if (metaEl) {
    let resetCopy = usage.reset_label || "Resets daily at 00:00 Pacific Time (PT)";
    if (usage.next_reset_utc) {
      try {
        const localReset = new Date(usage.next_reset_utc).toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
        });
        resetCopy = `Resets daily at 00:00 PT (${localReset} local)`;
      } catch {
        // Keep default PT reset text.
      }
    }
    const byType = usage.by_type || {};
    const breakdown = `PDF: ${byType.pdf || 0} · Images: ${byType.image || 0} · Webcam: ${byType.webcam || 0}`;
    metaEl.textContent = `No hard local storage cap — tracks your configured daily quota / Gemini API rate limit · ${resetCopy} · ${breakdown}`;
  }

  if (settingsSummary) {
    settingsSummary.textContent = `Currently ${used} / ${limit} used today (${remaining} remaining). No hard local storage limit — reflects your configured daily quota / Gemini API rate limit (resets 00:00 PT).`;
  }

  if (warnEl && warnTextEl) {
    if (rateLimited) {
      warnEl.className = "usage-warning danger";
      warnTextEl.textContent =
        "Gemini API rate limit hit (HTTP 429). Please wait briefly before retrying or review your daily quota (resets 00:00 PT).";
    } else if (status === "limit_reached") {
      warnEl.className = "usage-warning danger";
      warnTextEl.textContent = `Daily upload quota reached (${used} / ${limit}). You can still adjust the limit in Settings, reset the counter, or wait for the 00:00 PT reset.`;
    } else if (status === "approaching") {
      warnEl.className = "usage-warning";
      warnTextEl.textContent = `Approaching your daily upload quota (${remaining} remaining of ${limit}).`;
    } else {
      warnEl.className = "usage-warning hidden";
      warnTextEl.textContent = "";
    }
  }
}

async function handleResetUsage() {
  try {
    const fresh = await resetUsageCounter();
    renderUsage(fresh);
    showToast("Daily upload counter reset to 0.", "success");
  } catch (err) {
    showToast(err.message || "Could not reset upload counter.", "error");
  }
}

// ---------------- Settings & Config (Owner-Only Gemini Admin) ----------------
function syncOwnerVisibility() {
  const isOwner = Boolean(state.config?.is_owner);
  state.isOwner = isOwner;
  document.getElementById("ownerGeminiSettingsSection")?.classList.toggle("hidden", !isOwner);
  document.getElementById("clearKeyBtn")?.classList.toggle("hidden", !isOwner);
}

function updateStatusPill() {
  const dot = document.getElementById("aiStatusDot");
  const label = document.getElementById("aiStatusLabel");
  const hasKey = Boolean(state.config?.has_gemini_key);
  dot.className = `status-dot ${hasKey ? "online" : "offline"}`;
  label.textContent = hasKey ? "Gemini AI Ready" : "Offline Mode";
}

function populateSelects(config) {
  const prefs = display.getPrefs();
  const voiceSelect = document.getElementById("voiceSelect");
  const settingsVoiceSelect = document.getElementById("settingsVoiceSelect");
  const voices = config.voices || [];

  // Clean curated list (2 female, 2 male) without extra clutter.
  [voiceSelect, settingsVoiceSelect].forEach((sel) => {
    if (!sel) return;
    sel.innerHTML = "";
    for (const v of voices) {
      const opt = document.createElement("option");
      opt.value = v.id;
      opt.textContent = sel === voiceSelect ? v.short : v.label;
      sel.appendChild(opt);
    }
    const exists = voices.some((v) => v.id === prefs.voice);
    sel.value = exists ? prefs.voice : (voices[0]?.id || "gemini:Kore");
  });

  const speedSelect = document.getElementById("speedSelect");
  if (speedSelect) speedSelect.value = prefs.speed;

  const modelSelect = document.getElementById("modelSelect");
  if (modelSelect && config.is_owner) {
    modelSelect.innerHTML = "";
    for (const m of config.models || []) {
      const opt = document.createElement("option");
      opt.value = m.id;
      opt.textContent = m.label;
      modelSelect.appendChild(opt);
    }
    modelSelect.value = getStoredModel() || config.active_model || "gemini-3.5-flash-lite";
  }

  syncOwnerVisibility();
}

// ---------------- Voice Preview Controller (Update #5) ----------------
let previewActive = false;

function resetPreviewVoiceUI(statusText = null) {
  previewActive = false;
  const btn = document.getElementById("testVoiceBtn");
  const stopBtn = document.getElementById("stopPreviewVoiceBtn");
  const statusEl = document.getElementById("voicePreviewStatus");
  if (btn) {
    btn.disabled = false;
    btn.classList.remove("is-playing");
    btn.textContent = "Preview Voice";
  }
  stopBtn?.classList.add("hidden");
  if (statusEl && statusText !== null) {
    statusEl.textContent = statusText;
  }
}

async function handlePreviewVoice() {
  const voiceSel = document.getElementById("settingsVoiceSelect");
  const btn = document.getElementById("testVoiceBtn");
  const stopBtn = document.getElementById("stopPreviewVoiceBtn");
  const statusEl = document.getElementById("voicePreviewStatus");
  const voiceId = voiceSel?.value || "gemini:Kore";

  // Always stop any previous preview or active AI audio first.
  stopSpeaking();
  previewActive = true;

  if (btn) {
    btn.disabled = true;
    btn.classList.add("is-playing");
    btn.textContent = "Loading…";
  }
  stopBtn?.classList.remove("hidden");
  if (statusEl) {
    statusEl.textContent = "Preparing warm Taiwan Mandarin voice preview…";
  }

  try {
    await speakTaiwanMandarin({
      text: VOICE_PREVIEW_TEXT,
      voice: voiceId,
      speed: "normal",
      showStage: false,
      onStatus: (st, engine) => {
        if (!previewActive && st !== "stopped") return;
        if (st === "playing") {
          if (btn) btn.textContent = "Playing…";
          if (statusEl) {
            const label =
              engine === "gemini-tts"
                ? "Playing Gemini AI voice preview…"
                : engine === "browser"
                  ? "Playing browser zh-TW fallback voice…"
                  : "Playing Taiwan neural voice preview…";
            statusEl.textContent = label;
          }
        } else if (st === "ended" || st === "stopped") {
          resetPreviewVoiceUI("2 warm female & 2 natural male voices with automatic Taiwan neural fallback.");
        } else if (st === "unavailable") {
          resetPreviewVoiceUI("Audio preview is unavailable in this browser. Try Chrome or Edge.");
          showToast("Voice preview could not play in this browser.", "error");
        } else if (st === "error") {
          resetPreviewVoiceUI("Playback failed — please try again or pick another voice.");
          showToast("Voice preview playback failed. Please try again.", "error");
        }
      },
    });
  } catch (err) {
    resetPreviewVoiceUI("Could not load preview. Please try again.");
    showToast(err?.message || "Voice preview failed.", "error");
  }
}

// ---------------- In-App Contact Owner Modal (Login Required) ----------------
function syncContactModalAuthState() {
  const user = getCurrentUser();
  const isSignedIn = Boolean(user);
  const loginBanner = document.getElementById("contactLoginRequiredBanner");
  const emailInput = document.getElementById("contactEmailInput");
  const subjectInput = document.getElementById("contactSubjectInput");
  const msgInput = document.getElementById("contactMessageInput");
  const sendBtn = document.getElementById("sendContactBtn");
  const googleBtn = document.getElementById("contactGoogleSignInBtn");

  loginBanner?.classList.toggle("hidden", isSignedIn);
  if (googleBtn) {
    googleBtn.classList.toggle("hidden", !isFirebaseConfigured());
    googleBtn.disabled = !isFirebaseConfigured();
  }
  if (subjectInput) subjectInput.disabled = !isSignedIn;
  if (emailInput) {
    emailInput.disabled = !isSignedIn;
    if (isSignedIn && user.email && !emailInput.value) {
      emailInput.value = user.email;
    }
  }
  if (msgInput) msgInput.disabled = !isSignedIn;
  if (sendBtn) {
    sendBtn.disabled = !isSignedIn;
    sendBtn.textContent = isSignedIn ? "Send Message" : "Sign In to Send";
  }
}

function openContactModal() {
  const modal = document.getElementById("contactModal");
  const feedback = document.getElementById("contactFeedback");
  const notCfg = document.getElementById("contactNotConfiguredBanner");

  syncContactModalAuthState();
  // Also re-check after Firebase authStateReady in case the modal opened immediately after page load.
  waitForAuthReady().then(() => {
    if (!modal?.classList.contains("hidden")) {
      syncContactModalAuthState();
    }
  });
  if (feedback) {
    feedback.className = "contact-feedback hidden";
    feedback.textContent = "";
  }
  const emailEnabled = Boolean(state.config?.contact_email_enabled);
  notCfg?.classList.toggle("hidden", emailEnabled);
  modal?.classList.remove("hidden");
  if (getCurrentUser()) {
    document.getElementById("contactMessageInput")?.focus();
  }
}

function closeContactModal() {
  document.getElementById("contactModal")?.classList.add("hidden");
}

async function handleContactSubmit(event) {
  event.preventDefault();
  const subject = document.getElementById("contactSubjectInput")?.value || "Issue Report";
  const senderEmail = document.getElementById("contactEmailInput")?.value.trim() || "";
  const message = document.getElementById("contactMessageInput")?.value.trim() || "";
  const feedback = document.getElementById("contactFeedback");
  const sendBtn = document.getElementById("sendContactBtn");

  const showFeedback = (text, kind) => {
    if (!feedback) return;
    feedback.className = `contact-feedback ${kind}`;
    feedback.textContent = text;
  };

  if (message.length < 5) {
    showFeedback("Please type a brief message (at least 5 characters) before sending.", "error");
    return;
  }

  sendBtn.disabled = true;
  sendBtn.textContent = "Sending…";
  try {
    // Wait for live Firebase Auth state so page-load timing never shows a false "not signed in".
    const user = (await waitForAuthReady()) || getCurrentUser();
    if (!user) {
      syncContactModalAuthState();
      showFeedback("Please sign in first to send a message to the owner.", "error");
      return;
    }

    // Force-refresh the ID token so expired tokens are never sent to the backend.
    const idToken = await getIdToken(true);
    if (!idToken) {
      syncContactModalAuthState();
      showFeedback("Could not verify your sign-in session. Please sign out and sign back in.", "error");
      return;
    }

    const res = await sendContactMessage({
      subject,
      message,
      senderEmail,
      senderName: user?.displayName || "",
      idToken,
    });
    showFeedback(res.message || "Your message has been sent! Thank you.", "success");
    document.getElementById("contactMessageInput").value = "";
    showToast("Message sent to the TaiTalk owner!", "success");
  } catch (err) {
    if (err?.status === 401) {
      syncContactModalAuthState();
    }
    showFeedback(err.message || "Could not send message right now. Please try again later.", "error");
  } finally {
    const stillSignedIn = Boolean(getCurrentUser());
    sendBtn.disabled = !stillSignedIn;
    sendBtn.textContent = stillSignedIn ? "Send Message" : "Sign In to Send";
  }
}

async function refreshConfigForUser() {
  const token = await getIdToken();
  state.config = await fetchConfig(token);
  populateSelects(state.config);
  if (state.config.usage) {
    renderUsage(state.config.usage);
  }
  updateStatusPill();
}

function openSettings() {
  syncOwnerVisibility();
  // Show Delete Account ONLY for signed-in users (hidden from Guests).
  document.getElementById("settingsDeleteAccountSection")?.classList.toggle("hidden", !getCurrentUser());
  if (state.isOwner) {
    const keyEl = document.getElementById("apiKeyInput");
    keyEl.value = "";
    if (state.config?.server_has_key) {
      keyEl.placeholder = `Saved on server (${state.config.masked_server_key})`;
    } else {
      keyEl.placeholder = "Paste your Google AI Studio key (AIza…)";
    }
  }
  document.getElementById("settingsVoiceSelect").value = getSelectedVoice();
  const limitInput = document.getElementById("dailyLimitInput");
  if (limitInput) {
    limitInput.value = state.usage?.limit || state.config?.max_daily_pdf_uploads || 20;
  }
  if (state.usage) renderUsage(state.usage);
  document.getElementById("settingsModal").classList.remove("hidden");
}

// ---------------- Delete Account Confirmation & Re-Auth (Update #1) ----------------
function openDeleteAccountModal() {
  closeSettings();
  const errEl = document.getElementById("deleteAccountError");
  if (errEl) {
    errEl.textContent = "";
    errEl.classList.add("hidden");
  }
  document.getElementById("deleteReauthPanel")?.classList.add("hidden");
  document.getElementById("deletePasswordInput").value = "";
  document.getElementById("deletePasswordField")?.classList.add("hidden");
  document.getElementById("deleteGoogleReauthBtn")?.classList.add("hidden");
  document.getElementById("confirmDeleteAccountBtn").disabled = false;
  document.getElementById("confirmDeleteAccountBtn").textContent = "Yes, Delete My Account";
  document.getElementById("deleteAccountModal")?.classList.remove("hidden");
}

function closeDeleteAccountModal() {
  document.getElementById("deleteAccountModal")?.classList.add("hidden");
}

function showDeleteError(msg) {
  const errEl = document.getElementById("deleteAccountError");
  if (!errEl) return;
  errEl.textContent = msg;
  errEl.classList.remove("hidden");
}

function revealDeleteReauth() {
  const providers = getUserAuthProviders();
  document.getElementById("deleteReauthPanel")?.classList.remove("hidden");
  document.getElementById("deletePasswordField")?.classList.toggle("hidden", !providers.hasPassword);
  document.getElementById("deleteGoogleReauthBtn")?.classList.toggle("hidden", !providers.hasGoogle);
}

async function handleConfirmDeleteAccount({ useGoogle = false } = {}) {
  const btn = document.getElementById("confirmDeleteAccountBtn");
  const errEl = document.getElementById("deleteAccountError");
  if (errEl) {
    errEl.textContent = "";
    errEl.classList.add("hidden");
  }

  const passwordInput = document.getElementById("deletePasswordInput");
  const password = !useGoogle && !document.getElementById("deletePasswordField")?.classList.contains("hidden")
    ? (passwordInput?.value || "")
    : "";

  btn.disabled = true;
  btn.textContent = "Deleting…";

  try {
    await deleteCurrentUserAccount({ password, useGoogle });
    sessionStorage.removeItem(GUEST_SESSION_KEY);
    state.activeHistoryId = null;
    state.historyItems = [];
    closeDeleteAccountModal();
    closeHistoryDrawer();
    await refreshConfigForUser();
    openAuthPage("signin");
    showToast("Your account and saved data have been permanently deleted.", "success");
  } catch (err) {
    if (err?.code === "auth/requires-recent-login") {
      revealDeleteReauth();
      showDeleteError("For security, please verify your identity below before permanently deleting your account.");
    } else {
      showDeleteError(err?.message || "Could not delete account. Please try again.");
    }
  } finally {
    btn.disabled = false;
    btn.textContent = "Yes, Delete My Account";
  }
}

function closeSettings() {
  document.getElementById("settingsModal").classList.add("hidden");
}

async function handleSaveSettings() {
  const voice = document.getElementById("settingsVoiceSelect").value;
  const limitInput = document.getElementById("dailyLimitInput");
  const parsedLimit = limitInput ? Number.parseInt(limitInput.value, 10) : NaN;
  const maxDailyPdfUploads = Number.isFinite(parsedLimit) && parsedLimit >= 1 ? parsedLimit : null;

  document.getElementById("voiceSelect").value = voice;
  display.setVoice(voice);

  try {
    if (state.isOwner) {
      const keyInput = document.getElementById("apiKeyInput").value.trim();
      const model = document.getElementById("modelSelect").value;
      const persist = document.getElementById("persistEnvCheckbox").checked;
      const idToken = await getIdToken(true);
      setStoredModel(model);
      await saveSettings({
        apiKey: keyInput ? keyInput : undefined,
        model,
        maxDailyPdfUploads,
        persistToEnv: persist,
        idToken,
      });
      await refreshConfigForUser();
      showToast(persist ? "Owner settings saved to local .env file." : "Settings updated.", "success");
    } else {
      if (maxDailyPdfUploads !== null) {
        await saveSettings({ maxDailyPdfUploads, persistToEnv: false });
      }
      await refreshConfigForUser();
      showToast("Voice & quota settings updated.", "success");
    }
    closeSettings();
  } catch (err) {
    showToast(err.message || "Could not save settings.", "error");
  }
}

async function handleClearKey() {
  if (!state.isOwner) return;
  try {
    const idToken = await getIdToken(true);
    await saveSettings({ apiKey: "", persistToEnv: true, idToken });
    setStoredApiKey("");
    await refreshConfigForUser();
    showToast("Gemini API key cleared. Switched to Offline Mode.");
  } catch (err) {
    showToast(err.message || "Could not clear API key.", "error");
  }
}

// ---------------- Focus Mode Toggle (Feature 1) ----------------
function syncFocusModeUI() {
  const btn = document.getElementById("focusModeToggleBtn");
  const badge = document.getElementById("focusModeStatusBadge");
  if (btn) {
    btn.classList.toggle("active", state.focusMode);
    btn.setAttribute("aria-pressed", String(state.focusMode));
  }
  if (badge) {
    badge.textContent = state.focusMode ? "Strict File Mode" : "Free Chat Mode";
    badge.className = `focus-mode-status badge ${state.focusMode ? "badge-jade" : "badge-subtle"}`;
  }
}

function toggleFocusMode() {
  state.focusMode = !state.focusMode;
  syncFocusModeUI();
  showToast(
    state.focusMode
      ? "Focus on Uploaded Material ON — AI will stay strictly on your file."
      : "Focus Mode OFF — AI can converse freely on everyday Taiwan topics."
  );
}

// ---------------- Firebase Auth & History Drawer (Features 3 & 4) ----------------
function getInitials(user) {
  const name = user?.displayName || user?.email || "U";
  return name.trim().charAt(0).toUpperCase();
}

function syncAuthUI(user) {
  const avatar = document.getElementById("headerAccountAvatar");
  const icon = document.getElementById("headerAccountIcon");
  const label = document.getElementById("headerAccountLabel");
  const profileCard = document.getElementById("drawerProfileCard");
  const guestBanner = document.getElementById("drawerGuestBanner");
  const refreshBtn = document.getElementById("refreshHistoryBtn");

  if (user) {
    const shortName = (user.displayName || user.email?.split("@")[0] || "Account").split(" ")[0];
    if (avatar) {
      avatar.textContent = getInitials(user);
      avatar.classList.remove("hidden");
    }
    icon?.classList.add("hidden");
    if (label) label.textContent = shortName;

    profileCard?.classList.remove("hidden");
    guestBanner?.classList.add("hidden");
    refreshBtn?.classList.remove("hidden");
    const dAvatar = document.getElementById("drawerProfileAvatar");
    const dName = document.getElementById("drawerProfileName");
    const dEmail = document.getElementById("drawerProfileEmail");
    if (dAvatar) dAvatar.textContent = getInitials(user);
    if (dName) dName.textContent = user.displayName || "TaiTalk Learner";
    if (dEmail) dEmail.textContent = user.email || "";
  } else {
    avatar?.classList.add("hidden");
    icon?.classList.remove("hidden");
    if (label) label.textContent = "Sign In";

    profileCard?.classList.add("hidden");
    guestBanner?.classList.remove("hidden");
    refreshBtn?.classList.add("hidden");
    renderHistoryList([]);
  }
}

function setAuthMode(mode) {
  state.authMode = mode;
  const isSignUp = mode === "signup";
  document.getElementById("authTabSignIn")?.classList.toggle("active", !isSignUp);
  document.getElementById("authTabSignIn")?.setAttribute("aria-selected", String(!isSignUp));
  document.getElementById("authTabSignUp")?.classList.toggle("active", isSignUp);
  document.getElementById("authTabSignUp")?.setAttribute("aria-selected", String(isSignUp));

  document.getElementById("authNameField")?.classList.toggle("hidden", !isSignUp);
  document.getElementById("authPrivacyAckRow")?.classList.toggle("hidden", !isSignUp);
  document.getElementById("authSubmitBtn").textContent = isSignUp ? "Create Account" : "Log In";
  document.getElementById("authPasswordInput").autocomplete = isSignUp ? "new-password" : "current-password";
  clearAuthError();
}

function showAuthError(msg, { offerSignUp = false } = {}) {
  const box = document.getElementById("authErrorBox");
  const text = document.getElementById("authErrorText");
  const cta = document.getElementById("authSwitchToSignUpBtn");
  if (!box || !text) return;
  text.textContent = msg;
  cta?.classList.toggle("hidden", !offerSignUp);
  box.classList.remove("hidden");
}

function clearAuthError() {
  const box = document.getElementById("authErrorBox");
  const text = document.getElementById("authErrorText");
  const cta = document.getElementById("authSwitchToSignUpBtn");
  if (!box || !text) return;
  text.textContent = "";
  cta?.classList.add("hidden");
  box.classList.add("hidden");
}

function openAuthPage(defaultMode = "signin", { updateUrl = true } = {}) {
  endConversationActivity({ silent: true });
  capture.stopCamera();
  setAuthMode(defaultMode);

  const notCfg = document.getElementById("firebaseNotConfiguredBanner");
  const configured = isFirebaseConfigured();
  notCfg?.classList.toggle("hidden", configured);
  document.getElementById("googleSignInBtn").disabled = !configured;
  document.getElementById("authSubmitBtn").disabled = !configured;
  document.getElementById("authPrivacyAckCheckbox").checked = false;

  // Show Back link only if user is already signed in or accepted Guest mode.
  const canReturn = Boolean(getCurrentUser() || sessionStorage.getItem(GUEST_SESSION_KEY) === "1");
  document.getElementById("authBackHomeLink")?.classList.toggle("hidden", !canReturn);

  document.getElementById("homeView").classList.add("hidden");
  document.getElementById("studioView").classList.add("hidden");
  document.getElementById("newMaterialBtn").classList.add("hidden");
  document.getElementById("authView").classList.remove("hidden");

  const targetPath = defaultMode === "signup" ? "/signup" : "/login";
  if (updateUrl && window.location.pathname !== targetPath) {
    history.pushState({}, "", targetPath);
  }
  window.scrollTo({ top: 0, behavior: "auto" });
}

function closeAuthPage() {
  clearAuthError();
  showHomeView({ updateUrl: true });
}

async function handleAuthSubmit(event) {
  event.preventDefault();
  clearAuthError();
  if (!isFirebaseConfigured()) {
    showAuthError("Firebase is not configured in .env yet. See README.md for setup steps.");
    return;
  }

  const email = document.getElementById("authEmailInput").value.trim();
  const password = document.getElementById("authPasswordInput").value;
  const displayName = document.getElementById("authNameInput").value.trim();

  if (!email || !password) {
    showAuthError("Please enter both your email and password.");
    return;
  }

  if (state.authMode === "signup") {
    const ack = document.getElementById("authPrivacyAckCheckbox").checked;
    if (!ack) {
      showAuthError("Please check the box acknowledging the Login & Privacy Notice before creating your account.");
      return;
    }
  }

  const submitBtn = document.getElementById("authSubmitBtn");
  submitBtn.disabled = true;
  try {
    if (state.authMode === "signup") {
      await signUpWithEmail({ email, password, displayName });
      showToast("Account created! Your upload history will now be saved.", "success");
    } else {
      await signInWithEmail({ email, password });
      showToast("Welcome back!", "success");
    }
    await refreshConfigForUser();
    document.getElementById("authForm").reset();
    closeAuthPage();
  } catch (err) {
    const code = err?.code || "";
    const isAccountMissing =
      state.authMode === "signin" &&
      (code === "auth/user-not-found" || code === "auth/invalid-credential");
    if (isAccountMissing) {
      showAuthError(
        "No account found with this email (or incorrect password). Would you like to create a new account?",
        { offerSignUp: true }
      );
    } else {
      showAuthError(err.message || "Authentication failed.");
    }
  } finally {
    submitBtn.disabled = !isFirebaseConfigured();
  }
}

async function handleGoogleSignIn() {
  clearAuthError();
  if (state.authMode === "signup" && !document.getElementById("authPrivacyAckCheckbox").checked) {
    showAuthError("Please acknowledge the Login & Privacy Notice before creating an account.");
    return;
  }
  try {
    await signInWithGoogle();
    await refreshConfigForUser();
    closeAuthPage();
    showToast("Signed in with Google!", "success");
  } catch (err) {
    showAuthError(err.message || "Google Sign-In failed.");
  }
}

function openHistoryDrawer() {
  document.getElementById("historyBackdrop")?.classList.remove("hidden");
  document.getElementById("historyDrawer")?.classList.remove("hidden");
  if (getCurrentUser()) {
    loadHistory();
  }
}

function closeHistoryDrawer() {
  document.getElementById("historyBackdrop")?.classList.add("hidden");
  document.getElementById("historyDrawer")?.classList.add("hidden");
}

function formatHistoryDate(ts) {
  if (!ts) return "Just now";
  try {
    const date = typeof ts.toDate === "function" ? ts.toDate() : new Date(ts);
    return date.toLocaleString([], {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "Saved";
  }
}

function renderHistoryList(items) {
  const list = document.getElementById("historyList");
  if (!list) return;
  list.innerHTML = "";

  if (!getCurrentUser()) {
    const p = document.createElement("p");
    p.className = "muted-sm";
    p.style.textAlign = "center";
    p.style.padding = "18px 8px";
    p.textContent = "Sign in to view and reload your past PDF, image, and webcam uploads.";
    list.appendChild(p);
    return;
  }

  if (!items.length) {
    const p = document.createElement("p");
    p.className = "muted-sm";
    p.style.textAlign = "center";
    p.style.padding = "24px 8px";
    p.textContent = "No saved uploads yet. Upload a PDF, photo, or webcam capture to start building your history!";
    list.appendChild(p);
    return;
  }

  for (const item of items) {
    const card = document.createElement("div");
    card.className = "history-item";
    card.setAttribute("role", "button");
    card.tabIndex = 0;

    const thumbUrl = item.thumbnail_data_url || (item.kind !== "pdf" ? item.file_url : null);
    if (thumbUrl) {
      const img = document.createElement("img");
      img.className = "history-thumb";
      img.src = thumbUrl;
      img.alt = item.filename || "Upload thumbnail";
      card.appendChild(img);
    } else {
      const icon = document.createElement("div");
      icon.className = "history-icon";
      icon.textContent = item.kind === "pdf" ? "📄" : item.kind === "webcam" ? "📸" : "🖼️";
      card.appendChild(icon);
    }

    const body = document.createElement("div");
    body.className = "history-item-body";
    const count = Array.isArray(item.sentences) ? item.sentences.length : 0;
    body.innerHTML = `
      <p class="history-item-title">${escapeHtml(item.scene_title || item.filename || "Saved Upload")}</p>
      <p class="history-item-sub">${escapeHtml(item.filename || "")} · ${escapeHtml(formatHistoryDate(item.created_at))} · ${count} sentence${count === 1 ? "" : "s"}</p>
      <p class="history-item-preview">${escapeHtml(item.extracted_preview || item.scene_summary || "Click to reload and continue practicing.")}</p>
    `;
    card.appendChild(body);

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "history-delete-btn";
    delBtn.title = "Delete from history";
    delBtn.textContent = "Delete";
    delBtn.addEventListener("click", async (e) => {
      e.stopPropagation();
      try {
        await deleteHistoryItem(item);
        if (state.activeHistoryId === item.id) {
          state.activeHistoryId = null;
        }
        state.historyItems = state.historyItems.filter((h) => h.id !== item.id);
        renderHistoryList(state.historyItems);
        showToast("Deleted from upload history.");
      } catch (err) {
        showToast(err.message || "Could not delete history item.", "error");
      }
    });
    card.appendChild(delBtn);

    const reloadSession = () => {
      state.activeHistoryId = item.id;
      openSession(
        {
          mode: item.mode || "gemini",
          model: item.model || "",
          scene_title: item.scene_title || item.filename,
          source_label: `History · ${item.filename || "Saved Upload"}`,
          scene_summary: item.scene_summary || "",
          extracted_preview: item.extracted_preview || "",
          partner_name: item.partner_name || "Xiao-Yu (小宇)",
          partner_role: item.partner_role || "Taiwan Mandarin speaking partner",
          opening_turn: item.opening_turn || {},
          key_vocabulary: item.key_vocabulary || [],
          sentences: item.sentences || [],
        },
        thumbUrl || null,
        item.kind === "pdf" ? "pdf" : "image"
      );
      closeHistoryDrawer();
      showToast(`Reloaded "${item.scene_title || item.filename}".`, "success");
    };

    card.addEventListener("click", reloadSession);
    card.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        reloadSession();
      }
    });

    list.appendChild(card);
  }
}

async function loadHistory() {
  const list = document.getElementById("historyList");
  if (list) {
    list.innerHTML = `<p class="muted-sm" style="text-align:center;padding:18px 0;">Loading your upload history…</p>`;
  }
  try {
    state.historyItems = await fetchUserHistory();
    renderHistoryList(state.historyItems);
  } catch (err) {
    showToast(err.message || "Could not load upload history.", "error");
    renderHistoryList([]);
  }
}

// ---------------- Event Wiring & Boot ----------------
function bindGlobalEvents() {
  document.getElementById("brandHomeBtn").addEventListener("click", showHomeView);
  document.getElementById("newMaterialBtn").addEventListener("click", showHomeView);
  document.getElementById("aiStatusBtn").addEventListener("click", openSettings);
  document.getElementById("openSettingsBtn").addEventListener("click", openSettings);
  document.getElementById("studioNoticeAction").addEventListener("click", openSettings);
  document.getElementById("closeSettingsBtn").addEventListener("click", closeSettings);
  document.getElementById("cancelSettingsBtn").addEventListener("click", closeSettings);
  document.getElementById("saveSettingsBtn").addEventListener("click", handleSaveSettings);
  document.getElementById("clearKeyBtn").addEventListener("click", handleClearKey);
  document.getElementById("testVoiceBtn").addEventListener("click", handlePreviewVoice);
  document.getElementById("stopPreviewVoiceBtn")?.addEventListener("click", () => {
    stopSpeaking();
    resetPreviewVoiceUI("Preview stopped.");
  });

  // In-app Contact Owner / Report Issue modal
  document.getElementById("footerContactOwnerBtn")?.addEventListener("click", openContactModal);
  document.getElementById("settingsContactOwnerBtn")?.addEventListener("click", () => {
    closeSettings();
    openContactModal();
  });
  document.getElementById("closeContactBtn")?.addEventListener("click", closeContactModal);
  document.getElementById("cancelContactBtn")?.addEventListener("click", closeContactModal);
  document.getElementById("contactModal")?.addEventListener("click", (e) => {
    if (e.target.id === "contactModal") closeContactModal();
  });
  document.getElementById("contactForm")?.addEventListener("submit", handleContactSubmit);
  document.getElementById("contactSignInBtn")?.addEventListener("click", () => {
    closeContactModal();
    openAuthPage("signin");
  });
  document.getElementById("contactGoogleSignInBtn")?.addEventListener("click", async () => {
    const feedback = document.getElementById("contactFeedback");
    try {
      await signInWithGoogle();
      await refreshConfigForUser();
      syncContactModalAuthState();
      if (feedback) {
        feedback.className = "contact-feedback success";
        feedback.textContent = "Signed in! You can now send your message to the owner.";
      }
      showToast("Signed in with Google!", "success");
      document.getElementById("contactMessageInput")?.focus();
    } catch (err) {
      if (feedback) {
        feedback.className = "contact-feedback error";
        feedback.textContent = err?.message || "Google Sign-In failed.";
      }
    }
  });

  // Delete Account modal (Update #1)
  document.getElementById("openDeleteAccountBtn")?.addEventListener("click", openDeleteAccountModal);
  document.getElementById("closeDeleteAccountBtn")?.addEventListener("click", closeDeleteAccountModal);
  document.getElementById("cancelDeleteAccountBtn")?.addEventListener("click", closeDeleteAccountModal);
  document.getElementById("deleteAccountModal")?.addEventListener("click", (e) => {
    if (e.target.id === "deleteAccountModal") closeDeleteAccountModal();
  });
  document.getElementById("confirmDeleteAccountBtn")?.addEventListener("click", () => handleConfirmDeleteAccount({ useGoogle: false }));
  document.getElementById("deleteGoogleReauthBtn")?.addEventListener("click", () => handleConfirmDeleteAccount({ useGoogle: true }));
  document.getElementById("deleteSignOutInsteadBtn")?.addEventListener("click", async () => {
    closeDeleteAccountModal();
    sessionStorage.removeItem(GUEST_SESSION_KEY);
    await signOutUser();
    await refreshConfigForUser();
    openAuthPage("signin");
    showToast("Signed out. Log back in, then open Settings → Delete Account.");
  });

  document.getElementById("settingsModal").addEventListener("click", (e) => {
    if (e.target.id === "settingsModal") closeSettings();
  });

  // Feature 1: Focus on Uploaded Material toggle
  document.getElementById("focusModeToggleBtn")?.addEventListener("click", toggleFocusMode);
  syncFocusModeUI();

  // Update #1 & #2: Stop AI Speaking & End/Stop Talking (cancels TTS, mic, and pending AI fetch)
  document.getElementById("stopSpeakingBtn").addEventListener("click", stopSpeaking);
  document.getElementById("toolbarStopSpeakingBtn")?.addEventListener("click", stopSpeaking);
  document.getElementById("endStopBtn")?.addEventListener("click", () => {
    endConversationActivity({ playFarewell: true });
  });

  // Dedicated Login / Sign Up page & History slide-over drawer
  document.getElementById("accountBtn")?.addEventListener("click", () => {
    if (getCurrentUser()) {
      openHistoryDrawer();
    } else {
      openAuthPage("signin");
    }
  });
  document.getElementById("openHistoryBtn")?.addEventListener("click", openHistoryDrawer);
  document.getElementById("closeHistoryBtn")?.addEventListener("click", closeHistoryDrawer);
  document.getElementById("historyBackdrop")?.addEventListener("click", closeHistoryDrawer);
  document.getElementById("drawerSignInBtn")?.addEventListener("click", () => {
    closeHistoryDrawer();
    openAuthPage("signin");
  });
  document.getElementById("refreshHistoryBtn")?.addEventListener("click", loadHistory);
  document.getElementById("signOutBtn")?.addEventListener("click", async () => {
    sessionStorage.removeItem(GUEST_SESSION_KEY);
    await signOutUser();
    await refreshConfigForUser();
    closeHistoryDrawer();
    openAuthPage("signin");
    showToast("Signed out.");
  });

  document.getElementById("authBackHomeLink")?.addEventListener("click", (e) => {
    e.preventDefault();
    closeAuthPage();
  });
  document.getElementById("continueAsGuestBtn")?.addEventListener("click", () => {
    sessionStorage.setItem(GUEST_SESSION_KEY, "1");
    closeAuthPage();
    showToast("Continuing as Guest — upload history won't be saved.");
  });
  document.getElementById("authTabSignIn")?.addEventListener("click", () => {
    setAuthMode("signin");
    if (window.location.pathname !== "/login") history.replaceState({}, "", "/login");
  });
  document.getElementById("authTabSignUp")?.addEventListener("click", () => {
    setAuthMode("signup");
    if (window.location.pathname !== "/signup") history.replaceState({}, "", "/signup");
  });
  document.getElementById("authSwitchToSignUpBtn")?.addEventListener("click", () => {
    // Carry over the email the user already typed straight into Create Account!
    const typedEmail = document.getElementById("authEmailInput").value.trim();
    setAuthMode("signup");
    if (window.location.pathname !== "/signup") history.replaceState({}, "", "/signup");
    if (typedEmail) document.getElementById("authEmailInput").value = typedEmail;
    document.getElementById("authNameInput")?.focus();
  });
  document.getElementById("authForm")?.addEventListener("submit", handleAuthSubmit);
  document.getElementById("googleSignInBtn")?.addEventListener("click", handleGoogleSignIn);

  window.addEventListener("popstate", () => {
    const p = window.location.pathname;
    if (p === "/login") openAuthPage("signin", { updateUrl: false });
    else if (p === "/signup") openAuthPage("signup", { updateUrl: false });
    else showHomeView({ updateUrl: false });
  });

  document.getElementById("micBtn").addEventListener("click", () => {
    // Avoid priming HTMLAudio right as the mic starts on mobile so the audio session
    // doesn't contend with SpeechRecognition; unlock on Send or when stopping instead.
    if (recognizer.isListening()) {
      unlockAudioPlayback();
    }
    recognizer.toggle(document.getElementById("chatInput")?.value || "");
  });
  document.getElementById("clearTranscriptBtn")?.addEventListener("click", () => {
    if (recognizer.getState() !== "idle") recognizer.cancel();
    updateMicButtonUI("idle");
    const input = document.getElementById("chatInput");
    if (input) input.value = "";
    setTranscriptBar({ visible: false });
    input?.focus();
  });
  document.getElementById("sendChatBtn").addEventListener("click", () => handleSendChat());
  document.getElementById("chatInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSendChat();
    }
  });
  document.getElementById("chatInput").addEventListener("input", (e) => {
    if (!e.target.value.trim() && !recognizer.isListening()) {
      setTranscriptBar({ visible: false });
    }
  });
  document.getElementById("resetChatBtn").addEventListener("click", () => {
    if (!state.session) return;
    stopSpeaking();
    const opening = state.session.opening_turn;
    state.messages = [
      {
        id: `msg-${Date.now()}`,
        role: "assistant",
        traditional: opening.traditional,
        pinyin: opening.pinyin,
        english: opening.english,
        coaching_tip: opening.coaching_tip || "",
      },
    ];
    state.peekedMessages.clear();
    renderChatMessages();
    showToast("Conversation restarted.");
  });

  document.querySelectorAll(".filter-chips .chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      state.levelFilter = chip.dataset.level;
      document.querySelectorAll(".filter-chips .chip").forEach((c) => {
        c.classList.toggle("active", c === chip);
      });
      renderSentences();
    });
  });

  document.getElementById("generateMoreBtn").addEventListener("click", handleGenerateMore);
  document.getElementById("retryGenerateBtn")?.addEventListener("click", handleGenerateMore);
  document.getElementById("generateDifficultySelect")?.addEventListener("change", updateDifficultyHint);
  document.getElementById("resetUsageBtn")?.addEventListener("click", handleResetUsage);
  document.getElementById("settingsResetUsageBtn")?.addEventListener("click", handleResetUsage);
  document.getElementById("usageAdjustLimitBtn")?.addEventListener("click", openSettings);
  updateDifficultyHint();

  // Convenient keyboard shortcuts when not focused on an input element
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && (isAiSpeaking() || recognizer.isListening() || state.chatAbortController)) {
      endConversationActivity();
      return;
    }
    const tag = (document.activeElement?.tagName || "").toLowerCase();
    const isTyping = tag === "input" || tag === "textarea" || tag === "select";
    if (isTyping) return;
    if (document.getElementById("studioView").classList.contains("hidden")) return;

    if (e.key.toLowerCase() === "m") {
      e.preventDefault();
      recognizer.toggle(document.getElementById("chatInput")?.value || "");
    } else if (e.code === "Space" && state.lastAiText) {
      e.preventDefault();
      speakTaiwanMandarin({
        text: state.lastAiText,
        voice: getSelectedVoice(),
        speed: getSelectedSpeed(),
      });
    }
  });
}

async function init() {
  display.bindEvents();
  capture.bindEvents();
  bindGlobalEvents();

  // Unlock shared Web Audio context on the very first user tap anywhere so iOS/Android/Windows
  // allow immediate async AI reply playback without interfering with subsequent mic turns.
  const primeAudioOnce = () => unlockAudioPlayback();
  document.addEventListener("pointerdown", primeAudioOnce, { once: true, passive: true });
  document.addEventListener("touchstart", primeAudioOnce, { once: true, passive: true });

  // Ensure Preview Voice, End/Farewell, and mic button state stay in sync whenever stopSpeaking() runs.
  onSpeechStop(() => {
    updateMicButtonUI(recognizer.getState());
    if (previewActive) {
      resetPreviewVoiceUI("2 warm female & 2 natural male voices with automatic Taiwan neural fallback.");
    }
    if (isPlayingFarewell && !startingFarewell) {
      finalizeIdleState();
    }
  });

  onAuthChange(async (user) => {
    syncAuthUI(user);
    if (!document.getElementById("contactModal")?.classList.contains("hidden")) {
      syncContactModalAuthState();
    }
    try {
      await refreshConfigForUser();
    } catch {
      // Keep current config if refresh fails transiently.
    }
  });

  try {
    state.config = await fetchConfig();
    populateSelects(state.config);
    renderSamples(state.config.samples || []);
    if (state.config.usage) {
      renderUsage(state.config.usage);
    }
    updateStatusPill();

    // Wait for Firebase initial auth state so we know whether to land on Login/Sign Up or Home.
    await initFirebase(state.config.firebase);
    const signedInUser = getCurrentUser();
    const guestAccepted = sessionStorage.getItem(GUEST_SESSION_KEY) === "1";
    const initialPath = window.location.pathname;

    if (initialPath === "/signup") {
      openAuthPage("signup", { updateUrl: false });
    } else if (initialPath === "/login") {
      openAuthPage("signin", { updateUrl: false });
    } else if (signedInUser || guestAccepted) {
      await refreshConfigForUser();
      showHomeView({ updateUrl: false });
    } else {
      // Show dedicated Login & Sign Up page first for new / signed-out visitors.
      openAuthPage("signin", { updateUrl: false });
    }
  } catch (err) {
    showToast("Could not reach the TaiTalk backend server.", "error");
    console.error(err);
  }
}

init();
