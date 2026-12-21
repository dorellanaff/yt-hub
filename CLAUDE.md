# YT Hub — contexto del proyecto

> Este archivo y `GEMINI.md` deben tener **exactamente el mismo contenido**. Si editas uno, replica el cambio en el otro en el mismo paso (ver regla global de sincronización).

## Qué es

Monorepo que controla **YouTube / YouTube Music** desde una extensión de navegador y desde una PWA (iPhone u otro navegador), **desde cualquier lugar**, sin hosting propio y gratis. Emparejamiento por código corto de un solo uso.

```
Extensión (Chrome/Edge/Brave/Opera, Firefox experimental) ─wss─► Relay (Cloudflare Worker + Durable Object) ◄─wss─ PWA (Vercel)
```

## Despliegue actual

| Pieza | Dónde | URL |
|---|---|---|
| Relay | Cloudflare Workers (cuenta personal) | `https://yt-hub-relay.yt-hub.workers.dev` (`/health` → `{"ok":true}`) |
| PWA | Vercel, proyecto `yt-hub` (team `daniel-orellanas-projects`), auto-deploy desde `main` | `https://yt-hub-remote.vercel.app` |
| Página de instalación de la extensión | misma PWA | `/extension.html` (zips Chrome y Firefox) |
| Repo | GitHub personal `dorellanaff/yt-hub` (público desde 2026-12-21) | remoto SSH `git@github-dorellanaff:dorellanaff/yt-hub.git` |

Variables en Vercel: `RELAY_URL` (Production/Preview/Development). El build de la extensión usa `RELAY_URL` y `REMOTE_URL` (fallback `VERCEL_PROJECT_PRODUCTION_URL`).

## Estructura (`packages/`)

- `shared`: tipos y protocolo (WebSocket local + protocolo del relay: alfabeto del código, TTL, close code 4001, helpers de código).
- `relay`: Cloudflare Worker + `RoomDO` (Durable Object con SQLite, WebSocket Hibernation, un room por extensión).
  - Rutas: `POST /api/rooms`, `POST /api/rooms/:id/code`, `POST /api/pair`, `GET /api/rooms/:id/session|status`, `POST /api/rooms/:id/revoke`, `GET /ws?room=&role=&token=`, `/health`.
- `extension`: MV3 (Chromium) + build MV2 experimental para Firefox. Salidas `dist/` y `dist-firefox/`. Popup con pestaña "Dispositivos" (generar código, QR, desvincular todos). Íconos y logo: `scripts/logo.mjs` + `scripts/make-icons.mjs` (resvg) generan los PNG versionados (`extension/src/icons`, `remote/src/icon-*.png`, `store/`); los builds solo los copian. Publicación en Web Store: `store/PUBLICAR.md` (pasos) y `store/FICHA.md` (textos, permisos, privacidad; capturas en `store/screenshots/01..05.png`). Las capturas se regeneran con `node store/make-screenshots.mjs` (tras `npm run build`): usa la PWA y el popup reales de los `dist/` con datos ficticios y WebSocket/`chrome.*` simulados vía Playwright (módulo en `~/security-scans/node_modules/playwright`, o `PLAYWRIGHT_PATH`); si cambia la UI, vuelve a correrlo y commitea los PNG. **No hay sección "Avanzado"**: las URLs quedan fijas en el build.
- `remote`: PWA nativa (esbuild; `gestures.ts`: swipe en portada = anterior/siguiente, swipe-up en barra inferior abre cola; `devices.ts`: varias computadoras emparejadas en localStorage (`yt_hub_devices`) con selector en hoja inferior, renombrar/quitar; `sw.js` cachea shell `yt-hub-shell-v19`). Bundle `remote.js` (NO llamarlo `app.js`: Vercel lo toma por entrypoint Node y devuelve 500). Genera `silence.wav` y los zips de la extensión en `dist/`. Páginas: `index.html`, `extension.html`, `privacy.html` (política para la Web Store), `404.html`. El audio silencioso de pantalla bloqueada se activa solo en el primer toque (ya no hay botón). Escáner QR en la vista de emparejar (`scan-btn`; `BarcodeDetector` si existe, si no `jsqr`; acepta URL con `?code=` o código crudo; requiere HTTPS y permiso de cámara). iOS no permite leer los botones físicos de volumen desde una web: el volumen se controla con el slider.
- `server`: puente local HTTP+WS (modo red local, **legado**; la extensión ya no lo usa). Sirve `404.html` con status 404.

## Comandos

