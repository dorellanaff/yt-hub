# YT Hub

Controla **YouTube** y **YouTube Music** desde cualquier lugar: una extensión de navegador y una PWA (iPhone u otro navegador) que se emparejan con un código corto de un solo uso. Sin hosting propio: relay en Cloudflare Workers (gratis) y PWA en Vercel.

- **Demo / app:** https://yt-hub-remote.vercel.app
- **Instalar la extensión:** https://yt-hub-remote.vercel.app/extension.html
- Chrome, Edge, Brave y Opera (Manifest V3); Firefox experimental (MV2).
- Contexto técnico para desarrolladores y agentes: [`CLAUDE.md`](CLAUDE.md) (idéntico a [`GEMINI.md`](GEMINI.md)).

## Arquitectura

- `packages/shared`: tipos y protocolo compartidos (WebSocket local + protocolo del relay).
- `packages/relay`: Cloudflare Worker + Durable Object (SQLite, WebSocket Hibernation). Empareja extensión y PWA con código de un solo uso.
- `packages/extension`: extensión MV3 (Chromium; build MV2 experimental para Firefox) que controla pestañas de YouTube / YouTube Music y se conecta al relay.
- `packages/remote`: PWA nativa para móvil (Safari/iPhone "Agregar a inicio", Chrome Android). Desplegada en Vercel; incluye service worker (caché del shell, `yt-hub-shell-v11`) y gestos táctiles.
- `packages/server`: puente local HTTP + WebSocket (**legado**, ver abajo).

## Instalación y compilación

```bash
npm install
npm run build
```

## Modo nube (usar desde cualquier lugar, gratis)

La extensión y el control remoto se conectan **de salida** a un relay en Cloudflare (Workers + Durable Objects) y se emparejan con un código de un solo uso. No hace falta abrir puertos ni tener la PC en la misma red. La PWA se sirve desde Vercel (HTTPS real: funciona `mediaSession` en pantalla bloqueada sin instalar certificados).

```
Extensión (Chrome/Edge/Brave/Firefox) ─wss─► Relay (Cloudflare) ◄─wss─ PWA (Vercel) en cualquier navegador
```

### 1. Desplegar el relay

```bash
cd packages/relay
npx wrangler login
npx wrangler deploy        # → https://yt-hub-relay.<tu-cuenta>.workers.dev
```

Plan gratis: usa Durable Objects con SQLite y la API de hibernación de WebSockets (en reposo no consume cuota). La extensión solo reenvía el estado cuando cambia algo (play/pausa/canción/seek), no cada segundo; la PWA interpola el progreso.

### 2. Desplegar la PWA en Vercel

En Vercel importa el repo (raíz del monorepo; `vercel.json` ya define build y output) y define la variable de entorno:

- `RELAY_URL` = `https://yt-hub-relay.<tu-cuenta>.workers.dev`

### 3. Construir la extensión apuntando a tu relay y PWA

```bash
RELAY_URL=https://yt-hub-relay.<tu-cuenta>.workers.dev \
REMOTE_URL=https://<tu-proyecto>.vercel.app \
npm run build
```

- Chrome / Edge / Brave: cargar `packages/extension/dist` (Modo desarrollador → Cargar descomprimida).
- Firefox: cargar `packages/extension/dist-firefox` desde `about:debugging` → "Cargar complemento temporal" (build Manifest V2 con página de fondo persistente; sin probar aún en Firefox real).
- Las URLs del relay y la PWA quedan fijadas en el build (`RELAY_URL` / `REMOTE_URL`).

### 4. Emparejar

1. Popup de la extensión → pestaña **Dispositivos** → **Generar código** (válido 5 min, un solo uso, 5 intentos fallidos lo queman).
2. En el teléfono / otro navegador escanea el QR o abre la PWA e ingresa `XXXX-XXXX`.
3. El dispositivo guarda un token propio y reconecta solo. **Desvincular todos** en el popup revoca todos los dispositivos al instante.

Desarrollo local del relay: `npm run dev --workspace=@yt-hub/relay` (puerto 8787) y construir con los valores por defecto.

### Actualizar la extensión tras un deploy

Cada deploy a Vercel reconstruye la extensión y publica sus zips junto con la PWA (`/yt-hub-extension-chrome.zip`, `/yt-hub-extension-firefox.zip`), así que siempre hay un zip al día. Para tomar cambios del código de la extensión: baja el zip desde `/extension.html`, descomprímelo sobre la carpeta cargada y pulsa **recargar** en `chrome://extensions`. Cambios solo de la PWA (HTML/CSS/JS de `packages/remote`) no requieren actualizar la extensión. Con la Web Store la actualización es automática.

## Funciones de la PWA

- **Gestos:** deslizar la portada a izquierda/derecha = anterior/siguiente; deslizar hacia arriba desde la barra inferior = abrir la cola. Vibración háptica en acciones.
- **Instalable:** service worker cachea el shell; si ya tenías la PWA abierta, recarga para activar la nueva versión.
- **Navegar:** la PWA puede enviar el comando `navigate` para abrir contenido dentro de la pestaña de YouTube / YouTube Music. La extensión prefiere la pestaña instalada como PWA (`isPwa`).
- **Varias computadoras:** la PWA guarda los emparejamientos y permite cambiar entre ellos, renombrar, quitar o añadir otra desde una hoja inferior.
- **Pantalla bloqueada:** controles vía `mediaSession`; el audio silencioso se activa solo en el primer toque (ya no hay botón). iOS no deja leer los botones físicos de volumen: usa el slider.
- **Interfaz:** diseño glass, portada completa sobre fondo difuminado, título en 2 líneas.

## Publicar la extensión en la Chrome Web Store

Guía en [`store/PUBLICAR.md`](store/PUBLICAR.md); textos, permisos y respuestas de privacidad en [`store/FICHA.md`](store/FICHA.md). Política de privacidad: `/privacy.html`. Los íconos se regeneran con `scripts/make-icons.mjs`.

## Modo red local (legado)

El puente local (`npm start`, HTTP `4242` / HTTPS `4243`) sigue en el repo y sus tests corren con `npm test`, pero **la extensión ya no lo usa**: siempre se conecta al relay configurado en el build. La PWA actual tampoco se sirve desde ahí; úsala desde Vercel. Los pasos de PIN/QR local y de instalar el certificado `ca.crt` en iOS ya no aplican al flujo normal.

## Variables de entorno del servidor (legado)

- `PORT` (por defecto `4242`)
- `HOST` (por defecto `0.0.0.0`)

## Tests y verificación

```bash
npm run typecheck
npm test
```
