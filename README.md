# YT Hub

Controla **YouTube** y **YouTube Music** desde cualquier lugar: una extensión de navegador y una PWA (iPhone u otro navegador) que se emparejan con un código corto de un solo uso. Sin hosting propio: relay en Cloudflare Workers (gratis) y PWA en Vercel.

- **Demo / app:** https://yt-hub-navy.vercel.app
- **Instalar la extensión:** https://yt-hub-navy.vercel.app/extension.html
- Chrome, Edge, Brave y Opera (Manifest V3); Firefox experimental (MV2).
- Contexto técnico para desarrolladores y agentes: [`CLAUDE.md`](CLAUDE.md) (idéntico a [`GEMINI.md`](GEMINI.md)).

## Arquitectura

- `packages/shared`: Tipos y protocolo WebSocket compartidos entre extensión, servidor y app móvil.
- `packages/server`: Servidor puente HTTP + WebSocket en Node.js/TypeScript (`0.0.0.0:4242`), generación de código QR y PIN de emparejamiento de 6 dígitos.
- `packages/remote`: PWA nativa para móvil (Safari/iPhone "Agregar a inicio", Chrome Android). Desplegada en Vercel; incluye service worker (caché del shell, `yt-hub-shell-v2`) y gestos táctiles.
- `packages/extension`: Extensión de Chrome (Manifest V3) para controlar pestañas de YouTube / YouTube Music y conectarse al puente local.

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

### Funciones de la PWA

- **Gestos:** deslizar la portada a izquierda/derecha = anterior/siguiente; deslizar hacia arriba desde la barra inferior = abrir la cola. Vibración háptica en acciones.
- **Instalable:** service worker cachea el shell; si ya tenías la PWA abierta, recarga para activar la nueva versión.
- **Navegar:** la PWA puede enviar el comando `navigate` para abrir contenido dentro de la pestaña de YouTube / YouTube Music. La extensión prefiere la pestaña instalada como PWA (`isPwa`).
- **Varias computadoras:** la PWA guarda los emparejamientos y permite cambiar entre ellos, renombrar, quitar o añadir otra desde una hoja inferior.
- **Pantalla bloqueada:** controles vía `mediaSession`; el audio silencioso se activa solo en el primer toque (ya no hay botón). iOS no deja leer los botones físicos de volumen: usa el slider.
- **Interfaz:** diseño glass, portada completa sobre fondo difuminado, título en 2 líneas.

### Publicar la extensión en la Chrome Web Store

Guía en [`store/PUBLICAR.md`](store/PUBLICAR.md); textos, permisos y respuestas de privacidad en [`store/FICHA.md`](store/FICHA.md). Política de privacidad: `/privacy.html`. Los íconos se regeneran con `scripts/make-icons.mjs`.

### 4. Emparejar

1. Popup de la extensión → pestaña **Dispositivos** → **Generar código** (válido 5 min, un solo uso, 5 intentos fallidos lo queman).
2. En el teléfono / otro navegador escanea el QR o abre la PWA e ingresa `XXXX-XXXX`.
3. El dispositivo guarda un token propio y reconecta solo. **Desvincular todos** en el popup revoca todos los dispositivos al instante.

Desarrollo local del relay: `npm run dev --workspace=@yt-hub/relay` (puerto 8787) y construir con los valores por defecto.

## Modo red local (legado)

El servidor puente local (`npm start`) sigue en el repo, pero la extensión ya no ofrece cambiar de modo desde el popup: siempre usa el relay configurado en el build.

## Cómo usar (red local)

### 1. Cargar la extensión en Chrome

1. Abre `chrome://extensions` en Google Chrome.
2. Activa **Modo de desarrollador** (esquina superior derecha).
3. Haz clic en **Cargar descomprimida** y selecciona la carpeta:
   `packages/extension/dist`
4. Abre una pestaña con [YouTube Music](https://music.youtube.com) o [YouTube](https://www.youtube.com). Desde el popup de la extensión ya puedes controlar la reproducción directamente en Chrome.

### 2. Iniciar el servidor puente para iPhone

```bash
npm start
```

El servidor mostrará en terminal:
- La URL local de tu red Wi-Fi (y Tailscale si está activo).
- Un **código QR** y un **PIN de 6 dígitos**.
- También puedes ver el código QR y el PIN en la pestaña **Dispositivos** dentro del popup de la extensión de Chrome.

### 3. Conectar tu iPhone

1. Asegúrate de que tu iPhone y tu computadora estén en la **misma red Wi-Fi** (o conectados por Tailscale).
2. Escanea el código QR con la cámara del iPhone (te llevará directo con el token de acceso) **o** abre `http://<IP-DE-TU-PC>:4242` en Safari e ingresa el PIN de 6 dígitos.
3. En Safari, toca **Compartir → Agregar a pantalla de inicio** para usarla como app independiente.
4. **Controles en pantalla bloqueada de iPhone:** iOS exige **HTTPS** para `navigator.mediaSession`. El servidor inicia HTTP (`4242`) y HTTPS (`4243`). En tu iPhone abre `http://<IP-DE-TU-PC>:4242/ca.crt` una sola vez para instalar y confiar en el certificado local (**Ajustes → Perfil descargado → Instalar** y luego **Ajustes → General → Información → Configuración de confianza de certificados → Activar**). Luego entra a `https://<IP-DE-TU-PC>:4243` (el QR ya apunta ahí) y activa **Pantalla bloqueada**.

## Variables de entorno del servidor

- `PORT` (por defecto `4242`)
- `HOST` (por defecto `0.0.0.0`)

## Tests y verificación

```bash
npm run typecheck
npm test
```