```bash
npm install
npm run build        # shared + extension + remote + relay
npm run typecheck
npm test             # solo hay test en server
npm run test:harness --workspace=@yt-hub/extension   # harness content-script (DOM falso en vm; buildea antes de correr)
npm run dev --workspace=@yt-hub/relay   # relay local :8787
cd packages/relay && npx wrangler deploy
RELAY_URL=... REMOTE_URL=... npm run build   # extensión con tus URLs
```

- **Búsqueda desde el teléfono**: botón "Buscar" en la barra inferior de la PWA abre una hoja con campo, selector YT Music/YouTube y últimas 8 búsquedas (`localStorage` `yt_hub_search_history`). Flujo: PWA manda comando `search` (`query`, `site`) → `background.ts` (`handleSearch`) delega el `fetch` al content script de una pestaña del mismo sitio, que llama a la API interna (`/youtubei/v1/search`, sin llave; YT Music filtrado a canciones). **No hacerlo desde el service worker: YouTube responde 403 al origen `chrome-extension://`**; por eso hace falta una pestaña abierta del sitio elegido → `ext:searchResults` → relay lo reenvía como `remote:searchResults` a todos los remotos → la PWA lista resultados. Tocar uno manda `playVideo` (`videoId`, `site`): la extensión usa una pestaña del mismo sitio (`yt-navigate` con `watchEndpoint`, fallback `location.href`) o abre una nueva si no hay. Parser y request en `shared` (`buildSearchRequest`, `parseSearchResponse`); si YouTube cambia la forma de la respuesta, rompe ahí. Requiere desplegar el relay (`wrangler deploy`) y recargar la extensión (v1.2.1).
- Comando `navigate` (PWA→extensión): navega dentro de la pestaña de YouTube/YT Music (evento `yt-navigate`, fallback a URL). El estado incluye `isPwa`; la extensión prefiere la pestaña instalada como PWA (`background.ts`).

## Protocolo de emparejamiento

- Código `XXXX-XXXX` = 4 chars de room + 4 de secreto; alfabeto `ABCDEFGHJKMNPQRSTUVWXYZ23456789`.
- TTL 5 min, un solo uso, se quema tras 5 intentos fallidos. Tokens guardados como SHA-256. Máx. 10 dispositivos por room.
- "Desvincular todos" cierra los remotos con WS close code **4001**; la PWA vuelve a la vista de emparejar.
- El room se crea de forma perezosa al generar el primer código.
- Tokens van en la query del WS (riesgo: pueden aparecer en logs).
- Keepalive: `ping`/`pong` con `setWebSocketAutoResponse` (no despierta el DO). Extensión 20 s, PWA 25 s.
- La extensión deduplica `ext:state` (solo cambios reales; el progreso lo interpola la PWA) para cuidar la cuota gratis.

## Cuota gratis (verificada en docs de Cloudflare; re-verificar antes de depender)

Durable Objects: 100k req/día, 13.000 GB-s/día, mensajes WS entrantes cuentan 20:1, salientes gratis, 5 GB. Workers: 100k req/día.

## Trampas conocidas

