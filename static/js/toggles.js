/**
 * Manages the toggleable display options:
 * - Traditional Chinese characters
 * - Pinyin
 * - English translation
 * - Audio-only listening mode (hides all three layers at once)
 */

const STORAGE_KEY = "taitalk.displayPrefs";

const DEFAULT_PREFS = {
  traditional: true,
  pinyin: true,
  english: true,
  audioOnly: false,
  autoSpeak: true,
  voice: "gemini:Kore",
  speed: "normal",
};

export function createDisplayController({ onChange }) {
  let prefs = { ...DEFAULT_PREFS };
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
    if (saved && typeof saved === "object") {
      prefs = { ...DEFAULT_PREFS, ...saved };
    }
  } catch {
    // Fall back to defaults if localStorage is unavailable or malformed.
  }

  let previousLayers = {
    traditional: prefs.traditional || true,
    pinyin: prefs.pinyin || true,
    english: prefs.english || true,
  };

  function persist() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
    } catch {
      // Ignore storage quota errors.
    }
  }

  function syncButtons() {
    const setBtn = (id, active) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.classList.toggle("active", Boolean(active));
      el.setAttribute("aria-pressed", String(Boolean(active)));
    };

    setBtn("toggleTraditional", !prefs.audioOnly && prefs.traditional);
    setBtn("togglePinyin", !prefs.audioOnly && prefs.pinyin);
    setBtn("toggleEnglish", !prefs.audioOnly && prefs.english);
    setBtn("toggleAudioOnly", prefs.audioOnly);
    setBtn("toggleAutoSpeak", prefs.autoSpeak);
  }

  function notify() {
    persist();
    syncButtons();
    onChange({ ...prefs });
  }

  function toggleLayer(layer) {
    if (prefs.audioOnly) {
      // Leaving audio-only mode turns on just the clicked layer (plus preserves intuitive UX).
      prefs.audioOnly = false;
      prefs.traditional = layer === "traditional";
      prefs.pinyin = layer === "pinyin";
      prefs.english = layer === "english";
    } else {
      prefs[layer] = !prefs[layer];
      if (!prefs.traditional && !prefs.pinyin && !prefs.english) {
        prefs.audioOnly = true;
      }
    }
    notify();
  }

  function toggleAudioOnly() {
    if (!prefs.audioOnly) {
      previousLayers = {
        traditional: prefs.traditional,
        pinyin: prefs.pinyin,
        english: prefs.english,
      };
      prefs.audioOnly = true;
    } else {
      prefs.audioOnly = false;
      const anySaved =
        previousLayers.traditional || previousLayers.pinyin || previousLayers.english;
      prefs.traditional = anySaved ? previousLayers.traditional : true;
      prefs.pinyin = anySaved ? previousLayers.pinyin : true;
      prefs.english = anySaved ? previousLayers.english : true;
    }
    notify();
  }

  function bindEvents() {
    document
      .getElementById("toggleTraditional")
      ?.addEventListener("click", () => toggleLayer("traditional"));
    document
      .getElementById("togglePinyin")
      ?.addEventListener("click", () => toggleLayer("pinyin"));
    document
      .getElementById("toggleEnglish")
      ?.addEventListener("click", () => toggleLayer("english"));
    document
      .getElementById("toggleAudioOnly")
      ?.addEventListener("click", toggleAudioOnly);
    document
      .getElementById("toggleAutoSpeak")
      ?.addEventListener("click", () => {
        prefs.autoSpeak = !prefs.autoSpeak;
        notify();
      });

    document.getElementById("voiceSelect")?.addEventListener("change", (e) => {
      prefs.voice = e.target.value;
      persist();
    });
    document.getElementById("speedSelect")?.addEventListener("change", (e) => {
      prefs.speed = e.target.value;
      persist();
    });
    syncButtons();
  }

  return {
    bindEvents,
    getPrefs: () => ({ ...prefs }),
    setVoice(voiceId) {
      prefs.voice = voiceId;
      persist();
    },
    isVisible(layer) {
      return !prefs.audioOnly && Boolean(prefs[layer]);
    },
    isAudioOnly() {
      return Boolean(prefs.audioOnly);
    },
  };
}
