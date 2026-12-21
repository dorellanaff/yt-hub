import { buildSearchRequest, parseSearchResponse } from '@yt-hub/shared';
import type { LikeState, PlayerState, QueueItem, RemoteCommand, SearchResult, SiteKind } from '@yt-hub/shared';

type YtHubMessageListener = (
  message: any,
  sender: chrome.runtime.MessageSender,
  sendResponse: (response?: any) => void
) => boolean;

declare global {
  interface Window {
    __ytHubInitialized?: boolean;
    __ytHubListener?: YtHubMessageListener;
    __ytHubObserver?: MutationObserver;
    __ytHubVideoCleanup?: () => void;
  }
}

type LocalPlayerSnapshot = Omit<PlayerState, 'tabId'>;

const SITE: SiteKind = location.hostname === 'music.youtube.com' ? 'ytmusic' : 'youtube';

function getVideo(): HTMLVideoElement | null {
  return (
    document.querySelector<HTMLVideoElement>('video.html5-main-video') ??
    document.querySelector<HTMLVideoElement>('video')
  );
}

function queryFirstText(selectors: string[]): string {
  for (const sel of selectors) {
    const el = document.querySelector(sel);
    const text = el?.textContent?.trim();
    if (text) return text;
  }
  return '';
}

function getYouTubeVideoId(): string | null {
  try {
    const url = new URL(location.href);
    return url.searchParams.get('v');
  } catch {
    return null;
  }
}

function getLikeState(): LikeState {
  if (SITE === 'ytmusic') {
    const renderer = document.querySelector('ytmusic-player-bar ytmusic-like-button-renderer');
    const status = renderer?.getAttribute('like-status')?.toUpperCase();
    if (status === 'LIKE') return 'like';
    if (status === 'DISLIKE') return 'dislike';

    const likeBtn = renderer?.querySelector<HTMLButtonElement>('#button-shape-like button, .like button');
    if (likeBtn?.getAttribute('aria-pressed') === 'true') return 'like';
    const dislikeBtn = renderer?.querySelector<HTMLButtonElement>('#button-shape-dislike button, .dislike button');
    if (dislikeBtn?.getAttribute('aria-pressed') === 'true') return 'dislike';
    return 'none';
  }

  const likeBtn = document.querySelector<HTMLButtonElement>(
    'segmented-like-dislike-button-view-model like-button-view-model button, #top-level-buttons-computed like-button-view-model button'
  );
  if (likeBtn?.getAttribute('aria-pressed') === 'true') return 'like';

  const dislikeBtn = document.querySelector<HTMLButtonElement>(
    'segmented-like-dislike-button-view-model dislike-button-view-model button, #top-level-buttons-computed dislike-button-view-model button'
  );
  if (dislikeBtn?.getAttribute('aria-pressed') === 'true') return 'dislike';

  return 'none';
}

function getModeButtonActive(kind: 'shuffle' | 'repeat'): boolean {
  const selectors = kind === 'shuffle'
    ? [
        'ytmusic-player-bar .shuffle',
        'ytmusic-player-bar [aria-label*="Shuffle" i]',
        'ytmusic-player-bar [aria-label*="Aleatorio" i]'
      ]
    : [
        'ytmusic-player-bar .repeat',
        'ytmusic-player-bar [aria-label*="Repeat" i]',
        'ytmusic-player-bar [aria-label*="Repetir" i]',
        '.ytp-repeat-button'
      ];
  const button = document.querySelector<HTMLElement>(selectors.join(','));
  if (!button) return false;
  if (button.getAttribute('aria-pressed') === 'true') return true;
  if (button.getAttribute('aria-checked') === 'true') return true;
  if (button.classList.contains('active') || button.classList.contains('toggled')) return true;
  const title = `${button.getAttribute('title') ?? ''} ${button.getAttribute('aria-label') ?? ''}`.toLowerCase();
  return kind === 'repeat'
    ? title.includes('one') || title.includes('una') || title.includes('all') || title.includes('todo')
    : false;
}

