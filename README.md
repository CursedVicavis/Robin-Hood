# Robin Hood — Discord Bot + Cobalt API

Bot de Discord en `discord.js` v14 que utiliza una instancia local de [`zImPatrick/cobalt`](https://github.com/zImPatrick/cobalt/tree/meowing.de) (rama `meowing.de`) como servicio separado para descargar videos/imágenes/audio de X (Twitter) y otras plataformas soportadas.

> **Nota sobre licencia:** La carpeta `cobalt/` está ignorada en `.gitignore` para mantener el repositorio de Cobalt (licenciado bajo AGPL-3.0) separado del código de este bot.

## Comandos disponibles
- `/descargar url [calidad] [solo_audio]` — Descarga video o imágenes. Si un video supera el límite de Discord (`MAX_FILE_MB`), se comprime automáticamente con **FFmpeg**.
- `/audio url [formato] [bitrate]` — Atajo rápido para bajar solo audio (MP3, OGG, Opus, WAV o formato original).
- `/estado` — Muestra el estado del bot, latencia de Cobalt API y plataformas activas.
- `/ayuda` — Resumen de comandos y límites.
- `/auto activar | desactivar | lista` — Activa la descarga automática de enlaces (X, TikTok, Instagram, Reddit, Bluesky, Twitch clips, Medal, etc.) en un canal. *(Requiere activar **Message Content Intent** en Discord Developer Portal → Bot → Privileged Gateway Intents).*

## Puesta en marcha

1. **Clona Cobalt (si aún no existe `cobalt/`):**
   ```powershell
   git clone -b meowing.de https://github.com/zImPatrick/cobalt.git cobalt
   ```

2. **Levanta Cobalt API en local (`127.0.0.1:9000`):**
   ```powershell
   docker compose up -d --build
   ```

3. **Configura `bot/.env`:**
   Copia `bot/.env.example` a `bot/.env` y completa `DISCORD_TOKEN` y `DISCORD_CLIENT_ID` (y opcionalmente `DISCORD_GUILD_ID`).

4. **Instala dependencias, registra comandos y enciende el bot:**
   ```powershell
   cd bot
   npm install
   npm run deploy
   npm start
   ```

## Actualizar Cobalt
Ejecuta desde la raíz del proyecto:
```powershell
.\actualizar-cobalt.ps1
```
*(Usa `.\actualizar-cobalt.ps1 -Forzar` si quieres reconstruir el contenedor Docker aunque no haya commits nuevos).*
