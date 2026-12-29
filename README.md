# TaiTalk — Taiwan Mandarin Speaking Studio

A modern, responsive web application for practicing natural, everyday **Taiwan Mandarin (台灣華語)** from any uploaded **PDF, JPG, PNG** file or **live webcam photo**.

## Features

1. **Flexible Input Methods**
   - Drag-and-drop or browse for **PDF**, **JPG**, or **PNG** files (up to 15 MB).
   - Capture photos directly from a **live webcam feed** with camera flip (front/back), mirror preview, snapshot review, and retake controls.
   - Four built-in **Taiwan sample scenarios** (*Taipei Night Market Menu*, *Bubble Tea Shop Order*, *Taipei MRT Station Sign*, and *Taiwan 7-ELEVEN Counter*) so you can practice immediately without uploading a file.

2. **AI Conversation Partner (Voice In & Voice Out)**
   - Stays in character based on your uploaded document or captured photo (e.g., night market vendor, barista, MRT clerk, or friendly tutor).
   - Uses authentic **Taiwan Mandarin (`zh-TW`) neural voices** via `edge-tts` (`Hsiao-Chen`, `Hsiao-Yu`, and `Yun-Jhe`) with adjustable speed (`0.8×`, `1.0×`, `1.15×`), auto-speak, replay, and automatic fallback to browser `SpeechSynthesis`.
   - Accepts **spoken microphone input** (`zh-TW` via Web Speech API) with live interim transcript preview, plus keyboard/text input fallback and concise Taiwan phrasing tips.

3. **Toggleable Display Options (Live During Playback)**
   - **Traditional Chinese (`繁`)** — show or hide characters.
   - **Pinyin (`P`)** — show or hide tone-marked Hanyu Pinyin.
   - **English (`En`)** — show or hide English translations and usage notes.
   - **Audio Only** — one-click preset that hides all text for pure listening comprehension (with per-card **Peek** reveal buttons).

4. **Daily Conversation Generator (with Difficulty Levels)**
   - Automatically builds 8–10 practical, everyday Taiwan Mandarin conversational sentences derived from your file or photo, complete with categories, difficulty badges (`Easy`, `Medium`, `Difficult`), and Taiwan usage notes.
   - Choose a difficulty next to **Generate More Sentences**:
     - **Easy** — strictly uses vocabulary and content from the uploaded file/photo.
     - **Medium** — combines the file's content with new everyday Taiwan Mandarin vocabulary.
     - **Difficult** — completely new, more complex everyday expressions inspired by the topic.
   - Automatically deduplicates against existing cards, shows a button loading spinner, appends new sentences smoothly, and handles temporary errors (e.g., HTTP 503 / 429) with an inline **Retry** banner.

5. **PDF & File Upload Usage Indicator**
   - Tracks every successful PDF, JPG, PNG, and webcam upload persistently in `data/upload_usage.json`.
   - Displays **Uploads today**, **remaining count**, progress bar, and **Max file size: 20 MB** right beside the upload controls.
   - Auto-resets daily at **00:00 Pacific Time (PT)** (PST/PDT DST-aware), with a manual **Reset Counter** button and configurable **`MAX_DAILY_PDF_UPLOADS`** setting (default `20`).
   - Shows clear warnings when approaching or reaching the configured quota or when Gemini returns **HTTP 429**.

6. **Custom Branding**
   - Includes a custom **TaiTalk** brand logo (`static/assets/logo.png` & `logo.svg`) and matching multi-format browser favicon (`favicon.svg`, `favicon-32.png`, `apple-touch-icon.png`, and `favicon.ico`).

## Project Structure

```text
taiwan-mandarin-studio/
├── backend/
│   ├── config.py            # Environment settings, voices, and Gemini model catalog
│   ├── document_utils.py    # Validation, pypdf text extraction, image optimization
│   ├── fallback_service.py  # Curated Taiwan scenarios & offline fallback engine
│   ├── gemini_service.py    # google-genai multimodal analysis & conversation partner
│   ├── main.py              # FastAPI routes and static asset serving
│   └── tts_service.py       # Neural zh-TW TTS service with LRU caching
├── static/
│   ├── assets/              # Custom logo & matching favicon set
│   ├── css/styles.css       # Editorial ivory & Formosan jade responsive theme
│   ├── js/
│   │   ├── api.js           # Backend fetch wrappers
│   │   ├── app.js           # Main UI controller & session state
│   │   ├── capture.js       # Upload & live webcam capture
│   │   ├── speech.js        # TTS playback & Web Speech STT (zh-TW)
│   │   └── toggles.js       # Display & audio-only toggle state
│   └── index.html           # Single-page application shell
├── .env.example             # Optional environment variables template
├── requirements.txt         # Python dependencies
├── run.py                   # Python server launcher (auto-opens browser)
└── start.bat                # One-click Windows launcher
```