function getQueue(): QueueItem[] {
  const items: QueueItem[] = [];

  if (SITE === 'ytmusic') {
    const nodes = document.querySelectorAll('ytmusic-player-queue #contents ytmusic-player-queue-item');
    nodes.forEach((node, index) => {
      if (index >= 40) return;
      const title = node.querySelector('.song-title')?.textContent?.trim() ?? '';
      if (!title) return;
      const artist = node.querySelector('.byline')?.textContent?.trim() ?? '';
      const duration = node.querySelector('.duration')?.textContent?.trim() || undefined;
      const thumbnail = node.querySelector<HTMLImageElement>('img#img, img')?.src || undefined;
      const isCurrent = node.hasAttribute('selected');
      items.push({ index, title, artist, duration, thumbnail, isCurrent });
    });
    return items;
  }

  // Standard YouTube playlist panel when watching a playlist/mix
  const ytNodes = document.querySelectorAll('ytd-playlist-panel-renderer #items ytd-playlist-panel-video-renderer');
  ytNodes.forEach((node, index) => {
    if (index >= 40) return;
    const title = node.querySelector('#video-title')?.textContent?.trim() ?? '';
    if (!title) return;
    const artist = node.querySelector('#byline')?.textContent?.trim() ?? '';
    const duration = node.querySelector('span.ytd-thumbnail-overlay-time-status-renderer')?.textContent?.trim() || undefined;
    const thumbnail = node.querySelector<HTMLImageElement>('img')?.src || undefined;
    const isCurrent = node.hasAttribute('selected');
    items.push({ index, title, artist, duration, thumbnail, isCurrent });
  });

  return items;
}

function readState(): LocalPlayerSnapshot {
  const video = getVideo();
  const mediaMeta = navigator.mediaSession?.metadata;

  let title = mediaMeta?.title?.trim() ?? '';
  let artist = mediaMeta?.artist?.trim() ?? '';
  let thumbnail = mediaMeta?.artwork?.at(-1)?.src;

  if (SITE === 'ytmusic') {
    if (!title) {
      title =
        queryFirstText(['ytmusic-player-bar .title', 'ytmusic-player-bar yt-formatted-string.title']) ||
        document.title.replace(/\s*-\s*YouTube Music$/, '').trim();
    }
    if (!artist) {
      artist = queryFirstText(['ytmusic-player-bar .byline a', 'ytmusic-player-bar .byline']);
    }
    if (!thumbnail) {
      thumbnail = document.querySelector<HTMLImageElement>('ytmusic-player-bar img.image')?.src || undefined;
    }
  } else {
    if (!title) {
      title =
        queryFirstText(['h1.ytd-watch-metadata yt-formatted-string', '#title h1 yt-formatted-string']) ||
        document.title.replace(/\s*-\s*YouTube$/, '').trim();
    }
    if (!artist) {
      artist = queryFirstText(['#owner #channel-name a', '#upload-info #channel-name a']);
    }
    if (!thumbnail) {
      const videoId = getYouTubeVideoId();
      if (videoId) {
        thumbnail = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
      }
    }
  }

  return {
    site: SITE,
    isPwa: !window.matchMedia('(display-mode: browser)').matches,
    title: title || (SITE === 'ytmusic' ? 'YouTube Music' : 'YouTube'),
    artist,
    album: mediaMeta?.album || undefined,
    thumbnail,
    url: location.href,
    isPlaying: video ? !video.paused && !video.ended : false,
    currentTime: video && Number.isFinite(video.currentTime) ? video.currentTime : 0,
    duration: video && Number.isFinite(video.duration) ? video.duration : 0,
    volume: video && Number.isFinite(video.volume) ? video.volume : 1,
    muted: video ? video.muted : false,
    likeState: getLikeState(),
    shuffleActive: getModeButtonActive('shuffle'),
    repeatActive: getModeButtonActive('repeat'),
    queue: getQueue(),
    updatedAt: Date.now()
  };
}

