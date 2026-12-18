# Ficha de la Chrome Web Store — todo listo para copiar/pegar

Archivos: zip `packages/remote/dist/yt-hub-extension-chrome.zip` · ícono `store/logo-128.png` · capturas `store/screenshots/01..05.png` (1280×800, regenerables con `node store/make-screenshots.mjs`) · tile pequeño `store/promo-small-440x280.png` · marquee `store/promo-marquee-1400x560.png`.
Pasos y cuenta de desarrollador (5 USD): ver `store/PUBLICAR.md`.

## 1. Pestaña "Store listing"

**Nombre (ES):** YT Hub: control remoto
**Nombre (EN):** YT Hub: Remote Control
*(ya viene del manifest vía `_locales`; no lo cambies a mano)*

**Resumen (máx. 132 caracteres)**
- ES: Controla YouTube y YouTube Music de tu computadora desde tu celular u otro navegador, con un código de un solo uso.
- EN: Control YouTube and YouTube Music on your computer from your phone or another browser, using a one-time pairing code.

**Categoría:** Productivity (alternativa: Entertainment) · **Idioma:** Español (agrega también English).

**Descripción detallada (ES)**
```
Controla YouTube y YouTube Music de tu computadora desde tu celular u otro navegador, desde cualquier red y sin instalar nada más en el teléfono.

CÓMO FUNCIONA
1. Instala la extensión y abre YouTube o YouTube Music.
2. En el popup, pestaña "Dispositivos", genera un código (válido 5 minutos, un solo uso).
3. En tu celular abre https://yt-hub-remote.vercel.app, escanea el QR o escribe el código. Listo.

QUÉ PUEDES HACER
• Reproducir / pausar, anterior / siguiente y mover la barra de progreso.
• Subir y bajar el volumen, silenciar, me gusta / no me gusta.
• Buscar canciones o videos desde el teléfono y reproducirlos en la computadora.
• Ver la portada, el título y la cola de reproducción.
• Cambiar entre pestañas de YouTube abiertas.
• Controlar varias computadoras desde un mismo teléfono (PC, Mac, oficina).
• Hasta 10 dispositivos por extensión y botón para desvincularlos todos al instante.
• Funciona con la pantalla del teléfono bloqueada.
• Instálala en el teléfono como app (PWA): sin cuentas, sin anuncios, sin analítica.

PRIVACIDAD
Solo lee el estado de tus pestañas de YouTube / YouTube Music y lo retransmite cifrado a tus dispositivos emparejados. No se guarda historial ni se vende ningún dato. Política: https://yt-hub-remote.vercel.app/privacy.html

YT Hub es un proyecto independiente y no está afiliado, patrocinado ni respaldado por YouTube ni Google.
```

**Descripción detallada (EN)**
```
Control YouTube and YouTube Music on your computer from your phone or another browser, from any network, with nothing to install on the phone.

HOW IT WORKS
1. Install the extension and open YouTube or YouTube Music.
2. In the popup, "Dispositivos" (Devices) tab, generate a code (valid 5 minutes, single use).
3. On your phone open https://yt-hub-remote.vercel.app, scan the QR or type the code. Done.

WHAT YOU CAN DO
• Play / pause, previous / next and seek.
• Volume, mute, like / dislike.
• Search songs or videos from the phone and play them on the computer.
• See cover art, title and the play queue.
• Switch between open YouTube tabs.
• Control several computers from one phone (PC, Mac, office).
• Up to 10 devices per extension, with a one-click "unpair all".
• Works with the phone screen locked.
• Install it on your phone as an app (PWA): no accounts, no ads, no analytics.

PRIVACY
It only reads the playback state of your own YouTube / YouTube Music tabs and relays it, encrypted, to your paired devices. No history is stored and nothing is sold. Policy: https://yt-hub-remote.vercel.app/privacy.html

YT Hub is an independent project and is not affiliated with, sponsored by or endorsed by YouTube or Google.
```

