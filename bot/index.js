import "dotenv/config";
import {
  AttachmentBuilder,
  Client,
  EmbedBuilder,
  Events,
  GatewayIntentBits,
  MessageFlags,
} from "discord.js";
import {
  MAX_BYTES,
  MAX_COMPRESS_INPUT_BYTES,
  downloadAndFitMedia,
  explainCobaltError,
  getCobaltStatus,
  guessExtension,
  hasFfmpeg,
  isYouTubeUrl,
  requestCobalt,
} from "./cobalt.js";
import {
  disableAutoChannel,
  enableAutoChannel,
  isAutoChannel,
  listAutoChannels,
} from "./storage.js";

if (!process.env.DISCORD_TOKEN) {
  console.error("Falta DISCORD_TOKEN en bot/.env");
  process.exit(1);
}

const COOLDOWN_MS = 5000;
const cooldowns = new Map();
const botStartTime = Date.now();

// Dominios que el modo automático detecta en el chat (evita dispararse en cada link normal)
const AUTO_DOMAINS = [
  "x.com",
  "twitter.com",
  "vxtwitter.com",
  "fxtwitter.com",
  "tiktok.com",
  "vm.tiktok.com",
  "vt.tiktok.com",
  "instagram.com",
  "reddit.com",
  "redd.it",
  "bsky.app",
  "clips.twitch.tv",
  "medal.tv",
  "streamable.com",
  "pinterest.com",
  "pin.it",
  "snapchat.com",
  "facebook.com",
  "fb.watch",
];

const URL_REGEX = /https?:\/\/[^\s<>()]+/gi;

function checkCooldown(userId) {
  const now = Date.now();
  const lastUse = cooldowns.get(userId) || 0;
  if (now - lastUse < COOLDOWN_MS) {
    return false;
  }
  cooldowns.set(userId, now);
  return true;
}

function isValidHttpUrl(input) {
  try {
    const parsed = new URL(input);
    return ["http:", "https:"].includes(parsed.protocol);
  } catch {
    return false;
  }
}

function extractAutoUrl(text) {
  if (!text) return null;
  const matches = text.match(URL_REGEX);
  if (!matches) return null;

  for (const raw of matches) {
    try {
      const parsed = new URL(raw);
      const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
      const matched = AUTO_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`));
      if (matched) {
        if (host === "vxtwitter.com" || host === "fxtwitter.com") {
          parsed.hostname = "x.com";
          return parsed.toString();
        }
        return parsed.toString();
      }
    } catch {
      // Ignorar URLs malformadas
    }
  }
  return null;
}

function formatMB(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatUptime(ms) {
  const totalSec = Math.floor(ms / 1000);
  const d = Math.floor(totalSec / 86400);
  const h = Math.floor((totalSec % 86400) / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const parts = [];
  if (d) parts.push(`${d}d`);
  if (h) parts.push(`${h}h`);
  if (m) parts.push(`${m}m`);
  parts.push(`${s}s`);
  return parts.join(" ");
}

function explainEmptyStream({ url, audioOnly, cobaltStatus, estimatedLength }) {
  const yt = isYouTubeUrl(url);
  if (yt) {
    const tips = audioOnly
      ? "Prueba de nuevo en unos segundos o verifica si la canción tiene restricción de edad/región."
      : "Prueba usar `/audio` (solo audio) o bajar la `calidad` (ej. `480p`/`360p`), o vuelve a intentar en unos segundos.";
    const detail = estimatedLength
      ? `Cobalt encontró el stream (~${formatMB(estimatedLength)}), pero al transferirlo YouTube cerró la conexión con **0 bytes**.`
      : "Cobalt no recibió datos (**0 bytes**) desde los servidores de YouTube.";
    return (
      `❌ **YouTube bloqueó o cortó la descarga (0 bytes).**\n` +
      `${detail}\n` +
      `**Motivos comunes en YouTube:** rechazo temporal \`403\` del CDN de YouTube al túnel de Cobalt (fallo conocido en algunas canciones/videos musicales), restricción de edad/región, o sesión/token PO rechazado.\n` +
      `💡 ${tips}`
    );
  }

  return (
    `❌ **La descarga devolvió un archivo vacío (0 bytes)** (estado \`${cobaltStatus}\`).\n` +
    `Es probable que la plataforma haya rechazado el acceso al archivo multimedia o que el enlace temporal haya expirado.`
  );
}

