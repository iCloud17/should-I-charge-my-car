// screenshotOcr.js - reads the words in a screenshot, on this phone. The OCR
// engine comes from this site's vendor/tesseract the first time it is used, and
// one worker is kept for the rest of the visit. Nothing leaves the phone.

const BASE = new URL("../vendor/tesseract/", import.meta.url);
let workerPromise = null;
let progressSink = null;

function getWorker() {
  if (!workerPromise) {
    workerPromise = import("../vendor/tesseract/tesseract.esm.min.js")
      .then(({ default: Tesseract }) =>
        Tesseract.createWorker("eng", 1, {
          workerPath: new URL("worker.min.js", BASE).href,
          corePath: new URL("core", BASE).href,
          langPath: new URL("lang", BASE).href,
          // A plain worker from this site, so the service worker can keep its
          // files for offline use; a blob worker may not be under its control.
          workerBlobURL: false,
          logger: (m) => progressSink?.(m),
        }),
      )
      .catch((err) => {
        workerPromise = null;
        throw err;
      });
  }
  return workerPromise;
}

// --- Offline -------------------------------------------------------------------
//
// The reader's files load the first time a screenshot is read, and the
// service worker keeps them in its cache, so later reads work with no signal.
// These say whether that has happened, and keep the files when it hasn't.

// The service worker's cache (CACHE in service-worker.js).
const APP_CACHE = "sicc";

// The engine build the reader's worker picks for this phone, by the same test
// its worker runs (tesseract.js 7.0.0): relaxed SIMD, then SIMD, then plain.
const WASM_SIMD = [
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11,
];
const WASM_RELAXED_SIMD = [
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 15, 1, 13, 0, 65, 1, 253, 15, 65, 2, 253, 15,
  253, 128, 2, 11,
];
function coreFile() {
  const supports = (bytes) => {
    try {
      return WebAssembly.validate(new Uint8Array(bytes));
    } catch {
      return false;
    }
  };
  if (supports(WASM_RELAXED_SIMD)) return "core/tesseract-core-relaxedsimd-lstm.wasm.js";
  if (supports(WASM_SIMD)) return "core/tesseract-core-simd-lstm.wasm.js";
  return "core/tesseract-core-lstm.wasm.js";
}

const readerFiles = () => ["worker.min.js", coreFile(), "lang/eng.traineddata.gz"].map((f) => new URL(f, BASE).href);

// True when every file the reader needs on this phone is kept for offline use.
export async function readerCached() {
  if (!globalThis.caches) return false;
  const found = await Promise.all(readerFiles().map((url) => caches.match(url)));
  return found.every(Boolean);
}

// Keep the reader's files for offline use, fetching only the ones not kept yet.
export async function keepReaderOffline() {
  const cache = await caches.open(APP_CACHE);
  for (const url of readerFiles()) {
    if (!(await caches.match(url))) await cache.add(url);
  }
}

async function decode(blob) {
  if (typeof createImageBitmap === "function") {
    try {
      return await createImageBitmap(blob);
    } catch {
      /* fall back to an <img> */
    }
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

// OCR reads dark text on a light page best, at a decent size. Small images are
// enlarged, and a dark-mode screenshot is turned into dark text on light.
export async function prepareImage(blob) {
  const img = await decode(blob);
  const w = img.width,
    h = img.height;
  const scale = Math.min(Math.max(1, 1600 / w), 4000 / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  img.close?.();
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const px = data.data;
  let sum = 0;
  for (let i = 0; i < px.length; i += 4) {
    const y = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
    px[i] = px[i + 1] = px[i + 2] = y;
    sum += y;
  }
  if (sum / (px.length / 4) < 110) {
    for (let i = 0; i < px.length; i += 4) px[i] = px[i + 1] = px[i + 2] = 255 - px[i];
  }
  ctx.putImageData(data, 0, 0);
  return canvas;
}

// The text in an image. `onProgress(0..1, stage)` follows the engine's own
// progress: "loading" while it downloads or starts, then "reading".
export async function readImageText(blob, onProgress) {
  progressSink = (m) => {
    if (!onProgress || typeof m?.progress !== "number") return;
    onProgress(m.progress, m.status === "recognizing text" ? "reading" : "loading");
  };
  try {
    const [worker, image] = await Promise.all([getWorker(), prepareImage(blob)]);
    const { data } = await worker.recognize(image);
    return data.text || "";
  } finally {
    progressSink = null;
  }
}
