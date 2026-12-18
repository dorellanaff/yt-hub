# Publicar YT Hub en la Chrome Web Store

## Antes de subir
1. `RELAY_URL=https://yt-hub-relay.yt-hub.workers.dev REMOTE_URL=https://yt-hub-remote.vercel.app npm run build`
2. Sube `packages/remote/dist/yt-hub-extension-chrome.zip` (o comprime tú el contenido de `packages/extension/dist/`; `manifest.json` debe quedar en la raíz del zip).
3. Subir versión nueva = subir `version` en `packages/extension/src/manifest.json` (debe ser mayor que la publicada).
4. La política de privacidad ya queda en `https://yt-hub-remote.vercel.app/privacy.html` (se despliega con la PWA; verifica que abre antes de enviar).

> Textos, permisos y respuestas del formulario ya redactados en `store/FICHA.md`; capturas en `store/screenshots/`.

## Pasos
1. Cuenta de desarrollador: https://chrome.google.com/webstore/devconsole → pago único de **5 USD**, activar verificación en 2 pasos.
2. **Add new item** → subir el zip.
3. Pestaña **Store listing**:
   - Idioma por defecto: Español (hay `_locales` en es y en).
   - Descripción larga (ver abajo), categoría **Productivity** (o Entertainment).
   - Icono 128×128: `store/logo-128.png`.
   - Captura(s) **1280×800** (mínimo 1, hasta 5): popup de la extensión + PWA en el celular. *Las tienes que tomar tú con la extensión instalada.*
   - Small promo tile 440×280: `store/promo-small-440x280.png`. Marquee (opcional) 1400×560: `store/promo-marquee-1400x560.png`.
4. Pestaña **Privacy**:
   - **Single purpose**: «Controlar de forma remota la reproducción de YouTube y YouTube Music de la computadora del usuario desde otro dispositivo propio.»
   - Justificación de permisos (copiar tal cual):
     - `host_permissions` youtube.com / music.youtube.com: leer el estado del reproductor (título, progreso, volumen, cola) y ejecutar comandos (play, pausa, siguiente, volumen) en las pestañas del usuario. Es la función central; no se accede a ningún otro sitio.
     - `scripting`: reinyectar el script de control en pestañas de YouTube abiertas antes de instalar/actualizar la extensión.
     - `storage`: guardar localmente los datos de emparejamiento.
     - `alarms`: mantener viva la conexión con el relé mientras hay dispositivos emparejados (el service worker MV3 se suspende).
   - **Remote code**: No (todo el código va empaquetado).
   - **Data usage**: marcar «Website content» y «Web history/User activity» solo si el formulario lo pide para título/URL de pestañas de YouTube; declarar que **no se vende**, **no se usa para fines ajenos a la función** y **no se usa para crédito/préstamos**. Marcar las 3 certificaciones.
   - **Privacy policy URL**: `https://yt-hub-remote.vercel.app/privacy.html`
5. Pestaña **Distribution**: público (o *Unlisted* para empezar), todas las regiones.
6. **Submit for review**. Primera revisión: normalmente 1–3 días, a veces hasta 1–2 semanas.

## Descripción larga (ES)
Controla YouTube y YouTube Music de tu computadora desde tu celular u otro navegador, desde cualquier lugar y sin instalar nada más.

• Emparejamiento con un código corto de un solo uso (válido 5 minutos).
• Reproducir/pausar, anterior/siguiente, barra de progreso, volumen, me gusta, cola y cambio de pestaña.
• Control desde la pantalla de bloqueo del teléfono.
• Hasta 10 dispositivos por extensión y botón para desvincular todos.
• Sin cuentas, sin anuncios, sin analítica.

Solo lee el estado de tus pestañas de YouTube / YouTube Music y lo retransmite cifrado a tus dispositivos emparejados. No se guarda historial.

YT Hub es un proyecto independiente y no está afiliado a YouTube ni a Google.

## ¿Lo aprobarán?
Probabilidad **buena** (≈75–85 % a la primera) si cuidas esto:
- **Permisos mínimos**: ya quitamos `tabs` y `localhost`; solo quedan hosts de YouTube + scripting/storage/alarms. Cada uno tiene justificación arriba.
- **Marca**: el nombre no es «YouTube …» y la descripción aclara que no hay afiliación. Evita usar el logo de YouTube en capturas/íconos.
- **Privacidad**: el formulario debe coincidir con `privacy.html` (se transmiten títulos/portadas a un relé de terceros: Cloudflare). Declararlo honestamente es lo que más rechazos evita.
- **Un solo propósito**: no mezclar funciones ajenas.
- **Capturas reales** y descripción que coincida con lo que hace la extensión.
- Riesgo residual: reviso manual por «contenido de terceros» (YouTube) y por la conexión a un servidor externo. Si lo rechazan suele ser por justificación de permisos o política de datos: se corrige y se reenvía.