- **PWA iOS edge-to-edge (isla dinámica) — resuelto, NO tocar sin leer esto.** Config: `viewport-fit=cover` + `apple-mobile-web-app-status-bar-style=black-translucent` (se leen al **instalar** el ícono: cambiarlos exige borrar y reagregar el ícono; el CSS no).
  - Síntoma: iOS abre el viewport más corto que la pantalla por el inset superior (59pt en iPhone 16) y pinta la franja con el fondo de `html` (franja plana abajo, contenido cortado).
  - Solución verificada en iPhone 16 / iOS 27.2 con la página de prueba `vp-test.html`: `html, body { height: 100vh }` (dentro de `@media (display-mode: standalone)`, fuera queda `100dvh`) con `overflow:hidden`; las vistas usan `height:100%` del body. `100vh` = pantalla completa y fuerza a iOS a agrandar el viewport.
  - Falla (probado): `100dvh` en body (SHORT 59pt), `100lvh`/`screen.height` en capas fixed o body mientras `html` queda corto (contenido cortado), `position:fixed` en html/body, capas `bottom:-260px`, variante `dvh+minh+hidden` (SHORT). Comportamiento no del todo determinista: si reaparece la franja, ver WebKit bugs 313800 / 301994 / 301108 / 254868.
  - Con `black` (opaca) funciona sin trucos pero la barra de estado es una franja negra; es el fallback (`git revert` de cdedcd2 y siguientes).
  - Legibilidad de hora/isla: `.ambient::after` = escrim sólido (`var(--bg)`) hasta `env(safe-area-inset-top)` y degradado 14px; el contenido arranca en `inset-top + 12px` (`.remote-view`) para que los chips "Conectado"/"YT Music" no queden en el degradado.
  - Botones de transporte: fondo `rgba(255,255,255,.1)` (el negro `rgba(11,12,16,.72)` se veía feo sobre el arte).
  - La línea gris bajo la hora la dibuja iOS, no la app.
  - `vp-test.html` (página de prueba de viewport, 6 variantes) se eliminó tras confirmar el fix; está en el historial (commit 4bdcc64) si hace falta repetir la prueba.
  - Cada cambio de CSS sube la caché del SW (`yt-hub-shell-vN`); versión actual v19.
  - **Historial de intentos fallidos** (commits en `main`): `7d0a3a8` html/body `position:fixed`; `4f7c89f` capas `bottom:-260px`; `4de53c8` `100lvh` + wrapper `.ambient`; `a5c1d4d` JS `--app-h = screen.height`; `05fe2d9` sin `cover` + `black` (funciona, barra opaca); `9e8b204` `cover`+`translucent` con `dvh` (volvió la franja, revertido en `8e34ea0`); `cdedcd2` fix final `100vh` standalone; `05e22bf` barra superior sólida + botones claros; `ad3803c`/`accdbf7` chips bajados (28px → 12px).
  - **Cómo probar un cambio de viewport**: desplegar una página aparte (sin manifest) con `cover`+`translucent`, instalarla en el iPhone, relanzar la app tras cada variante y leer `innerHeight` vs `screen.height` (en iPhone 16: 852; SHORT = 793). El tamaño se decide al **abrir** la app.
  - Referencia: `/home/dorellana/lab/bible-frontend` usa `statusBarStyle: default` (barra opaca, sin `cover`): sirve de fallback, no de edge-to-edge. `/home/dorellana/lab/ccg-event` no es una PWA (solo `100vh`).
  - Fuentes del análisis (revisor Opus): livingsparks/ios-pwa-status-bar-gap, WebKit bugs 313800, 301994, 301108, 254868, 316008, firt.dev/notes/pwa-ios.

- **Vercel**: `vercel.json` lleva `"framework": null`. Vercel bloquea deploys cuyo autor de commit no tiene permiso: en este repo el git local usa `dorellanaff` + `14044249+dorellanaff@users.noreply.github.com` (el email global es el de trabajo; no usarlo aquí).
- Las páginas web no pueden abrir `chrome://`; `extension.html` ofrece botón de copiar la dirección.
- Queue del popup: `.queue-item` con `flex:0 0 auto` (si no, flex-shrink aplasta las filas).
- Firefox: build MV2 sin probar en Firefox real.
- **Botones play/next "a veces no andan" (corregido, v1.2.2):** causas eran acumulativas: `handleCommand` mandaba el comando a una pestaña sin content script vivo (recarga de extensión, pestaña descartada/cerrada) y fallaba sin reintentar; la guarda `__ytHubInitialized` impedía re-registrar el listener al reinyectar; comandos solapados competían con `play()` pendiente (AbortError); `clickFirst` clickeaba botones ocultos/duplicados y daba OK; la PWA perdía comandos durante reconexiones del WS; el popup tragaba errores; alarma keepalive de 60s > vida idle del SW MV3 (~30s). Ahora: `sendToTab` inyecta+reintenta, `resolveCommandTabId` refresca y reelige pestaña, re-inyección reemplaza listener/observer, comandos serializados, play/pause clickea el botón del player con fallback a `<video>`, cola de comandos en la PWA mientras reconecta, alarma 30s. Si vuelve: mirar primero si el tabId del snapshot sigue vivo y si el botón clickeado es visible/habilitado. (v1.2.3: un revisor independiente cazó que la serialización era no-op — `run()` devolvía `void` y la cadena avanzaba al instante —; corregido con `run` async, polling de 1.2s en `setPlaying`, retry de `sendToTab` solo ante "Receiving end does not exist", acciones tab-relativas sin fallback de pestaña, cola PWA con expiración 10s por sala, catch en call sites. Regresión cubierta por `packages/extension/test/content-script.harness.mjs`. v1.2.4 (re-revisión): el retry a otra pestaña solo corre ante "Receiving end does not exist" (un "port closed" puede significar que ya ejecutó), acciones strictas sin tabId también fallan en vez de adivinar, coalesce de la cola PWA por acción+tabId, `refreshAllTabs().catch` en todos los call sites del popup. Residuales conocidos: flip del botón >1.2s igual pelea con el fallback; `opacity` de un ancestro no se detecta; `play()` que resuelve tras el timeout de 3s igual reproduce.)

