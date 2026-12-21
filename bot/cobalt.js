import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import ffmpegPath from "ffmpeg-static";

const execFileAsync = promisify(execFile);

export const COBALT_API_URL = (process.env.COBALT_API_URL || "http://127.0.0.1:9000").replace(/\/$/, "");
export const MAX_BYTES = (Number(process.env.MAX_FILE_MB) || 10) * 1024 * 1024;
export const MAX_COMPRESS_INPUT_BYTES =
  (Number(process.env.MAX_COMPRESS_INPUT_MB) || 100) * 1024 * 1024;

const FETCH_TIMEOUT_MS = 30_000;
const DOWNLOAD_TIMEOUT_MS = 90_000;
const FFMPEG_TIMEOUT_MS = 120_000;

export function hasFfmpeg() {
  return Boolean(ffmpegPath);
}

export function isYouTubeUrl(url) {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
    return host === "youtube.com" || host.endsWith(".youtube.com") || host === "youtu.be";
  } catch {
    return false;
  }
}

export function explainCobaltError(code, context) {
  const service = context?.service ? ` (${context.service})` : "";
  const map = {
    "error.api.link.invalid": "El enlace no es válido.",
    "error.api.link.unsupported": `Ese tipo de enlace no está soportado${service}.`,
    "error.api.service.unsupported": "Esa plataforma no está soportada por Cobalt.",
    "error.api.service.audio_not_supported": "Esa plataforma no soporta descarga de solo audio.",
    "error.api.content.too_long": `El video excede la duración máxima permitida${context?.limit ? ` (${context.limit} min)` : ""}.`,
    "error.api.content.video.unavailable": `El video no está disponible (privado, borrado o bloqueado por región)${service}.`,
    "error.api.content.video.private": "El video es privado y no se puede descargar.",
    "error.api.content.video.age": "El video tiene restricción de edad y requiere cookies/sesión configuradas en Cobalt.",
    "error.api.content.video.live": "No se pueden descargar transmisiones en vivo activas.",
    "error.api.content.video.region": "El video está bloqueado en la región del servidor.",
    "error.api.youtube.login": "YouTube pidió inicio de sesión/verificación anti-bot para este video (requiere cookies o sesión de YouTube en Cobalt).",
    "error.api.youtube.codec": "No se encontró el códec solicitado para este video de YouTube.",
    "error.api.youtube.decipher": "Cobalt no pudo descifrar el stream de YouTube (YouTube cambió su firma o bloqueó el intento).",
    "error.api.fetch.empty": "La plataforma no devolvió ningún archivo multimedia descargable (ej. publicación de solo texto o sin media).",
    "error.api.fetch.fail": `No se pudo obtener el contenido desde la plataforma${service}.`,
    "error.api.fetch.rate": `La plataforma limitó temporalmente las peticiones (rate limit)${service}. Intenta de nuevo en unos momentos.`,
    "error.api.fetch.critical": `Error crítico al consultar la plataforma${service}.`,
    "error.api.rate_exceeded": "Se excedió el límite de peticiones de Cobalt API. Espera unos segundos.",
  };

  if (map[code]) {
    return `${map[code]} (\`${code}\`)`;
  }
  return `Cobalt no pudo procesar el enlace (\`${code || "error.desconocido"}\`).`;
}

export async function getCobaltStatus() {
  const start = Date.now();
  const res = await fetch(`${COBALT_API_URL}/`, {
    signal: AbortSignal.timeout(8_000),
  });
  const latencyMs = Date.now() - start;

  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }

  const data = await res.json();
  return { latencyMs, data };
}

export async function requestCobalt({
  url,
  videoQuality = "720",
  audioOnly = false,
  audioFormat = "mp3",
  audioBitrate = "128",
}) {
  const body = {
    url,
    videoQuality,
    downloadMode: audioOnly ? "audio" : "auto",
    youtubeVideoCodec: "h264", // Mejor compatibilidad en el reproductor de Discord
    filenameStyle: "basic",
  };

  if (audioOnly) {
    body.audioFormat = audioFormat;
    body.audioBitrate = audioBitrate;
  }

  const res = await fetch(`${COBALT_API_URL}/`, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });

  const data = await res.json().catch(() => null);
  if (!data) {
    throw new Error(`Respuesta inválida de Cobalt (HTTP ${res.status})`);
  }
  return data;
}

