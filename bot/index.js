import "dotenv/config";
import {
  AttachmentBuilder,
  Client,
  Events,
  GatewayIntentBits,
  MessageFlags,
} from "discord.js";

if (!process.env.DISCORD_TOKEN) {
  console.error("Falta DISCORD_TOKEN en bot/.env");
  process.exit(1);
}

const COBALT_API_URL = (process.env.COBALT_API_URL || "http://127.0.0.1:9000").replace(/\/$/, "");
const MAX_BYTES = (Number(process.env.MAX_FILE_MB) || 10) * 1024 * 1024;
const COOLDOWN_MS = 5000;
const FETCH_TIMEOUT_MS = 30_000;

const cooldowns = new Map();

const client = new Client({
  intents: [GatewayIntentBits.Guilds],
});

/**
 * Descarga un archivo controlando el tamaño máximo para no saturar RAM
 * ni exceder el límite de subida de Discord.
 */
async function downloadBufferWithLimit(url, maxBytes) {
  const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) {
    throw new Error(`No se pudo descargar el medio (HTTP ${res.status})`);
  }

  const contentLength = Number(res.headers.get("content-length") || 0);
  if (contentLength > maxBytes) {
    return { tooLarge: true, size: contentLength };
  }

  if (!res.body) {
    throw new Error("La respuesta no contiene datos.");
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
      return { tooLarge: true, size: total };
    }
    chunks.push(value);
  }

  return {
    tooLarge: false,
    buffer: Buffer.concat(chunks, total),
    contentType: res.headers.get("content-type") || "",
  };
}

function guessExtension(contentType, fallbackType) {
  if (contentType.includes("video/mp4")) return "mp4";
  if (contentType.includes("video/webm")) return "webm";
  if (contentType.includes("audio/mpeg")) return "mp3";
  if (contentType.includes("audio/ogg")) return "ogg";
  if (contentType.includes("image/jpeg")) return "jpg";
  if (contentType.includes("image/png")) return "png";
  if (contentType.includes("image/webp")) return "webp";
  if (contentType.includes("image/gif")) return "gif";
  return fallbackType === "photo" ? "jpg" : "mp4";
}

async function requestCobalt({ url, videoQuality, audioOnly }) {
  const res = await fetch(`${COBALT_API_URL}/`, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      url,
      videoQuality,
      downloadMode: audioOnly ? "audio" : "auto",
      youtubeVideoCodec: "h264", // Mejor compatibilidad en el reproductor de Discord
      filenameStyle: "basic",
    }),
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });

  const data = await res.json().catch(() => null);
  if (!data) {
    throw new Error(`Respuesta inválida de Cobalt (HTTP ${res.status})`);
  }
  return data;
}

client.once(Events.ClientReady, (c) => {
  console.log(`Bot conectado como ${c.user.tag}`);
});

client.on(Events.InteractionCreate, async (interaction) => {
  if (!interaction.isChatInputCommand() || interaction.commandName !== "descargar") {
    return;
  }

  // Cooldown básico por usuario
  const now = Date.now();
  const lastUse = cooldowns.get(interaction.user.id) || 0;
  if (now - lastUse < COOLDOWN_MS) {
    return interaction.reply({
      content: "Espera unos segundos antes de volver a usar el comando.",
      flags: MessageFlags.Ephemeral,
    });
  }
  cooldowns.set(interaction.user.id, now);

  const url = interaction.options.getString("url", true).trim();
  const videoQuality = interaction.options.getString("calidad") || "720";
  const audioOnly = interaction.options.getBoolean("solo_audio") || false;

  // Validación rápida de URL
  try {
    const parsed = new URL(url);
    if (!["http:", "https:"].includes(parsed.protocol)) {
      return interaction.reply({
        content: "Por favor envía una URL http/https válida.",
        flags: MessageFlags.Ephemeral,
      });
    }
  } catch {
    return interaction.reply({
      content: "La URL proporcionada no es válida.",
      flags: MessageFlags.Ephemeral,
    });
  }

  await interaction.deferReply();

  try {
    const result = await requestCobalt({ url, videoQuality, audioOnly });

    if (result.status === "error") {
      const code = result.error?.code || "error.desconocido";
      return interaction.editReply(`No se pudo procesar el enlace (\`${code}\`).`);
    }

    // Caso 1: un solo archivo (redirect o tunnel)
    if (result.status === "redirect" || result.status === "tunnel") {
      const file = await downloadBufferWithLimit(result.url, MAX_BYTES);
      if (file.tooLarge) {
        const limitMB = (MAX_BYTES / (1024 * 1024)).toFixed(0);
        return interaction.editReply(
          `El archivo supera el límite de **${limitMB} MB** de Discord. Prueba bajar la \`calidad\` (ej. \`480p\` o \`360p\`).`
        );
      }

      const ext = guessExtension(file.contentType, "video");
      const filename = result.filename || `media.${ext}`;
      const attachment = new AttachmentBuilder(file.buffer, { name: filename });

      return interaction.editReply({ files: [attachment] });
    }

    // Caso 2: múltiples medios (ej. tweets con varias fotos/videos)
    if (result.status === "picker" && Array.isArray(result.picker)) {
      const items = result.picker.slice(0, 10); // Discord permite máx. 10 adjuntos
      const attachments = [];
      let totalBytes = 0;
      let skipped = 0;

      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const remaining = MAX_BYTES - totalBytes;
        if (remaining <= 0) {
          skipped++;
          continue;
        }

        const file = await downloadBufferWithLimit(item.url, remaining);
        if (file.tooLarge) {
          skipped++;
          continue;
        }

        totalBytes += file.buffer.byteLength;
        const ext = guessExtension(file.contentType, item.type);
        attachments.push(new AttachmentBuilder(file.buffer, { name: `media_${i + 1}.${ext}` }));
      }

      if (attachments.length === 0) {
        return interaction.editReply("Los archivos del enlace superan el límite de tamaño de Discord.");
      }

      const note =
        skipped > 0
          ? `Se omitieron ${skipped} archivo(s) por exceder el límite de tamaño.`
          : undefined;
      return interaction.editReply({ content: note, files: attachments });
    }

    return interaction.editReply(`Tipo de respuesta no soportado por el bot: \`${result.status}\`.`);
  } catch (err) {
    console.error("Error procesando /descargar:", err);
    return interaction.editReply(
      "Ocurrió un error al descargar el video. Verifica que la instancia local de Cobalt esté encendida."
    );
  }
});

client.login(process.env.DISCORD_TOKEN);