function isClickable(el: HTMLElement): boolean {
  if ((el as HTMLButtonElement).disabled) return false;
  if (el.getAttribute('aria-disabled') === 'true') return false;
  // Skip hidden duplicates (mini-player, off-screen bars): clicking them reports
  // success here but YT ignores them, which looked like a dead button.
  if (el.getClientRects().length === 0) return false;
  try {
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || cs.opacity === '0') return false;
  } catch {
    // ignore: layout check above already passed
  }
  return true;
}

function clickFirst(selectors: string[]): boolean {
  for (const sel of selectors) {
    for (const el of document.querySelectorAll<HTMLElement>(sel)) {
      if (isClickable(el)) {
        el.click();
        return true;
      }
    }
  }
  return false;
}

const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function playPauseSelectors(): string[] {
  return SITE === 'ytmusic'
    ? [
        'ytmusic-player-bar .play-pause-button',
        'ytmusic-player-bar [aria-label*="Play" i]',
        'ytmusic-player-bar [aria-label*="Pause" i]',
        'ytmusic-player-bar [aria-label*="Reproducir" i]',
        'ytmusic-player-bar [aria-label*="Pausar" i]'
      ]
    : ['.ytp-play-button'];
}

async function tryVideoPlay(video: HTMLVideoElement): Promise<boolean> {
  try {
    // Bounded: a hung play() must not block the serialized command queue forever.
    await Promise.race([
      video.play(),
      delay(3000).then(() => {
        if (video.paused) throw new Error('play() timeout');
      })
    ]);
    return true;
  } catch {
    // AbortError when a load/pause interrupted play(): re-check instead of failing blind.
    await delay(150);
    return !video.paused;
  }
}

/** Desired state if given, otherwise toggle. Clicks the player's own button first
 *  (keeps YT Music's internal state in sync) and falls back to the <video> API. */
async function setPlaying(video: HTMLVideoElement, want?: boolean): Promise<{ ok: boolean; error?: string }> {
  const target = want ?? video.paused;
  if (video.paused === !target) return { ok: true };
  const wasPaused = video.paused;
  if (clickFirst(playPauseSelectors())) {
    // Poll up to ~1.2s: YT Music's click handler may flip `paused` late (track
    // load); falling back too early would fight the still-pending click toggle.
    for (let waited = 0; waited < 1200; waited += 100) {
      await delay(100);
      if (video.paused !== wasPaused) return { ok: true };
    }
  }
  if (target) {
    return (await tryVideoPlay(video)) ? { ok: true } : { ok: false, error: 'No se pudo reproducir' };
  }
  video.pause();
  return { ok: true };
}

function normalizeHost(host: string): string {
  return host.toLowerCase().replace(/^www\./, '');
}

function navigateInApp(target: URL): boolean {
  if (SITE === 'ytmusic') {
    const query = target.pathname === '/search' ? target.searchParams.get('q') : null;
    const app = query ? document.querySelector('ytmusic-app') : null;
    if (!app || !query) return false;
    app.dispatchEvent(
      new CustomEvent('yt-navigate', {
        bubbles: true,
        composed: true,
        detail: { endpoint: { searchEndpoint: { query } } }
      })
    );
    return true;
  }

  const query = target.pathname === '/results' ? target.searchParams.get('search_query') : null;
  const app = query ? document.querySelector('ytd-app') : null;
  if (!app || !query) return false;
  app.dispatchEvent(
    new CustomEvent('yt-navigate', {
      bubbles: true,
      composed: true,
      detail: {
        endpoint: {
          commandMetadata: {
            webCommandMetadata: {
              url: '/results?search_query=' + encodeURIComponent(query),
              webPageType: 'WEB_PAGE_TYPE_SEARCH'
            }
          },
          searchEndpoint: { query }
        }
      }
    })
  );
  return true;
}

