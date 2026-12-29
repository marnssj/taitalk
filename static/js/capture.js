/**
 * File upload (PDF, JPG, PNG) and live webcam photo capture manager.
 */

const ALLOWED_EXTENSIONS = [".pdf", ".jpg", ".jpeg", ".png"];
let maxUploadMb = 20;

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function createCaptureController({ onAnalyze, onToast }) {
  let selectedFile = null;
  let previewObjectUrl = null;
  let webcamStream = null;
  let capturedFile = null;
  let facingMode = "environment";

  // DOM refs
  const tabButtons = document.querySelectorAll(".tab-btn");
  const uploadPanel = document.getElementById("uploadPanel");
  const cameraPanel = document.getElementById("cameraPanel");

  const dropzone = document.getElementById("dropzone");
  const fileInput = document.getElementById("fileInput");
  const dropzoneEmpty = document.getElementById("dropzoneEmpty");
  const dropzonePreview = document.getElementById("dropzonePreview");
  const filePreviewImg = document.getElementById("filePreviewImg");
  const pdfPreviewBadge = document.getElementById("pdfPreviewBadge");
  const previewFileName = document.getElementById("previewFileName");
  const previewFileSize = document.getElementById("previewFileSize");
  const clearFileBtn = document.getElementById("clearFileBtn");
  const analyzeUploadBtn = document.getElementById("analyzeUploadBtn");

  const videoEl = document.getElementById("webcamVideo");
  const canvasEl = document.getElementById("webcamCanvas");
  const capturedPhotoEl = document.getElementById("capturedPhoto");
  const cameraPlaceholder = document.getElementById("cameraPlaceholder");
  const cameraStatusText = document.getElementById("cameraStatusText");
  const startCameraBtn = document.getElementById("startCameraBtn");
  const liveControls = document.getElementById("cameraLiveControls");
  const reviewControls = document.getElementById("cameraReviewControls");
  const switchCameraBtn = document.getElementById("switchCameraBtn");
  const capturePhotoBtn = document.getElementById("capturePhotoBtn");
  const stopCameraBtn = document.getElementById("stopCameraBtn");
  const retakePhotoBtn = document.getElementById("retakePhotoBtn");
  const analyzePhotoBtn = document.getElementById("analyzePhotoBtn");

  function revokePreviewUrl() {
    if (previewObjectUrl) {
      URL.revokeObjectURL(previewObjectUrl);
      previewObjectUrl = null;
    }
  }

  function validateFile(file) {
    if (!file) return false;
    const lower = (file.name || "").toLowerCase();
    const okExt = ALLOWED_EXTENSIONS.some((ext) => lower.endsWith(ext));
    if (!okExt) {
      onToast("Please upload a PDF, JPG, or PNG file.", "error");
      return false;
    }
    if (file.size > maxUploadMb * 1024 * 1024) {
      onToast(`File exceeds the ${maxUploadMb} MB limit.`, "error");
      return false;
    }
    return true;
  }

  function setSelectedFile(file) {
    if (!validateFile(file)) return;
    revokePreviewUrl();
    selectedFile = file;

    previewFileName.textContent = file.name;
    previewFileSize.textContent = formatBytes(file.size);
    dropzoneEmpty.classList.add("hidden");
    dropzonePreview.classList.remove("hidden");

    if (file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf")) {
      filePreviewImg.classList.add("hidden");
      pdfPreviewBadge.classList.remove("hidden");
    } else {
      previewObjectUrl = URL.createObjectURL(file);
      filePreviewImg.src = previewObjectUrl;
      filePreviewImg.classList.remove("hidden");
      pdfPreviewBadge.classList.add("hidden");
    }

    analyzeUploadBtn.disabled = false;
  }

  function clearSelectedFile(event) {
    event?.stopPropagation();
    revokePreviewUrl();
    selectedFile = null;
    fileInput.value = "";
    filePreviewImg.src = "";
    filePreviewImg.classList.add("hidden");
    pdfPreviewBadge.classList.add("hidden");
    dropzonePreview.classList.add("hidden");
    dropzoneEmpty.classList.remove("hidden");
    analyzeUploadBtn.disabled = true;
  }

  function stopCamera() {
    if (webcamStream) {
      webcamStream.getTracks().forEach((t) => t.stop());
      webcamStream = null;
    }
    videoEl.srcObject = null;
    videoEl.classList.add("hidden");
    liveControls.classList.add("hidden");
    if (!capturedFile) {
      cameraPlaceholder.classList.remove("hidden");
    }
  }

  async function startCamera() {
    if (!navigator.mediaDevices?.getUserMedia) {
      cameraStatusText.textContent =
        "Live webcam access is not supported in this browser. Try Chrome, Edge, or uploading a photo.";
      onToast("Webcam API unavailable in this browser.", "error");
      return;
    }
    stopCamera();
    capturedFile = null;
    capturedPhotoEl.classList.add("hidden");
    reviewControls.classList.add("hidden");

    try {
      webcamStream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: facingMode },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });
      videoEl.srcObject = webcamStream;
      videoEl.classList.toggle("mirrored", facingMode === "user");
      cameraPlaceholder.classList.add("hidden");
      videoEl.classList.remove("hidden");
      liveControls.classList.remove("hidden");
    } catch (err) {
      cameraPlaceholder.classList.remove("hidden");
      cameraStatusText.textContent =
        err.name === "NotAllowedError"
          ? "Camera permission denied. Allow camera access in your browser and try again."
          : "No camera found or camera is in use by another app.";
      onToast("Could not access webcam.", "error");
    }
  }

  function captureSnapshot() {
    if (!webcamStream || !videoEl.videoWidth) return;
    canvasEl.width = videoEl.videoWidth;
    canvasEl.height = videoEl.videoHeight;
    const ctx = canvasEl.getContext("2d");
    if (facingMode === "user") {
      ctx.translate(canvasEl.width, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(videoEl, 0, 0, canvasEl.width, canvasEl.height);

    canvasEl.toBlob(
      (blob) => {
        if (!blob) {
          onToast("Failed to capture photo.", "error");
          return;
        }
        const timestamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
        capturedFile = new File([blob], `webcam-${timestamp}.jpg`, { type: "image/jpeg" });

        const dataUrl = canvasEl.toDataURL("image/jpeg", 0.9);
        capturedPhotoEl.src = dataUrl;
        capturedPhotoEl.classList.remove("hidden");
        stopCamera();
        cameraPlaceholder.classList.add("hidden");
        reviewControls.classList.remove("hidden");
      },
      "image/jpeg",
      0.92
    );
  }

  function switchTab(tabName) {
    tabButtons.forEach((btn) => {
      const isActive = btn.dataset.tab === tabName;
      btn.classList.toggle("active", isActive);
      btn.setAttribute("aria-selected", String(isActive));
    });
    uploadPanel.classList.toggle("active", tabName === "upload");
    cameraPanel.classList.toggle("active", tabName === "camera");
    if (tabName !== "camera") {
      stopCamera();
    }
  }

  function bindEvents() {
    tabButtons.forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });

    dropzone.addEventListener("click", () => fileInput.click());
    dropzone.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        fileInput.click();
      }
    });
    fileInput.addEventListener("change", () => {
      if (fileInput.files?.[0]) setSelectedFile(fileInput.files[0]);
    });

    ["dragenter", "dragover"].forEach((evt) => {
      dropzone.addEventListener(evt, (e) => {
        e.preventDefault();
        dropzone.classList.add("dragover");
      });
    });
    ["dragleave", "drop"].forEach((evt) => {
      dropzone.addEventListener(evt, (e) => {
        e.preventDefault();
        dropzone.classList.remove("dragover");
      });
    });
    dropzone.addEventListener("drop", (e) => {
      const file = e.dataTransfer?.files?.[0];
      if (file) setSelectedFile(file);
    });

    clearFileBtn.addEventListener("click", clearSelectedFile);
    analyzeUploadBtn.addEventListener("click", () => {
      if (selectedFile) {
        onAnalyze(selectedFile, previewObjectUrl);
      }
    });

    startCameraBtn.addEventListener("click", startCamera);
    switchCameraBtn.addEventListener("click", () => {
      facingMode = facingMode === "environment" ? "user" : "environment";
      startCamera();
    });
    capturePhotoBtn.addEventListener("click", captureSnapshot);
    stopCameraBtn.addEventListener("click", () => {
      capturedFile = null;
      stopCamera();
    });
    retakePhotoBtn.addEventListener("click", () => {
      capturedFile = null;
      capturedPhotoEl.classList.add("hidden");
      reviewControls.classList.add("hidden");
      startCamera();
    });
    analyzePhotoBtn.addEventListener("click", () => {
      if (capturedFile) {
        onAnalyze(capturedFile, capturedPhotoEl.src);
      }
    });
  }

  return {
    bindEvents,
    stopCamera,
    setMaxUploadMb(mb) {
      if (Number.isFinite(mb) && mb > 0) {
        maxUploadMb = mb;
      }
    },
    reset() {
      stopCamera();
      capturedFile = null;
      capturedPhotoEl.classList.add("hidden");
      reviewControls.classList.add("hidden");
      cameraPlaceholder.classList.remove("hidden");
    },
  };
}
