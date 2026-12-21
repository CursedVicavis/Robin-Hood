import "dotenv/config";
import { PermissionFlagsBits, REST, Routes, SlashCommandBuilder } from "discord.js";

if (!process.env.DISCORD_TOKEN || !process.env.DISCORD_CLIENT_ID) {
  console.error("Faltan DISCORD_TOKEN o DISCORD_CLIENT_ID en bot/.env");
  process.exit(1);
}

const commands = [
  new SlashCommandBuilder()
    .setName("descargar")
    .setDescription("Descarga un video o imagen desde X (Twitter) u otro enlace soportado")
    .addStringOption((opt) =>
      opt
        .setName("url")
        .setDescription("Enlace de X/Twitter, TikTok, Instagram, Reddit, YouTube, etc.")
        .setRequired(true)
    )
    .addStringOption((opt) =>
      opt
        .setName("calidad")
        .setDescription("Calidad de video (por defecto 720p)")
        .addChoices(
          { name: "1080p", value: "1080" },
          { name: "720p (recomendado)", value: "720" },
          { name: "480p", value: "480" },
          { name: "360p", value: "360" }
        )
    )
    .addBooleanOption((opt) =>
      opt
        .setName("solo_audio")
        .setDescription("Descargar únicamente el audio (MP3)")
    ),

  new SlashCommandBuilder()
    .setName("audio")
    .setDescription("Atajo rápido para descargar solo el audio (YouTube, SoundCloud, TikTok, etc.)")
    .addStringOption((opt) =>
      opt
        .setName("url")
        .setDescription("Enlace del video o canción")
        .setRequired(true)
    )
    .addStringOption((opt) =>
      opt
        .setName("formato")
        .setDescription("Formato de audio (por defecto mp3)")
        .addChoices(
          { name: "MP3 (recomendado)", value: "mp3" },
          { name: "OGG", value: "ogg" },
          { name: "Opus", value: "opus" },
          { name: "WAV", value: "wav" },
          { name: "Original (best)", value: "best" }
        )
    )
    .addStringOption((opt) =>
      opt
        .setName("bitrate")
        .setDescription("Calidad del audio en kbps (por defecto 128)")
        .addChoices(
          { name: "320 kbps", value: "320" },
          { name: "256 kbps", value: "256" },
          { name: "128 kbps (recomendado)", value: "128" },
          { name: "96 kbps", value: "96" }
        )
    ),

  new SlashCommandBuilder()
    .setName("estado")
    .setDescription("Muestra el estado del bot, Cobalt API y plataformas activas"),

  new SlashCommandBuilder()
    .setName("ayuda")
    .setDescription("Muestra todos los comandos y cómo usar el bot"),

  new SlashCommandBuilder()
    .setName("auto")
    .setDescription("Configura la descarga automática de enlaces en este canal")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
    .addSubcommand((sub) =>
      sub
        .setName("activar")
        .setDescription("Activa la detección automática de enlaces en este canal")
    )
    .addSubcommand((sub) =>
      sub
        .setName("desactivar")
        .setDescription("Desactiva la detección automática de enlaces en este canal")
    )
    .addSubcommand((sub) =>
      sub
        .setName("lista")
        .setDescription("Muestra los canales con modo automático activo en este servidor")
    ),
].map((cmd) => cmd.toJSON());

const rest = new REST({ version: "10" }).setToken(process.env.DISCORD_TOKEN);

const route = process.env.DISCORD_GUILD_ID
  ? Routes.applicationGuildCommands(
      process.env.DISCORD_CLIENT_ID,
      process.env.DISCORD_GUILD_ID
    )
  : Routes.applicationCommands(process.env.DISCORD_CLIENT_ID);

await rest.put(route, { body: commands });
console.log(
  process.env.DISCORD_GUILD_ID
    ? `${commands.length} comandos registrados en el servidor ${process.env.DISCORD_GUILD_ID}.`
    : `${commands.length} comandos registrados de forma global.`
);
