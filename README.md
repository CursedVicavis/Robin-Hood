# Robin Hood — Discord Bot + Cobalt API

Bot de Discord en `discord.js` v14 que utiliza una instancia local de [`zImPatrick/cobalt`](https://github.com/zImPatrick/cobalt/tree/meowing.de) (rama `meowing.de`) como servicio separado para descargar videos/imágenes de X (Twitter) y otras plataformas soportadas.

> **Nota sobre licencia:** La carpeta `cobalt/` está ignorada en `.gitignore` para mantener el repositorio de Cobalt (licenciado bajo AGPL-3.0) separado del código de este bot.

## Requisitos
- [Docker Desktop](https://www.docker.com/products/docker-desktop/)
- Node.js 20 o superior
- Una aplicación/bot creada en el [Discord Developer Portal](https://discord.com/developers/applications)

## Puesta en marcha

1. **Clona Cobalt (si aún no existe la carpeta `cobalt/`):**
   ```powershell
   git clone -b meowing.de https://github.com/zImPatrick/cobalt.git cobalt
   ```

2. **Levanta Cobalt API en local (`127.0.0.1:9000`):**
   ```powershell
   docker compose up -d --build
   ```

3. **Configura las variables del bot:**
   Copia `bot/.env.example` a `bot/.env` y completa `DISCORD_TOKEN`, `DISCORD_CLIENT_ID` y (opcionalmente) `DISCORD_GUILD_ID`.

4. **Instala dependencias, registra el slash command y enciende el bot:**
   ```powershell
   cd bot
   npm install
   npm run deploy
   npm start
   ```

5. **Uso en Discord:**
   Ejecuta `/descargar url:https://x.com/...` (con opciones `calidad` y `solo_audio`).
