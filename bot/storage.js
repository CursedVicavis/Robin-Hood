import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, "data");
const AUTO_FILE = path.join(DATA_DIR, "auto-channels.json");

function readState() {
  try {
    const raw = fs.readFileSync(AUTO_FILE, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      return parsed;
    }
  } catch {
    // Archivo aún no existe o está vacío
  }
  return { channels: {} }; // { [guildId]: string[] }
}

function writeState(state) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(AUTO_FILE, JSON.stringify(state, null, 2), "utf8");
}

export function isAutoChannel(guildId, channelId) {
  if (!guildId || !channelId) return false;
  const state = readState();
  return Array.isArray(state.channels[guildId]) && state.channels[guildId].includes(channelId);
}

export function enableAutoChannel(guildId, channelId) {
  const state = readState();
  const list = new Set(state.channels[guildId] || []);
  const added = !list.has(channelId);
  list.add(channelId);
  state.channels[guildId] = [...list];
  writeState(state);
  return added;
}

export function disableAutoChannel(guildId, channelId) {
  const state = readState();
  const list = new Set(state.channels[guildId] || []);
  const removed = list.delete(channelId);
  state.channels[guildId] = [...list];
  writeState(state);
  return removed;
}

export function listAutoChannels(guildId) {
  const state = readState();
  return Array.isArray(state.channels[guildId]) ? state.channels[guildId] : [];
}