**Capturas (en este orden y con este texto alternativo)**
1. `01.png` — Tu YouTube, en el control de tu celular
2. `02.png` — Busca y reproduce desde el celular
3. `03.png` — Empareja con un código de un solo uso
4. `04.png` — Varias computadoras, un solo control
5. `05.png` — Control total, incluso con la pantalla bloqueada

**Sitio web oficial / Soporte:** `https://yt-hub-remote.vercel.app` · soporte: `https://github.com/dorellanaff/yt-hub` *(el repo es privado: usa tu correo de contacto o crea un repo público solo para issues)*.

## 2. Pestaña "Privacy"

**Single purpose (propósito único)**
- ES: Controlar de forma remota la reproducción de YouTube y YouTube Music de la computadora del usuario desde otro dispositivo propio.
- EN: Remotely control YouTube and YouTube Music playback on the user's computer from another device the user owns.

**Justificación de permisos** (un campo por permiso)
| Permiso | Justificación (pegar) |
|---|---|
| Host: `https://www.youtube.com/*`, `https://music.youtube.com/*` | Leer el estado del reproductor (título, artista, portada, progreso, volumen, cola) y ejecutar los comandos que el usuario envía desde su celular (reproducir, pausar, siguiente, volumen). Es la función única de la extensión; no se accede a ningún otro sitio. |
| `scripting` | Reinyectar el script de control en pestañas de YouTube que ya estaban abiertas cuando se instala o actualiza la extensión, para que funcione sin recargarlas. |
| `storage` | Guardar localmente los datos de emparejamiento (identificador de sala y token) para no pedir el código otra vez. |
| `alarms` | Mantener viva la conexión con el servicio de retransmisión mientras hay dispositivos emparejados; el service worker de MV3 se suspende sin ella. |

**¿Usa código remoto?** No. Todo el código va empaquetado en la extensión.

**Data usage — qué marcar**
- ☑ **Web history** (se envía la URL de la pestaña de YouTube que se controla, solo a los dispositivos propios del usuario).
- ☑ **User activity** (comandos de reproducción).
- ☑ **Website content** (título, artista y portada del video/canción).
- ☐ Todo lo demás (PII, salud, finanzas, autenticación, comunicaciones, ubicación): **no**.
- Certificaciones (marcar las 3): no vendo datos a terceros · no los uso para fines ajenos a la función única · no los uso para determinar solvencia crediticia ni para préstamos.

**Privacy policy URL:** `https://yt-hub-remote.vercel.app/privacy.html`

## 3. Pestaña "Test instructions" (para el revisor)
```
No account or login needed.
1. Open https://music.youtube.com (or youtube.com) and play any video/song.
2. Click the YT Hub icon > "Dispositivos" tab > "Generar código de emparejamiento". A QR and a code like ABCD-EFGH appear.
3. On any other browser/phone open https://yt-hub-remote.vercel.app and type the code (or open the QR link).
4. The remote shows the current track; play/pause, next/previous, seek and volume act on the YouTube tab in the first browser.
5. "Desvincular todos los dispositivos" in the popup disconnects the remote immediately.
```

## 4. Pestaña "Distribution"
Visibilidad: **Public** (o *Unlisted* si quieres probar primero). Regiones: todas. Gratis.

## 5. Por qué es probable que la aprueben / riesgos
- Permisos mínimos y justificados; sin código remoto; propósito único claro.
- No usa "YouTube" como nombre ni su logo; aclara que no hay afiliación.
- La política de privacidad coincide con lo declarado (URL de pestaña incluida).
- Riesgos: (a) revisión manual por tocar contenido de terceros y enviar datos a un servidor externo → por eso la justificación debe ser exacta; (b) capturas que no reflejen la extensión real → las que hay son con datos de ejemplo, sustitúyelas por reales si el revisor lo pide; (c) correo de contacto verificado en la cuenta de desarrollador.
