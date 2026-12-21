import "dotenv/config";
import { REST, Routes, SlashCommandBuilder } from "discord.js";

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
        .setDescription("Enlace de X/Twitter, TikTok, Instagram, Reddit, etc.")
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
    )
    .toJSON(),
];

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
    ? `Comando /descargar registrado en el servidor ${process.env.DISCORD_GUILD_ID}.`
    : "Comando /descargar registrado de forma global."
);