## Running Locally

### Quick Start (Windows)

Double-click **`start.bat`**, or run in PowerShell:

```powershell
cd "C:\Users\Marnie Jossef\Desktop\ai finals\taiwan-mandarin-studio"
.\start.bat
```

The app opens automatically at **`http://127.0.0.1:8000`**.

### Manual Start

```powershell
cd "C:\Users\Marnie Jossef\Desktop\ai finals\taiwan-mandarin-studio"
.\.venv\Scripts\python.exe run.py
```

If you ever need to recreate the virtual environment from scratch:

```powershell
"C:\Users\Marnie Jossef\Desktop\ai finals\Python314\python.exe" -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
```

## Optional: Enable Full Gemini AI Vision & Dynamic Chat

Out of the box, TaiTalk runs smoothly in **Offline Fallback Mode** using curated Taiwan scenarios, `pypdf` text extraction, `pypinyin`, and neural `zh-TW` voices.

To unlock full multimodal reading of any photo, menu, sign, or scanned PDF plus dynamic AI conversation:

1. Create a Gemini API key in [Google AI Studio](https://aistudio.google.com/app/apikey).
2. Click **Settings** in the top-right corner of TaiTalk, paste your key, choose a model (default: `gemini-3.8-flash`), and click **Save Settings**.
   - Check **"Save key to local `.env` file"** if you want it remembered across restarts.
   - Alternatively, copy `.env.example` to `.env` and fill in `GEMINI_API_KEY=...`.

## Optional: Enable Firebase Sign-In & Upload History

TaiTalk works out of the box in **Guest Mode** (no account required). To let users sign in (Email/Password & Google), view their profile, and save/revisit past uploads across sessions:

1. Go to the [Firebase Console](https://console.firebase.google.com/) and create a new project.
2. In **Project settings → General → Your apps**, click **Add app (`</>`)** to register a Web app and copy the `firebaseConfig` values.
3. Enable **Authentication → Sign-in method**:
   - Turn on **Email/Password**.
   - Turn on **Google**.
   - Under **Authentication → Settings → Authorized domains**, ensure `127.0.0.1` and `localhost` are listed.
4. Create a **Cloud Firestore** database (Production mode) and apply these user-scoped rules so users can only access their own history:
   ```text
   rules_version = '2';
   service cloud.firestore {
     match /databases/{database}/documents {
       match /users/{userId}/{document=**} {
         allow read, write: if request.auth != null && request.auth.uid == userId;
       }
     }
   }
   ```
5. *(Optional)* Enable **Firebase Storage** to store original uploaded images/PDFs (up to 10 MB per saved file) with user-scoped rules:
   ```text
   rules_version = '2';
   service firebase.storage {
     match /b/{bucket}/o {
       match /users/{userId}/{allPaths=**} {
         allow read, write: if request.auth != null && request.auth.uid == userId;
       }
     }
   }
   ```
6. Paste your keys into `.env` (see `.env.example`):
   ```env
   FIREBASE_API_KEY=...
   FIREBASE_AUTH_DOMAIN=...
   FIREBASE_PROJECT_ID=...
   FIREBASE_STORAGE_BUCKET=...
   FIREBASE_MESSAGING_SENDER_ID=...
   FIREBASE_APP_ID=...
   FIREBASE_MEASUREMENT_ID=...
   ```
7. Restart TaiTalk. The **Sign In** and **History** buttons in the header will automatically connect to your Firebase project.

## Keyboard Shortcuts (Inside Practice Studio)

| Key | Action |
| --- | --- |
| `M` | Toggle microphone recording (`zh-TW`) |
| `Space` | Replay the most recent AI spoken line (when not typing) |
| `Esc` | Immediately stop AI speaking |

## Browser Notes

- **Microphone voice input** (`SpeechRecognition` with `zh-TW`) works best in **Google Chrome** or **Microsoft Edge**. Typing is always available as a fallback.
- **Live webcam capture** requires granting camera permission in your browser when prompted. (`http://127.0.0.1:8000` and `http://localhost:8000` are treated as secure origins by modern browsers.)
