/**
 * Firebase integration module (Auth, Cloud Firestore, and optional Storage).
 * Loaded lazily from the official Google CDN so TaiTalk requires zero build step.
 * Falls back cleanly to Guest Mode when Firebase keys are not configured in .env.
 */

const FIREBASE_VERSION = "13.5.1";
const CDN_BASE = `https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}`;

let sdk = null;
let app = null;
let auth = null;
let db = null;
let storage = null;
let currentUser = null;
let configured = false;
let storageEnabled = false;
let authReady = false;
let authReadyPromise = null;
let authListeners = new Set();

async function loadFirebaseModules() {
  if (sdk) return sdk;
  const [appMod, authMod, fsMod, storageMod] = await Promise.all([
    import(`${CDN_BASE}/firebase-app.js`),
    import(`${CDN_BASE}/firebase-auth.js`),
    import(`${CDN_BASE}/firebase-firestore.js`),
    import(`${CDN_BASE}/firebase-storage.js`),
  ]);
  sdk = { appMod, authMod, fsMod, storageMod };
  return sdk;
}

function notifyListeners() {
  for (const cb of authListeners) {
    try {
      cb(currentUser);
    } catch {
      // Ignore individual subscriber errors.
    }
  }
}

function mapAuthError(err) {
  const code = err?.code || "";
  const map = {
    "auth/invalid-email": "Please enter a valid email address.",
    "auth/user-not-found": "No account found with this email. Would you like to create a new account?",
    "auth/wrong-password": "Incorrect password. Please try again.",
    "auth/invalid-credential": "No account found with this email (or incorrect password). Would you like to create a new account?",
    "auth/email-already-in-use": "An account with this email already exists. Try logging in instead.",
    "auth/weak-password": "Password must be at least 6 characters long.",
    "auth/popup-closed-by-user": "Sign-in popup was closed before completing.",
    "auth/popup-blocked": "Popup was blocked by your browser. Please allow popups for this site.",
    "auth/unauthorized-domain": "Add this domain (e.g. 127.0.0.1 or localhost) in Firebase Console → Authentication → Settings → Authorized domains.",
    "auth/operation-not-allowed": "Enable this sign-in provider in Firebase Console → Authentication → Sign-in method.",
    "auth/requires-recent-login": "For security, please verify your identity before deleting your account.",
  };
  return map[code] || err?.message || "Authentication failed. Please try again.";
}

function makeAuthError(err) {
  const wrapped = new Error(mapAuthError(err));
  wrapped.code = err?.code || "";
  return wrapped;
}

/**
 * Initialize Firebase from config returned by GET /api/config.
 * Safe to call when Firebase is not configured (returns enabled: false).
 */
export async function initFirebase(firebaseMeta) {
  if (!firebaseMeta?.enabled || !firebaseMeta?.config) {
    configured = false;
    storageEnabled = false;
    notifyListeners();
    return { enabled: false };
  }

  try {
    const mods = await loadFirebaseModules();
    app = mods.appMod.initializeApp(firebaseMeta.config);
    auth = mods.authMod.getAuth(app);
    db = mods.fsMod.getFirestore(app);
    storageEnabled = Boolean(firebaseMeta.storage_enabled);
    if (storageEnabled) {
      storage = mods.storageMod.getStorage(app);
    }
    configured = true;

    // Wait for the initial Firebase auth check (with a 3s safety cap) so we know
    // whether to show the Login/Sign Up page first without flashing the Home view.
    authReadyPromise = new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          authReady = true;
          currentUser = auth?.currentUser || currentUser || null;
          resolve(currentUser);
        }
      }, 3000);
      mods.authMod.onAuthStateChanged(auth, (user) => {
        currentUser = user || auth?.currentUser || null;
        authReady = true;
        notifyListeners();
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(currentUser);
        }
      });
    });
    await authReadyPromise;
    return { enabled: true, storageEnabled, user: currentUser };
  } catch (err) {
    console.warn("Firebase initialization failed — falling back to Guest Mode.", err);
    configured = false;
    notifyListeners();
    return { enabled: false, error: err?.message };
  }
}

export function isFirebaseConfigured() {
  return configured;
}

export function isAuthReady() {
  return authReady;
}

export async function waitForAuthReady() {
  if (!configured || !auth) return currentUser;
  if (typeof auth.authStateReady === "function") {
    try {
      await auth.authStateReady();
      currentUser = auth.currentUser || currentUser || null;
      authReady = true;
    } catch {
      // Fall back to tracked promise below.
    }
  } else if (authReadyPromise) {
    await authReadyPromise;
  }
  return auth.currentUser || currentUser || null;
}

export function getCurrentUser() {
  // Prefer live SDK auth.currentUser so state is never stale after reloads or popups.
  return auth?.currentUser || currentUser || null;
}

/** Return the signed-in user's fresh Firebase ID token for backend verification. */
export async function getIdToken(forceRefresh = false) {
  if (!configured || !auth) return null;
  let user = auth.currentUser;
  if (!user) {
    user = await waitForAuthReady();
  }
  if (!user) return null;
  try {
    return await user.getIdToken(forceRefresh);
  } catch (err) {
    console.warn("Could not retrieve Firebase ID token:", err?.code || err?.message);
    return null;
  }
}