async function executeCommand(
  cmd: RemoteCommand
): Promise<{ ok: boolean; error?: string; results?: SearchResult[] }> {
  const video = getVideo();

  switch (cmd.action) {
    case 'play': {
      if (!video) return { ok: false, error: 'No hay elemento de video en la pestaña' };
      return setPlaying(video, true);
    }
    case 'pause': {
      if (!video) return { ok: false, error: 'No hay elemento de video en la pestaña' };
      return setPlaying(video, false);
    }
    case 'toggle': {
      if (!video) return { ok: false, error: 'No hay elemento de video en la pestaña' };
      return setPlaying(video);
    }
    case 'next': {
      const clicked =
        SITE === 'ytmusic'
          ? clickFirst([
              'ytmusic-player-bar .next-button',
              'ytmusic-player-bar tp-yt-paper-icon-button.next-button',
              'ytmusic-player-bar [aria-label*="Next" i]',
              'ytmusic-player-bar [aria-label*="Siguiente" i]'
            ])
          : clickFirst(['.ytp-next-button']);
      return clicked ? { ok: true } : { ok: false, error: 'Botón Siguiente no disponible' };
    }
    case 'previous': {
      const clicked =
        SITE === 'ytmusic'
          ? clickFirst([
              'ytmusic-player-bar .previous-button',
              'ytmusic-player-bar tp-yt-paper-icon-button.previous-button',
              'ytmusic-player-bar [aria-label*="Previous" i]',
              'ytmusic-player-bar [aria-label*="Anterior" i]'
            ])
          : clickFirst(['.ytp-prev-button']);
      if (clicked) return { ok: true };
      if (video) {
        video.currentTime = 0;
        return { ok: true };
      }
      return { ok: false, error: 'Botón Anterior no disponible' };
    }
    case 'seek': {
      if (!video || typeof cmd.value !== 'number') return { ok: false, error: 'Seek inválido' };
      const max = Number.isFinite(video.duration) ? video.duration : Infinity;
      video.currentTime = Math.max(0, Math.min(max, cmd.value));
      return { ok: true };
    }
    case 'setVolume': {
      if (!video || typeof cmd.value !== 'number') return { ok: false, error: 'Volumen inválido' };
      const vol = Math.max(0, Math.min(1, cmd.value));
      video.volume = vol;
      if (vol > 0 && video.muted) video.muted = false;
      return { ok: true };
    }
    case 'toggleMute': {
      if (!video) return { ok: false, error: 'No hay elemento de video en la pestaña' };
      video.muted = !video.muted;
      return { ok: true };
    }
    case 'like': {
      const clicked =
        SITE === 'ytmusic'
          ? clickFirst([
              'ytmusic-player-bar ytmusic-like-button-renderer #button-shape-like button',
              'ytmusic-player-bar ytmusic-like-button-renderer .like button',
              'ytmusic-player-bar ytmusic-like-button-renderer [aria-label*="Like" i]',
              'ytmusic-player-bar ytmusic-like-button-renderer [aria-label*="Me gusta" i]'
            ])
          : clickFirst([
              'segmented-like-dislike-button-view-model like-button-view-model button',
              '#top-level-buttons-computed like-button-view-model button'
            ]);
      return clicked ? { ok: true } : { ok: false, error: 'Botón Me gusta no disponible' };
    }
    case 'dislike': {
      const clicked =
        SITE === 'ytmusic'
          ? clickFirst([
              'ytmusic-player-bar ytmusic-like-button-renderer #button-shape-dislike button',
              'ytmusic-player-bar ytmusic-like-button-renderer .dislike button',
              'ytmusic-player-bar ytmusic-like-button-renderer [aria-label*="Dislike" i]',
              'ytmusic-player-bar ytmusic-like-button-renderer [aria-label*="No me gusta" i]'
            ])
          : clickFirst([
              'segmented-like-dislike-button-view-model dislike-button-view-model button',
              '#top-level-buttons-computed dislike-button-view-model button'
            ]);
      return clicked ? { ok: true } : { ok: false, error: 'Botón No me gusta no disponible' };
    }
    case 'toggleShuffle': {
      const clicked = clickFirst([
        'ytmusic-player-bar .shuffle',
        'ytmusic-player-bar ytmusic-shuffle-button',
        'ytmusic-player-bar [aria-label*="Shuffle" i]',
        'ytmusic-player-bar [aria-label*="Aleatorio" i]',
        '.ytp-shuffle-button'
      ]);
      return clicked ? { ok: true } : { ok: false, error: 'Botón Aleatorio no disponible' };
    }
    case 'toggleRepeat': {
      const clicked = clickFirst([
        'ytmusic-player-bar .repeat',
        'ytmusic-player-bar ytmusic-repeat-button',
        'ytmusic-player-bar [aria-label*="Repeat" i]',
        'ytmusic-player-bar [aria-label*="Repetir" i]',
        '.ytp-repeat-button'
      ]);
      return clicked ? { ok: true } : { ok: false, error: 'Botón Repetir no disponible' };
    }
    case 'playQueueIndex': {
      if (typeof cmd.value !== 'number') return { ok: false, error: 'Índice inválido' };
      if (SITE === 'ytmusic') {
        const items = document.querySelectorAll('ytmusic-player-queue #contents ytmusic-player-queue-item');
        const target = items[cmd.value];
        if (!target) return { ok: false, error: 'Elemento de cola no encontrado' };
        const playTrigger =
          target.querySelector<HTMLElement>('ytmusic-play-button-renderer, .play-button, .song-title') ??
          (target as HTMLElement);
        playTrigger.click();
        return { ok: true };
      }
      const ytItems = document.querySelectorAll(
        'ytd-playlist-panel-renderer #items ytd-playlist-panel-video-renderer'
      );
      const ytTarget = ytItems[cmd.value];
      const link = ytTarget?.querySelector<HTMLElement>('a#wc-endpoint');
      if (!link) return { ok: false, error: 'Elemento de lista no encontrado' };
      link.click();
      return { ok: true };
    }
    case 'search': {
      const query = typeof cmd.query === 'string' ? cmd.query.trim().slice(0, 200) : '';
      if (!query) return { ok: false, error: 'Búsqueda vacía' };
      try {
        // Mismo origen que la página: YouTube rechaza (403) la API desde el service worker.
        const req = buildSearchRequest(SITE, query);
        // Bounded: commands are serialized, a hung fetch would block the queue.
        const controller = new AbortController();
        const abortTimer = setTimeout(() => controller.abort(), 10_000);
        let res: Response;
        try {
          res = await fetch(req.url, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(req.body),
            signal: controller.signal
          });
        } finally {
          clearTimeout(abortTimer);
        }
        if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
        return { ok: true, results: parseSearchResponse(SITE, await res.json()) };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Error al buscar' };
      }
    }
    case 'playVideo': {
      const id = typeof cmd.videoId === 'string' ? cmd.videoId : '';
      if (!/^[\w-]{11}$/.test(id)) return { ok: false, error: 'Video inválido' };
      const app = document.querySelector(SITE === 'ytmusic' ? 'ytmusic-app' : 'ytd-app');
      const watchUrl = `${location.origin}/watch?v=${id}`;
      const endpoint =
        SITE === 'ytmusic'
          ? { watchEndpoint: { videoId: id } }
          : {
              commandMetadata: { webCommandMetadata: { url: `/watch?v=${id}`, webPageType: 'WEB_PAGE_TYPE_WATCH' } },
              watchEndpoint: { videoId: id }
            };
      if (app) {
        app.dispatchEvent(new CustomEvent('yt-navigate', { bubbles: true, composed: true, detail: { endpoint } }));
        // Si la SPA no navegó, recarga con la URL directa.
        for (let i = 0; i < 12; i++) {
          await new Promise((r) => setTimeout(r, 250));
          if (new URL(location.href).searchParams.get('v') === id) return { ok: true };
        }
      }
      location.href = watchUrl;
      return { ok: true };
    }
    case 'navigate': {
      if (typeof cmd.url !== 'string' || !cmd.url) return { ok: false, error: 'URL inválida' };
      let target: URL;
      try {
        target = new URL(cmd.url);
      } catch {
        return { ok: false, error: 'URL inválida' };
      }
      const expectedHost = SITE === 'ytmusic' ? 'music.youtube.com' : 'youtube.com';
      if (target.protocol !== 'https:' || normalizeHost(target.hostname) !== expectedHost) {
        return { ok: false, error: 'URL fuera del sitio permitido' };
      }
      if (!navigateInApp(target)) {
        location.href = target.toString();
      }
      return { ok: true };
    }
    default:
      return { ok: false, error: `Acción no soportada: ${cmd.action}` };
  }
}

