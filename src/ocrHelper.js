/** Client-side Screenshot OCR Helper using Tesseract.js with auto dark-mode inversion & recruiter email cleanup. */
import { isValidRecruiterEmail } from "../lib/spamFilter.js";

let workerPromise = null;

async function getOcrWorker(onProgress) {
  if (!workerPromise) {
    workerPromise = (async () => {
      const { createWorker } = await import("tesseract.js");
      const worker = await createWorker("eng", 1, {
        logger: (m) => {
          if (typeof onProgress === "function" && m?.status) {
            const pct = typeof m.progress === "number" ? Math.round(m.progress * 100) : null;
            onProgress(m.status, pct);
          }
        },
      });
      return worker;
    })().catch((err) => {
      workerPromise = null;
      throw err;
    });
  }
  return workerPromise;
}

/**
 * Preprocess screenshot on an offscreen canvas:
 * - Upscale small images / cap huge ones to ~1600px wide for fast accurate OCR
 * - Detect dark-mode screenshots (LinkedIn/WhatsApp dark theme) and auto-invert to dark text on white
 * - Boost contrast slightly so '@' and small email letters read sharply
 */
async function preprocessScreenshot(file) {
  const bitmap = await createImageBitmap(file);
  const targetWidth = Math.max(900, Math.min(1800, bitmap.width * (bitmap.width < 900 ? 2 : 1)));
  const scale = targetWidth / bitmap.width;
  const w = Math.round(bitmap.width * scale);
  const h = Math.round(bitmap.height * scale);

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close?.();

  const imgData = ctx.getImageData(0, 0, w, h);
  const d = imgData.data;

  // Measure average luminance to detect dark-mode screenshots
  let lumSum = 0;
  const sampleStep = 16;
  let samples = 0;
  for (let i = 0; i < d.length; i += 4 * sampleStep) {
    lumSum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    samples += 1;
  }
  const isDarkMode = samples > 0 && lumSum / samples < 115;

  for (let i = 0; i < d.length; i += 4) {
    let gray = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    if (isDarkMode) gray = 255 - gray;
    // Gentle contrast stretch
    gray = Math.max(0, Math.min(255, (gray - 128) * 1.25 + 128));
    d[i] = gray;
    d[i + 1] = gray;
    d[i + 2] = gray;
  }
  ctx.putImageData(imgData, 0, 0);
  return canvas;
}

/**
 * Clean common OCR email artifacts (e.g. "hr @ company,com" -> "hr@company.com")
 * and return the first valid recruiter email found.
 */
export function extractRecruiterEmailFromOcrText(rawText, ownEmail = "") {
  const normalized = String(rawText || "")
    .replace(/\s*@\s*/g, "@")
    .replace(/@([A-Za-z0-9-]+)\s*,\s*(com|in|co\.in|org|net|io|ai|tech|edu)\b/gi, "@$1.$2")
    .replace(/@([A-Za-z0-9.-]+)\s+\.\s*(com|in|co\.in|org|net|io|ai|tech|edu)\b/gi, "@$1.$2");

  const matches = normalized.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || [];
  for (const addr of matches) {
    const clean = addr.replace(/^[.,;:]+|[.,;:]+$/g, "");
    if (isValidRecruiterEmail(clean, ownEmail, { allowManual: true })) {
      return clean;
    }
  }
  return "";
}

export async function extractTextFromScreenshot(file, ownEmail = "", onProgress = null) {
  if (typeof onProgress === "function") onProgress("Preparing screenshot...", 10);
  const canvas = await preprocessScreenshot(file);
  if (typeof onProgress === "function") onProgress("Loading OCR engine...", 25);

  const worker = await getOcrWorker((status, pct) => {
    if (typeof onProgress !== "function") return;
    if (status === "recognizing text" && pct !== null) {
      onProgress(`Reading text from screenshot... ${pct}%`, Math.max(30, pct));
    } else if (status.includes("loading")) {
      onProgress("Loading OCR language data...", 25);
    }
  });

  const { data } = await worker.recognize(canvas);
  const text = String(data?.text || "")
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  const email = extractRecruiterEmailFromOcrText(text, ownEmail);
  return { text, email };
}