export function onAuthChange(callback) {
  authListeners.add(callback);
  return () => authListeners.delete(callback);
}

export async function signUpWithEmail({ email, password, displayName }) {
  if (!configured) throw new Error("Firebase is not configured yet. Add your Firebase keys in .env first.");
  try {
    const cred = await sdk.authMod.createUserWithEmailAndPassword(auth, email, password);
    if (displayName && displayName.trim()) {
      await sdk.authMod.updateProfile(cred.user, { displayName: displayName.trim() });
      currentUser = { ...cred.user, displayName: displayName.trim() };
      notifyListeners();
    }
    return cred.user;
  } catch (err) {
    throw makeAuthError(err);
  }
}

export async function signInWithEmail({ email, password }) {
  if (!configured) throw new Error("Firebase is not configured yet. Add your Firebase keys in .env first.");
  try {
    const cred = await sdk.authMod.signInWithEmailAndPassword(auth, email, password);
    return cred.user;
  } catch (err) {
    throw makeAuthError(err);
  }
}

export async function signInWithGoogle() {
  if (!configured) throw new Error("Firebase is not configured yet. Add your Firebase keys in .env first.");
  try {
    const provider = new sdk.authMod.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: "select_account" });
    const cred = await sdk.authMod.signInWithPopup(auth, provider);
    return cred.user;
  } catch (err) {
    throw makeAuthError(err);
  }
}

export async function signOutUser() {
  if (!configured || !auth) return;
  await sdk.authMod.signOut(auth);
}

/** Inspect which sign-in providers are linked to the current Firebase user. */
export function getUserAuthProviders() {
  const user = auth?.currentUser;
  const ids = (user?.providerData || []).map((p) => p.providerId);
  return {
    hasPassword: ids.includes("password"),
    hasGoogle: ids.includes("google.com"),
    ids,
  };
}

/** Re-authenticate the current user before sensitive actions like account deletion. */
export async function reauthenticateCurrentUser({ password = "", useGoogle = false } = {}) {
  if (!configured || !auth?.currentUser) {
    throw new Error("You must be signed in to verify your identity.");
  }
  const user = auth.currentUser;
  try {
    if (useGoogle) {
      const provider = new sdk.authMod.GoogleAuthProvider();
      provider.setCustomParameters({ prompt: "select_account" });
      await sdk.authMod.reauthenticateWithPopup(user, provider);
    } else {
      if (!user.email || !password) {
        throw new Error("Please enter your password to confirm.");
      }
      const cred = sdk.authMod.EmailAuthProvider.credential(user.email, password);
      await sdk.authMod.reauthenticateWithCredential(user, cred);
    }
  } catch (err) {
    throw makeAuthError(err);
  }
}

/** Delete all saved Firestore history docs & Storage uploads for the current user. */
async function deleteAllUserData(uid) {
  if (!db || !uid) return;
  const historyCol = sdk.fsMod.collection(db, "users", uid, "history");
  const snap = await sdk.fsMod.getDocs(historyCol);
  for (const docSnap of snap.docs) {
    const data = docSnap.data() || {};
    if (storageEnabled && storage && data.storage_path) {
      try {
        await sdk.storageMod.deleteObject(sdk.storageMod.ref(storage, data.storage_path));
      } catch {
        // Ignore missing Storage objects so cleanup completes.
      }
    }
    await sdk.fsMod.deleteDoc(docSnap.ref);
  }
}

/**
 * Permanently delete the signed-in user's saved data and Firebase Auth account.
 * Throws a wrapped error with `.code === "auth/requires-recent-login"` if re-auth is needed.
 */
export async function deleteCurrentUserAccount({ password = "", useGoogle = false } = {}) {
  if (!configured || !auth?.currentUser) {
    throw new Error("No signed-in account found.");
  }
  const user = auth.currentUser;
  const uid = user.uid;

  // Perform explicit re-authentication first if supplied.
  if (useGoogle || password) {
    await reauthenticateCurrentUser({ password, useGoogle });
  }

  // Delete Auth account first? No — delete user data while still authenticated,
  // unless we want to verify recent-login first. Do a lightweight data wipe ONLY
  // after re-auth succeeded, or catch requires-recent-login cleanly without losing data!
  // Check token auth_time freshness: if older than 4 minutes and no re-auth was passed,
  // try deleteUser only after checking? Better: if user didn't re-auth, check auth_time.
  try {
    if (!useGoogle && !password) {
      const tokenRes = await user.getIdTokenResult();
      const authTimeMs = Date.parse(tokenRes?.authTime || "");
      const ageMs = Number.isFinite(authTimeMs) ? Date.now() - authTimeMs : Infinity;
      if (ageMs > 4 * 60 * 1000) {
        const err = new Error("For security, please verify your identity before deleting your account.");
        err.code = "auth/requires-recent-login";
        throw err;
      }
    }
  } catch (err) {
    if (err?.code === "auth/requires-recent-login") {
      throw err;
    }
  }

  // Clean up Firestore history & Storage files while user is still authenticated.
  try {
    await deleteAllUserData(uid);
  } catch (err) {
    console.warn("Could not remove all user history before deletion:", err?.message);
  }

  try {
    await sdk.authMod.deleteUser(user);
    currentUser = null;
    notifyListeners();
    return { deleted: true };
  } catch (err) {
    throw makeAuthError(err);
  }
}