export function guessExtension(contentType = "", fallbackType = "video") {
  if (contentType.includes("video/mp4")) return "mp4";
  if (contentType.includes("video/webm")) return "webm";
  if (contentType.includes("video/quicktime")) return "mov";
  if (contentType.includes("audio/mpeg")) return "mp3";
  if (contentType.includes("audio/ogg")) return "ogg";
  if (contentType.includes("audio/opus")) return "opus";
  if (contentType.includes("audio/wav")) return "wav";
  if (contentType.includes("image/jpeg")) return "jpg";
  if (contentType.includes("image/png")) return "png";
  if (contentType.includes("image/webp")) return "webp";
  if (contentType.includes("image/gif")) return "gif";
  return fallbackType === "photo" ? "jpg" : fallbackType === "audio" ? "mp3" : "mp4";
}

function isVideoContent(contentType = "", filename = "") {
  if (contentType.startsWith("video/")) return true;
  return /\.(mp4|webm|mov|mkv)$/i.test(filename);
}

/**
 * Descarga un archivo en una sola pasada controlando el límite máximo de bytes
 * y detectando respuestas vacías (0 bytes).
 */
export async function downloadBufferWithLimit(url, maxBytes) {
  const res = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  const contentType = res.headers.get("content-type") || "";
  const estimatedLength = Number(res.headers.get("estimated-content-length") || 0);
  const contentLength = Number(res.headers.get("content-length") || 0);

  if (!res.ok) {
    return {
      httpError: true,
      status: res.status,
      contentType,
      estimatedLength,
    };
  }

  if (contentLength > maxBytes) {
    return { tooLarge: true, size: contentLength, contentType, estimatedLength };
  }

  if (!res.body) {
    return { empty: true, status: res.status, contentType, estimatedLength };
  }

  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return { tooLarge: true, size: total, contentType, estimatedLength };
    }
    chunks.push(value);
  }

  if (total === 0) {
    return { empty: true, status: res.status, contentType, estimatedLength };
  }

  return {
    tooLarge: false,
    empty: false,
    buffer: Buffer.concat(chunks, total),
    contentType,
    estimatedLength,
  };
}

/**
 * Obtiene la duración (en segundos) usando el stderr de ffmpeg -i.
 */
async function probeDurationSeconds(inputPath) {
  try {
    await execFileAsync(ffmpegPath, ["-i", inputPath], {
      timeout: 15_000,
      maxBuffer: 2 * 1024 * 1024,
    });
  } catch (err) {
    const stderr = String(err.stderr || "");
    const match = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
    if (match) {
      const hours = Number(match[1]);
      const minutes = Number(match[2]);
      const seconds = Number(match[3]);
      return hours * 3600 + minutes * 60 + seconds;
    }
  }
  return null;
}

/**
 * Recomprime un video con FFmpeg para ajustarlo debajo de targetBytes.
 */