/**
 * Procesa una URL en Cobalt y devuelve { content?, files? } listo para Discord,
 * o { error } con una explicación clara (nunca sube archivos de 0 bytes).
 */
async function resolveMediaForDiscord({
  url,
  videoQuality = "720",
  audioOnly = false,
  audioFormat = "mp3",
  audioBitrate = "128",
  onCompressing,
  onRetrying,
}) {
  // Si un túnel devuelve 0 bytes, reintentar 1 vez (Cobalt reinicia su player de Innertube tras un 403/0 bytes)
  for (let attempt = 1; attempt <= 2; attempt++) {
    const result = await requestCobalt({
      url,
      videoQuality,
      audioOnly,
      audioFormat,
      audioBitrate,
    });

    if (result.status === "error") {
      return {
        error: `❌ ${explainCobaltError(result.error?.code, result.error?.context)}`,
        cobaltError: result.error?.code,
      };
    }

    // Caso 1: un solo archivo (redirect o tunnel)
    if (result.status === "redirect" || result.status === "tunnel") {
      const fitted = await downloadAndFitMedia(result.url, {
        maxBytes: MAX_BYTES,
        filename: result.filename || "",
        allowCompress: !audioOnly,
        fallbackType: audioOnly ? "audio" : "video",
        onCompressing,
      });

      if (fitted.ok) {
        const note = fitted.compressed
          ? `Comprimido automáticamente (${formatMB(fitted.originalBytes)} → ${formatMB(fitted.finalBytes)}).`
          : undefined;
        return {
          content: note,
          files: [new AttachmentBuilder(fitted.buffer, { name: fitted.filename })],
        };
      }

      if (fitted.reason === "empty_stream") {
        console.warn(
          `[cobalt] 0 bytes en intento ${attempt} | status=${result.status} | est=${fitted.estimatedLength || 0} | url=${url}`
        );

        if (attempt === 1 && result.status === "tunnel") {
          if (onRetrying) await onRetrying();
          continue;
        }

        return {
          error: explainEmptyStream({
            url,
            audioOnly,
            cobaltStatus: result.status,
            estimatedLength: fitted.estimatedLength,
          }),
        };
      }

      if (fitted.reason === "http_error") {
        console.warn(`[cobalt] HTTP ${fitted.status} al descargar medio | url=${url}`);
        return {
          error: `❌ No se pudo descargar el archivo desde el origen (error **HTTP ${fitted.status}**). Puede que la plataforma haya bloqueado la descarga o el enlace haya expirado.`,
        };
      }

      if (fitted.reason === "exceeds_ceiling") {
        return {
          error: `❌ El archivo supera el límite máximo de procesamiento (${formatMB(MAX_COMPRESS_INPUT_BYTES)}). Prueba bajar la \`calidad\` o usar \`/audio\`.`,
        };
      }

      if (fitted.reason === "too_long") {
        return {
          error: `❌ El video es demasiado largo para comprimirlo por debajo de **${formatMB(MAX_BYTES)}** con calidad aceptable. Prueba usar \`/audio\`.`,
        };
      }

      if (fitted.reason === "unknown_duration") {
        return {
          error: `❌ El archivo descargado pesa más de **${formatMB(MAX_BYTES)}** y FFmpeg no pudo leer su duración para comprimirlo (posible stream dañado o incompleto).`,
        };
      }

      if (fitted.reason === "too_large_not_video" || fitted.reason === "too_large") {
        const sizeInfo = fitted.size ? ` (${formatMB(fitted.size)})` : "";
        return {
          error: audioOnly
            ? `❌ El archivo de audio${sizeInfo} supera el límite de **${formatMB(MAX_BYTES)}** de Discord. Prueba bajar el \`bitrate\` (ej. \`96 kbps\`).`
            : `❌ El archivo${sizeInfo} supera el límite de **${formatMB(MAX_BYTES)}** de Discord. Prueba bajar la \`calidad\` (ej. \`480p\` o \`360p\`).`,
        };
      }

      return {
        error: `❌ No se pudo ajustar el archivo por debajo de **${formatMB(MAX_BYTES)}** (motivo: \`${fitted.reason}\`).`,
      };
    }

    // Caso 2: múltiples medios (ej. tweets con varias fotos/videos)
    if (result.status === "picker" && Array.isArray(result.picker)) {
      const items = result.picker.slice(0, 10);
      const attachments = [];
      let totalBytes = 0;
      let skipped = 0;
      let emptyCount = 0;
      let compressedCount = 0;

      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const remaining = MAX_BYTES - totalBytes;
        if (remaining <= 0) {
          skipped++;
          continue;
        }

        const fitted = await downloadAndFitMedia(item.url, {
          maxBytes: remaining,
          filename: `media_${i + 1}`,
          allowCompress: item.type !== "photo",
          fallbackType: item.type === "photo" ? "photo" : "video",
        });

        if (!fitted.ok) {
          if (fitted.reason === "empty_stream") emptyCount++;
          else skipped++;
          continue;
        }

        totalBytes += fitted.buffer.byteLength;
        if (fitted.compressed) compressedCount++;
        const ext = guessExtension(fitted.contentType, item.type);
        const name = fitted.filename.includes(".") ? fitted.filename : `media_${i + 1}.${ext}`;
        attachments.push(new AttachmentBuilder(fitted.buffer, { name }));
      }

      if (attachments.length === 0) {
        if (emptyCount > 0 && skipped === 0) {
          return {
            error: "❌ Los medios del enlace devolvieron 0 bytes (la plataforma bloqueó o cortó la descarga).",
          };
        }
        return {
          error: `❌ Los archivos del enlace superan el límite de **${formatMB(MAX_BYTES)}** de Discord.`,
        };
      }

      const notes = [];
      if (compressedCount > 0) notes.push(`Se comprimieron ${compressedCount} video(s) automáticamente.`);
      if (skipped > 0) notes.push(`Se omitieron ${skipped} archivo(s) por exceder el límite de tamaño.`);
      if (emptyCount > 0) notes.push(`${emptyCount} archivo(s) vinieron vacíos (0 bytes) y se omitieron.`);

      return {
        content: notes.length ? notes.join(" ") : undefined,
        files: attachments,
      };
    }

    return { error: `❌ Tipo de respuesta no soportado por el bot: \`${result.status}\`.` };
  }

  return { error: "❌ No se pudo completar la descarga tras reintentar." };
}