/** Create a small compressed JPEG data URL thumbnail for fast history list rendering. */
async function buildThumbnailDataUrl(file) {
  if (!file || !(file.type?.startsWith("image/") || /\.(jpg|jpeg|png)$/i.test(file.name || ""))) {
    return null;
  }
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const maxDim = 260;
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/jpeg", 0.65));
      } catch {
        resolve(null);
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    img.src = url;
  });
}

/**
 * Save an analyzed upload session into Cloud Firestore (+ optional Firebase Storage).
 * Returns the created Firestore document ID, or null if skipped.
 */
export async function saveUploadToHistory({ file, sessionData, sentences }) {
  if (!configured || !currentUser || !db) return null;
  const uid = currentUser.uid;
  const safeName = (file?.name || "upload").replace(/[^\w.\-() ]+/g, "_");
  const isPdf = file?.type === "application/pdf" || /\.pdf$/i.test(safeName);
  const isWebcam = /^webcam-/i.test(safeName);
  const kind = isPdf ? "pdf" : isWebcam ? "webcam" : "image";

  let fileUrl = null;
  let storagePath = null;

  // Attempt Firebase Storage upload when bucket is configured and file is <= 10 MB.
  if (storageEnabled && storage && file && file.size <= 10 * 1024 * 1024) {
    try {
      const path = `users/${uid}/uploads/${Date.now()}_${safeName}`;
      const storageRef = sdk.storageMod.ref(storage, path);
      await sdk.storageMod.uploadBytes(storageRef, file, {
        contentType: file.type || (isPdf ? "application/pdf" : "image/jpeg"),
      });
      fileUrl = await sdk.storageMod.getDownloadURL(storageRef);
      storagePath = path;
    } catch (err) {
      // Non-fatal: still save the full session & thumbnail in Firestore.
      console.warn("Firebase Storage upload skipped:", err?.message);
    }
  }

  const thumbnailDataUrl = await buildThumbnailDataUrl(file);
  const historyCol = sdk.fsMod.collection(db, "users", uid, "history");
  const docPayload = {
    filename: file?.name || sessionData.scene_title || "Upload",
    kind,
    scene_title: sessionData.scene_title || "Taiwan Mandarin Practice",
    source_label: sessionData.source_label || `Uploaded · ${file?.name || "file"}`,
    scene_summary: sessionData.scene_summary || "",
    extracted_preview: sessionData.extracted_preview || "",
    partner_name: sessionData.partner_name || "Xiao-Yu (小宇)",
    partner_role: sessionData.partner_role || "Taiwan Mandarin speaking partner",
    opening_turn: sessionData.opening_turn || {},
    key_vocabulary: sessionData.key_vocabulary || [],
    sentences: (sentences || sessionData.sentences || []).map(({ id, ...rest }) => rest),
    mode: sessionData.mode || "offline",
    model: sessionData.model || "",
    file_url: fileUrl,
    storage_path: storagePath,
    thumbnail_data_url: thumbnailDataUrl,
    created_at: sdk.fsMod.serverTimestamp(),
  };

  const docRef = await sdk.fsMod.addDoc(historyCol, docPayload);
  return docRef.id;
}

/** Keep a saved history entry updated when the user generates more sentences. */
export async function updateHistorySentences(historyId, sentences) {
  if (!configured || !currentUser || !db || !historyId) return;
  const docRef = sdk.fsMod.doc(db, "users", currentUser.uid, "history", historyId);
  await sdk.fsMod.updateDoc(docRef, {
    sentences: (sentences || []).map(({ id, ...rest }) => rest),
    updated_at: sdk.fsMod.serverTimestamp(),
  });
}

/** Load the signed-in user's past uploads ordered newest first. */
export async function fetchUserHistory() {
  if (!configured || !currentUser || !db) return [];
  const historyCol = sdk.fsMod.collection(db, "users", currentUser.uid, "history");
  const q = sdk.fsMod.query(historyCol, sdk.fsMod.orderBy("created_at", "desc"));
  const snap = await sdk.fsMod.getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

/** Delete an individual history record (and its Storage file if present). */
export async function deleteHistoryItem(item) {
  if (!configured || !currentUser || !db || !item?.id) return;
  if (storageEnabled && storage && item.storage_path) {
    try {
      const storageRef = sdk.storageMod.ref(storage, item.storage_path);
      await sdk.storageMod.deleteObject(storageRef);
    } catch {
      // Ignore missing storage object errors so Firestore deletion still succeeds.
    }
  }
  const docRef = sdk.fsMod.doc(db, "users", currentUser.uid, "history", item.id);
  await sdk.fsMod.deleteDoc(docRef);
}