{
  // On re-injection (extension reload/update: pre-existing tabs keep an orphaned
  // script whose chrome.* calls throw) replace the old listener/observer instead
  // of skipping registration — the old guard left those tabs unreachable until a
  // manual page reload, so the first clicks after a reload did nothing.
  window.__ytHubInitialized = true;
  try {
    if (window.__ytHubListener) chrome.runtime.onMessage.removeListener(window.__ytHubListener);
  } catch {
    // ignore
  }
  try {
    window.__ytHubObserver?.disconnect();
  } catch {
    // ignore
  }
  try {
    window.__ytHubVideoCleanup?.();
  } catch {
    // ignore
  }

  let lastTimeBroadcast = 0;
  let mutationDebounce: number | null = null;
  let boundVideo: HTMLVideoElement | null = null;
  // Serialize commands: a toggle/next arriving while play() is still pending
  // used to race it (AbortError, or two toggles cancelling each other out).
  let commandChain: Promise<void> = Promise.resolve();

  const pushState = () => {
    try {
      chrome.runtime.sendMessage({ type: 'content:state', state: readState() }).catch(() => {
        // Service worker may be waking up
      });
    } catch {
      // Ignore invalidated extension context after reload
    }
  };

  const videoEvents = ['play', 'pause', 'ended', 'seeked', 'volumechange', 'loadedmetadata', 'durationchange'] as const;
  const onTimeUpdate = () => {
    const now = Date.now();
    if (now - lastTimeBroadcast >= 900) {
      lastTimeBroadcast = now;
      pushState();
    }
  };
  const detachVideo = (video: HTMLVideoElement): void => {
    for (const ev of videoEvents) video.removeEventListener(ev, pushState);
    video.removeEventListener('timeupdate', onTimeUpdate);
  };

  const bindVideoEvents = () => {
    const video = getVideo();
    if (!video || video === boundVideo) return;
    if (boundVideo) detachVideo(boundVideo);
    boundVideo = video;

    for (const ev of videoEvents) {
      video.addEventListener(ev, pushState);
    }
    video.addEventListener('timeupdate', onTimeUpdate);
    // Stored on window so a re-injected copy can detach this copy's listeners
    // instead of stacking duplicates on the same <video> element.
    window.__ytHubVideoCleanup = () => {
      detachVideo(video);
      if (boundVideo === video) boundVideo = null;
    };
  };

  const observer = new MutationObserver(() => {
    bindVideoEvents();
    if (mutationDebounce) window.clearTimeout(mutationDebounce);
    mutationDebounce = window.setTimeout(pushState, 250);
  });

  observer.observe(document.documentElement, { childList: true, subtree: true });
  window.__ytHubObserver = observer;

  const listener: YtHubMessageListener = (message, _sender, sendResponse) => {
    if (message?.type === 'bg:getState') {
      bindVideoEvents();
      sendResponse({ state: readState() });
      return true;
    }
    if (message?.type === 'bg:command') {
      // MUST return the promise: `commandChain.then(run)` only waits for the
      // next command if run() itself settles when executeCommand settles.
      // (A void run() made the "serialization" a no-op — caught by reviewer.)
      const run = async (): Promise<void> => {
        try {
          const res = await executeCommand(message.command as RemoteCommand);
          window.setTimeout(pushState, 120);
          // Second push: next/prev loads the new track a moment later.
          window.setTimeout(pushState, 800);
          sendResponse(res);
        } catch (err) {
          sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
        }
      };
      commandChain = commandChain.then(run, run);
      return true;
    }
    return false;
  };
  window.__ytHubListener = listener;
  chrome.runtime.onMessage.addListener(listener);

  bindVideoEvents();
  pushState();
}