function attachHandlers(client, { autoModeSupported }) {
  client.once(Events.ClientReady, (c) => {
    console.log(`Bot conectado como ${c.user.tag}`);
    console.log(
      `FFmpeg: ${hasFfmpeg() ? "disponible" : "no disponible"} | Modo automático: ${
        autoModeSupported ? "habilitado" : "desactivado (falta Message Content Intent)"
      }`
    );
  });

  client.on(Events.InteractionCreate, async (interaction) => {
    if (!interaction.isChatInputCommand()) return;

    const { commandName } = interaction;

    // /ayuda
    if (commandName === "ayuda") {
      const embed = new EmbedBuilder()
        .setTitle("Robin Hood — Comandos disponibles")
        .setColor(0x2ecc71)
        .addFields(
          {
            name: "/descargar `url` `[calidad]` `[solo_audio]`",
            value:
              "Descarga videos o imágenes de X/Twitter, TikTok, Instagram, Reddit, YouTube, Twitch clips, Bluesky, Pinterest, Medal, etc. Si un video pesa más del límite de Discord, se comprime automáticamente con FFmpeg.",
          },
          {
            name: "/audio `url` `[formato]` `[bitrate]`",
            value: "Atajo rápido para bajar solo el audio (MP3, OGG, Opus, WAV o formato original).",
          },
          {
            name: "/estado",
            value: "Muestra si Cobalt API está activa, latencia, versión y servicios habilitados.",
          },
          {
            name: "/auto `activar | desactivar | lista`",
            value:
              "Activa o desactiva la descarga automática de enlaces (X, TikTok, Instagram, Reddit, etc.) en el canal actual. Requiere permiso *Gestionar canales*.",
          }
        )
        .setFooter({
          text: `Límite actual: ${formatMB(MAX_BYTES)} | Compresión FFmpeg: ${
            hasFfmpeg() ? "Activa" : "Inactiva"
          }`,
        });

      return interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
    }

    // /estado
    if (commandName === "estado") {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const embed = new EmbedBuilder()
        .setTitle("Estado del sistema")
        .setColor(0x3498db)
        .addFields(
          { name: "Bot", value: `Online (${formatUptime(Date.now() - botStartTime)})`, inline: true },
          { name: "Límite de subida", value: formatMB(MAX_BYTES), inline: true },
          { name: "Compresión FFmpeg", value: hasFfmpeg() ? "Activa" : "No disponible", inline: true },
          {
            name: "Modo automático (/auto)",
            value: autoModeSupported
              ? "Listo (Message Content Intent activo)"
              : "Requiere activar *Message Content Intent* en Discord Developer Portal",
            inline: false,
          }
        );

      try {
        const { latencyMs, data } = await getCobaltStatus();
        const services = data?.cobalt?.services || [];
        embed
          .setColor(0x2ecc71)
          .addFields(
            {
              name: "Cobalt API",
              value: `Online — v${data?.cobalt?.version || "?"} (${latencyMs} ms)`,
              inline: true,
            },
            {
              name: "Rama / Commit",
              value: `${data?.git?.branch || "?"} (\`${(data?.git?.commit || "").slice(0, 7)}\`)`,
              inline: true,
            },
            {
              name: `Servicios activos (${services.length})`,
              value: services.length ? services.join(", ") : "Ninguno",
              inline: false,
            }
          );
      } catch (err) {
        embed.setColor(0xe74c3c).addFields({
          name: "Cobalt API",
          value: `Sin conexión (${err.message})`,
          inline: false,
        });
      }

      return interaction.editReply({ embeds: [embed] });
    }

    // /auto
    if (commandName === "auto") {
      if (!interaction.guildId) {
        return interaction.reply({
          content: "Este comando solo funciona dentro de un servidor.",
          flags: MessageFlags.Ephemeral,
        });
      }

      const sub = interaction.options.getSubcommand();

      if (sub === "activar") {
        enableAutoChannel(interaction.guildId, interaction.channelId);
        const warning = autoModeSupported
          ? ""
          : "\n\n⚠️ **Falta un paso para que el bot pueda leer mensajes:** entra al *Discord Developer Portal → tu app → Bot → Privileged Gateway Intents*, activa **Message Content Intent**, guarda y reinicia el bot.";
        return interaction.reply({
          content: `✅ Modo automático **activado** en <#${interaction.channelId}>. Cualquier enlace de X, TikTok, Instagram, Reddit, Bluesky, Twitch clips o Medal se descargará automáticamente.${warning}`,
          flags: MessageFlags.Ephemeral,
        });
      }

      if (sub === "desactivar") {
        const removed = disableAutoChannel(interaction.guildId, interaction.channelId);
        return interaction.reply({
          content: removed
            ? `🛑 Modo automático **desactivado** en <#${interaction.channelId}>.`
            : `El modo automático no estaba activo en <#${interaction.channelId}>.`,
          flags: MessageFlags.Ephemeral,
        });
      }

      if (sub === "lista") {
        const channels = listAutoChannels(interaction.guildId);
        const listText = channels.length
          ? channels.map((id) => `• <#${id}>`).join("\n")
          : "No hay canales con modo automático activo en este servidor.";
        return interaction.reply({
          content: `**Canales con modo automático:**\n${listText}`,
          flags: MessageFlags.Ephemeral,
        });
      }
    }

    // /descargar y /audio
    if (commandName === "descargar" || commandName === "audio") {
      if (!checkCooldown(interaction.user.id)) {
        return interaction.reply({
          content: "Espera unos segundos antes de volver a usar el comando.",
          flags: MessageFlags.Ephemeral,
        });
      }

      const url = interaction.options.getString("url", true).trim();
      if (!isValidHttpUrl(url)) {
        return interaction.reply({
          content: "Por favor envía una URL http/https válida.",
          flags: MessageFlags.Ephemeral,
        });
      }

      const audioOnly =
        commandName === "audio" ? true : interaction.options.getBoolean("solo_audio") || false;
      const videoQuality =
        commandName === "descargar" ? interaction.options.getString("calidad") || "720" : "720";
      const audioFormat =
        commandName === "audio" ? interaction.options.getString("formato") || "mp3" : "mp3";
      const audioBitrate =
        commandName === "audio" ? interaction.options.getString("bitrate") || "128" : "128";

      await interaction.deferReply();

      try {
        const payload = await resolveMediaForDiscord({
          url,
          videoQuality,
          audioOnly,
          audioFormat,
          audioBitrate,
          onRetrying: async () => {
            await interaction.editReply(
              "El primer intento devolvió un stream vacío (0 bytes); reintentando con una sesión nueva..."
            );
          },
          onCompressing: async (origBytes) => {
            await interaction.editReply(
              `El video pesa ${formatMB(origBytes)} (supera ${formatMB(MAX_BYTES)}); comprimiendo automáticamente con FFmpeg...`
            );
          },
        });

        if (payload.error) {
          return interaction.editReply(payload.error);
        }

        return interaction.editReply({
          content: payload.content || null,
          files: payload.files,
        });
      } catch (err) {
        console.error(`Error procesando /${commandName}:`, err);
        const detail =
          err?.name === "TimeoutError"
            ? "La descarga tardó demasiado y agotó el tiempo de espera."
            : `Error técnico: \`${err?.message || "desconocido"}\`.`;
        return interaction.editReply(
          `❌ Ocurrió un error al descargar el archivo. ${detail}\nVerifica también que Cobalt esté encendido (\`/estado\`).`
        );
      }
    }
  });

  // Modo automático por canal
  if (autoModeSupported) {
    client.on(Events.MessageCreate, async (message) => {
      if (message.author.bot || !message.guildId) return;
      if (!isAutoChannel(message.guildId, message.channelId)) return;

      const url = extractAutoUrl(message.content);
      if (!url) return;
      if (!checkCooldown(message.author.id)) return;

      try {
        await message.channel.sendTyping();
        const payload = await resolveMediaForDiscord({ url, videoQuality: "720" });

        // En modo automático, ignorar silenciosamente posts sin media (ej. tweets de solo texto)
        if (payload.error) return;

        await message.reply({
          content: payload.content,
          files: payload.files,
          allowedMentions: { repliedUser: false },
        });
      } catch (err) {
        console.error("Error en modo automático:", err);
      }
    });
  }
}

async function startBot() {
  const fullIntents = [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ];

  const fullClient = new Client({ intents: fullIntents });
  attachHandlers(fullClient, { autoModeSupported: true });

  try {
    await fullClient.login(process.env.DISCORD_TOKEN);
  } catch (err) {
    const isDisallowedIntents =
      err?.code === "DisallowedIntents" ||
      String(err?.message || "").toLowerCase().includes("disallowed intents");

    if (!isDisallowedIntents) {
      throw err;
    }

    console.warn(
      "Aviso: Message Content Intent no está habilitado en Discord Developer Portal. Iniciando sin modo automático en chat."
    );
    fullClient.destroy();

    const basicClient = new Client({ intents: [GatewayIntentBits.Guilds] });
    attachHandlers(basicClient, { autoModeSupported: false });
    await basicClient.login(process.env.DISCORD_TOKEN);
  }
}

startBot().catch((err) => {
  console.error("No se pudo iniciar el bot:", err);
  process.exit(1);
});