export async function compressVideoToFit(inputBuffer, targetBytes, inputExt = "mp4") {
  if (!ffmpegPath) {
    return { compressed: false, reason: "no_ffmpeg" };
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "robinhood-ffmpeg-"));
  const inputPath = path.join(tmpDir, `input.${inputExt}`);
  const outputPath = path.join(tmpDir, "output.mp4");

  try {
    await fs.writeFile(inputPath, inputBuffer);

    const durationSec = await probeDurationSeconds(inputPath);
    if (!durationSec || durationSec <= 0) {
      return { compressed: false, reason: "unknown_duration" };
    }

    // Apuntar al 88% del límite para dejar margen de contenedor MP4 y picos VBR
    const targetTotalKbps = Math.floor((targetBytes * 0.88 * 8) / (durationSec * 1000));
    if (targetTotalKbps < 150) {
      return { compressed: false, reason: "too_long" };
    }

    const audioKbps = targetTotalKbps >= 350 ? 96 : 64;
    const videoKbps = Math.max(100, targetTotalKbps - audioKbps);
    const maxWidth = videoKbps < 500 ? 640 : videoKbps < 1000 ? 854 : 1280;

    const runPass = async (vKbps, aKbps, width) => {
      const args = [
        "-y",
        "-i",
        inputPath,
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-pix_fmt",
        "yuv420p",
        "-b:v",
        `${vKbps}k`,
        "-maxrate",
        `${Math.round(vKbps * 1.1)}k`,
        "-bufsize",
        `${Math.round(vKbps * 2)}k`,
        "-vf",
        `scale='min(${width},iw)':-2`,
        "-c:a",
        "aac",
        "-b:a",
        `${aKbps}k`,
        "-movflags",
        "+faststart",
        outputPath,
      ];

      await execFileAsync(ffmpegPath, args, {
        timeout: FFMPEG_TIMEOUT_MS,
        maxBuffer: 4 * 1024 * 1024,
      });

      return fs.readFile(outputPath);
    };

    let outputBuffer = await runPass(videoKbps, audioKbps, maxWidth);

    if (outputBuffer.byteLength > targetBytes) {
      const ratio = (targetBytes * 0.85) / outputBuffer.byteLength;
      const retryVideoKbps = Math.max(90, Math.floor(videoKbps * ratio));
      outputBuffer = await runPass(retryVideoKbps, 64, Math.min(maxWidth, 640));
    }

    if (outputBuffer.byteLength === 0 || outputBuffer.byteLength > targetBytes) {
      return { compressed: false, reason: "still_too_large" };
    }

    return {
      compressed: true,
      buffer: outputBuffer,
      originalBytes: inputBuffer.byteLength,
      finalBytes: outputBuffer.byteLength,
    };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Descarga un archivo UNA sola vez (hasta MAX_COMPRESS_INPUT_BYTES si se permite
 * compresión) y, si es un video mayor a maxBytes, lo comprime con FFmpeg.
 */
export async function downloadAndFitMedia(
  url,
  {
    maxBytes = MAX_BYTES,
    filename = "",
    allowCompress = true,
    fallbackType = "video",
    onCompressing,
  } = {}
) {
  const canCompress = allowCompress && hasFfmpeg();
  const downloadCeiling = canCompress ? Math.max(maxBytes, MAX_COMPRESS_INPUT_BYTES) : maxBytes;

  const file = await downloadBufferWithLimit(url, downloadCeiling);

  if (file.httpError) {
    return { ok: false, reason: "http_error", status: file.status };
  }

  if (file.empty) {
    return {
      ok: false,
      reason: "empty_stream",
      status: file.status,
      estimatedLength: file.estimatedLength,
    };
  }

  if (file.tooLarge) {
    return {
      ok: false,
      reason: canCompress ? "exceeds_ceiling" : "too_large",
      size: file.size,
    };
  }

  const ext = guessExtension(file.contentType, fallbackType);
  const resolvedName = filename || `media.${ext}`;

  if (file.buffer.byteLength <= maxBytes) {
    return {
      ok: true,
      buffer: file.buffer,
      contentType: file.contentType,
      filename: resolvedName,
      compressed: false,
    };
  }

  if (!canCompress || !isVideoContent(file.contentType, resolvedName)) {
    return { ok: false, reason: "too_large_not_video", size: file.buffer.byteLength };
  }

  if (onCompressing) {
    await onCompressing(file.buffer.byteLength);
  }

  const result = await compressVideoToFit(file.buffer, maxBytes, ext);
  if (!result.compressed) {
    return { ok: false, reason: result.reason, size: file.buffer.byteLength };
  }

  const baseName = resolvedName.replace(/\.[^.]+$/, "");
  return {
    ok: true,
    buffer: result.buffer,
    contentType: "video/mp4",
    filename: `${baseName}.mp4`,
    compressed: true,
    originalBytes: result.originalBytes,
    finalBytes: result.finalBytes,
  };
}