## Pendientes / sin resolver

(Resuelto: typecheck limpio; botón pantalla bloqueada usa `ensureEnabledOnGesture` dentro del click. Email de trabajo en 2 commits viejos: el usuario dijo que no importa.)

- Sin probar: Firefox real, pestaña real de YouTube contra el relay desplegado.
- iPhone real (16, iOS 27.2): edge-to-edge con isla dinámica confirmado en captura; afinar a ojo la separación de los chips "Conectado"/"YT Music" respecto a la isla (hoy `inset-top + 12px`). Si la franja gris de abajo reaparece de forma intermitente: ver bugs de WebKit arriba o volver a la barra opaca.
- Sin rate limit en `POST /api/rooms` (riesgo si se comparte la URL).

## Ideas de mejora del player (backlog, sin implementar)

Ya existen: play/pause, next/prev, seek, volumen/mute, like/dislike, shuffle, repeat, cola con salto a índice, navegar, foco de pestaña, gestos, Media Session, varias computadoras, búsqueda con resultados y reproducción. Recomendación de orden: velocidad, saltar ±15 s, temporizador, letras (entran en la arquitectura actual sin tocar el relay). Cada comando nuevo = valor en `CommandAction` (`shared`) + handler en la extensión.

**Fácil**
- Velocidad de reproducción (0.75×–2×), comando `setRate`.
- Saltar ±10/15 s (botones o doble toque en portada).
- Temporizador de apagado (tras N min o al final de la canción).
- Háptica al tocar botones (iOS limitado: `navigator.vibrate` no existe; feedback visual).
- Color dinámico sacado de la portada.
- Atajos de volumen con pasos de 5 % e indicador flotante.

**Medio**
- Letras: leer la pestaña de letras de YT Music con `selectTab` y mostrarlas sincronizadas.
- Gestionar la cola: quitar, reordenar, "reproducir siguiente", "añadir a la cola" (comandos nuevos sobre el DOM de YT).
- Agregar a playlist / guardar en biblioteca.
- Capítulos de video (lista con saltos y marcas en la barra).
- Calidad de video y subtítulos (on/off, idioma).
- Historial reciente en `localStorage` con "volver a reproducir".
- Layout compacto/mini (Live Activity no es posible en PWA).

**Grande**
- Detectar llamadas para atenuar/pausar (no hay forma desde PWA).
- Computadora "activa" con pausa automática de las demás.
- Audio al teléfono en vez de la PC (complejo, choca con DRM).
- Estadísticas de escucha locales.
- Notificación de escritorio al cambiar de canción (extensión).
- Atajos de teclado globales con `chrome.commands`.

## Reglas de trabajo (del usuario)

- Idioma: español. Modo caveman (full) en respuestas; código, commits y avisos de seguridad en texto normal.
- Cuenta GitHub personal `dorellanaff` (nunca `gh auth switch`; usar `GH_TOKEN=$(gh auth token -u dorellanaff) gh ...`). SSH: anteponer `export SSH_AUTH_SOCK=/tmp/ssh-agent-claude.sock;` y nunca pedir la passphrase.
- Commits/PRs: sin menciones a Claude/IA ni `Co-Authored-By`; solo el cambio técnico.
- Mantener `CLAUDE.md` y `GEMINI.md` idénticos.
- Tras **cada cambio**: correr `npm run build` con `RELAY_URL`/`REMOTE_URL` (empaqueta extensión + zips + PWA con lo último; el orden de workspaces ya garantiza extensión antes que remote), commit y `git push origin main` (Vercel despliega solo desde `main`). Sin esperar a que lo pida cada vez.
- **Cada deploy a Vercel debe dejar el zip de la extensión listo**: el build de Vercel (`vercel.json`: shared → extension → remote) reconstruye la extensión y `packages/remote/build.mjs` publica `/yt-hub-extension-chrome.zip` y `/yt-hub-extension-firefox.zip` junto con la PWA. No cambiar ese orden ni quitar el paso. Tras cada push a `main` que toque código de la extensión (`packages/extension`, `packages/shared`), verificar que el zip en vivo esté actualizado (`curl -sI https://yt-hub-remote.vercel.app/yt-hub-extension-chrome.zip` → 200) y subir `version` en `packages/extension/src/manifest.json`. Para recargar la extensión: descargar el zip desde `/extension.html`, descomprimir sobre la carpeta cargada y pulsar "recargar" en `chrome://extensions`.
