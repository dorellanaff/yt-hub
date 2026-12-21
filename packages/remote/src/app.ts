import {
  formatTime,
  formatPairingCode,
  isValidPairingCode,
  normalizePairingCode,
  RELAY_PING,
  RELAY_PONG,
  RELAY_REVOKED_CLOSE_CODE,
  type RelayPairResponse,
  type CommandAction,
  type HubSnapshot,
  type PlayerState,
  type SearchResultsPayload,
  type RemoteToServerMessage,
  type ServerToRemoteMessage
} from '@yt-hub/shared';
import { BottomSheetController, CoverSwipeController, triggerHaptic } from './gestures.js';
import { IOSMediaSessionBridge } from './media-session.js';

// Injected by esbuild. Non-empty → cloud relay mode; empty → same-origin local bridge (legacy).
declare const __RELAY_URL__: string;
const RELAY = __RELAY_URL__.replace(/\/+$/, '');
const CLOUD = RELAY.length > 0;

import { loadDevices, upsertDevice, removeDevice, renameDevice } from './devices';

const TOKEN_STORAGE_KEY = 'yt_hub_token';
const ROOM_STORAGE_KEY = 'yt_hub_room';
const PING_INTERVAL_MS = 25_000;
const STALE_AFTER_MS = 70_000;

const $ = <T extends Element = HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as unknown as T;
};

const ambientBg = $<HTMLDivElement>('ambient-bg');
const pairView = $<HTMLElement>('pair-view');
const pairForm = $<HTMLFormElement>('pair-form');
const pinInput = $<HTMLInputElement>('pin-input');
const pairError = $<HTMLParagraphElement>('pair-error');

const remoteView = $<HTMLElement>('remote-view');
const statusPill = $<HTMLButtonElement>('status-pill');
const statusText = $<HTMLSpanElement>('status-text');
const siteBadge = $<HTMLSpanElement>('site-badge');
const tabsCount = $<HTMLSpanElement>('tabs-count');
const tabsBtn = $<HTMLButtonElement>('tabs-btn');
const devicesBtn = $<HTMLButtonElement>('devices-btn');
const devicesCount = $<HTMLSpanElement>('devices-count');
const devicesSheet = $<HTMLDivElement>('devices-sheet');
const devicesClose = $<HTMLButtonElement>('devices-close');
const devicesList = $<HTMLDivElement>('devices-list');
const addDeviceBtn = $<HTMLButtonElement>('add-device-btn');
const pairCancel = $<HTMLButtonElement>('pair-cancel');
const httpsBanner = $<HTMLDivElement>('https-banner');
const openHttpsBtn = $<HTMLButtonElement>('open-https-btn');

const emptyState = $<HTMLElement>('empty-state');
const emptyTitle = $<HTMLHeadingElement>('empty-title');
const emptyDesc = $<HTMLParagraphElement>('empty-desc');
const playerSection = $<HTMLElement>('player-section');

const artworkStage = $<HTMLDivElement>('artwork-stage');
const artworkCard = $<HTMLDivElement>('artwork-card');
const artwork = $<HTMLImageElement>('artwork');
const artworkPrevPeek = $<HTMLDivElement>('artwork-prev-peek');
const artworkPrevImg = $<HTMLImageElement>('artwork-prev-img');
const artworkPrevLabel = $<HTMLSpanElement>('artwork-prev-label');
const artworkNextPeek = $<HTMLDivElement>('artwork-next-peek');
const artworkNextImg = $<HTMLImageElement>('artwork-next-img');
const artworkNextLabel = $<HTMLSpanElement>('artwork-next-label');
const seekFeedbackLeft = $<HTMLDivElement>('seek-feedback-left');
const seekFeedbackRight = $<HTMLDivElement>('seek-feedback-right');

const trackTitle = $<HTMLHeadingElement>('track-title');
const trackArtist = $<HTMLParagraphElement>('track-artist');
const likeBtn = $<HTMLButtonElement>('like-btn');
const dislikeBtn = $<HTMLButtonElement>('dislike-btn');

const seekSlider = $<HTMLInputElement>('seek-slider');
const timeCurrent = $<HTMLSpanElement>('time-current');
const timeDuration = $<HTMLSpanElement>('time-duration');

const prevBtn = $<HTMLButtonElement>('prev-btn');
const playBtn = $<HTMLButtonElement>('play-btn');
const playIcon = $<SVGElement>('play-icon');
const pauseIcon = $<SVGElement>('pause-icon');
const nextBtn = $<HTMLButtonElement>('next-btn');
const shuffleBtn = $<HTMLButtonElement>('shuffle-btn');
const repeatBtn = $<HTMLButtonElement>('repeat-btn');

const muteBtn = $<HTMLButtonElement>('mute-btn');
const volIcon = $<SVGElement>('vol-icon');
const muteIcon = $<SVGElement>('mute-icon');
const volumeSlider = $<HTMLInputElement>('volume-slider');
const volumePct = $<HTMLSpanElement>('volume-pct');

const bottomBar = $<HTMLDivElement>('bottom-bar');
const queueBtn = $<HTMLButtonElement>('queue-btn');
const queueCount = $<HTMLSpanElement>('queue-count');

const tabsSheet = $<HTMLDivElement>('tabs-sheet');
const tabsClose = $<HTMLButtonElement>('tabs-close');
const tabsList = $<HTMLDivElement>('tabs-list');

const queueSheet = $<HTMLDivElement>('queue-sheet');
const queueClose = $<HTMLButtonElement>('queue-close');
const queueList = $<HTMLDivElement>('queue-list');

const searchBtn = $<HTMLButtonElement>('search-btn');
const searchSheet = $<HTMLDivElement>('search-sheet');
const searchClose = $<HTMLButtonElement>('search-close');
const searchSiteMusic = $<HTMLButtonElement>('search-site-music');
const searchSiteYt = $<HTMLButtonElement>('search-site-yt');
const searchStatus = $<HTMLParagraphElement>('search-status');
const searchResults = $<HTMLDivElement>('search-results');
const searchForm = $<HTMLFormElement>('search-form');
const searchInput = $<HTMLInputElement>('search-input');
const searchRecent = $<HTMLDivElement>('search-recent');

const toastEl = $<HTMLDivElement>('toast');

let ws: WebSocket | null = null;
let reconnectTimer: number | null = null;
let currentToken: string | null = null;
let currentRoom: string | null = null;
let pingTimer: number | null = null;
let lastPongAt = 0;
let latestSnapshot: HubSnapshot | null = null;
let isSeeking = false;
let isAdjustingVolume = false;
let lastVolumeSentAt = 0;
let toastTimer: number | null = null;
let seekFeedbackLeftTimer: number | null = null;
let seekFeedbackRightTimer: number | null = null;
let lastTabsKey = '__init__';
let lastQueueKey = '__init__';
let adjacentThumbs: { prev: string | null; next: string | null } = { prev: null, next: null };

const mediaSessionBridge = new IOSMediaSessionBridge(
  (action, value) => sendCommand(action, value),
  () => {
    // background playback is always on; no notice needed
  }
);

// Background / lock-screen playback is always on. iOS only grants the audio session inside a
// user gesture, so arm it on the first tap anywhere (and re-arm after an interruption).
const armBackgroundAudio = (): void => mediaSessionBridge.ensureEnabledOnGesture(latestSnapshot?.player ?? null);
document.addEventListener('touchend', armBackgroundAudio, { capture: true, passive: true });
document.addEventListener('click', armBackgroundAudio, { capture: true });

const tabsSheetCtrl = new BottomSheetController({
  backdrop: tabsSheet,
  closeButton: tabsClose
});

const devicesSheetCtrl = new BottomSheetController({
  backdrop: devicesSheet,
  closeButton: devicesClose
});

const queueSheetCtrl = new BottomSheetController({
  backdrop: queueSheet,
  closeButton: queueClose
});

const searchSheetCtrl = new BottomSheetController({
  backdrop: searchSheet,
  closeButton: searchClose
});

const SEARCH_HISTORY_KEY = 'yt_hub_search_history';

function loadSearchHistory(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(SEARCH_HISTORY_KEY) || '[]');
    return Array.isArray(raw) ? raw.filter((x) => typeof x === 'string').slice(0, 8) : [];
  } catch {
    return [];
  }
}

let searchSite: 'ytmusic' | 'youtube' = 'ytmusic';
let pendingQuery: string | null = null;

function setSearchSite(site: 'ytmusic' | 'youtube'): void {
  searchSite = site;
  searchSiteMusic.classList.toggle('active', site === 'ytmusic');
  searchSiteYt.classList.toggle('active', site === 'youtube');
}

searchSiteMusic.addEventListener('click', () => setSearchSite('ytmusic'));
searchSiteYt.addEventListener('click', () => setSearchSite('youtube'));

function renderSearchRecent(): void {
  searchRecent.replaceChildren();
  for (const q of loadSearchHistory()) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'search-recent-item';
    btn.textContent = q;
    btn.addEventListener('click', () => {
      searchInput.value = q;
      runSearch(q);
    });
    searchRecent.appendChild(btn);
  }
}

function runSearch(query: string): void {
  const q = query.trim();
  if (!q) return;
  pendingQuery = q;
  sendMessage({ type: 'command', action: 'search', query: q, site: searchSite });
  const history = [q, ...loadSearchHistory().filter((x) => x.toLowerCase() !== q.toLowerCase())].slice(0, 8);
  localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(history));
  searchInput.blur();
  searchRecent.replaceChildren();
  searchResults.replaceChildren();
  searchStatus.textContent = 'Buscando…';
  searchStatus.classList.remove('hidden');
}

function renderSearchResults(payload: SearchResultsPayload): void {
  if (payload.query !== pendingQuery || payload.site !== searchSite) return;
  searchResults.replaceChildren();
  if (payload.error || payload.results.length === 0) {
    searchStatus.textContent = payload.error ? `No se pudo buscar: ${payload.error}` : 'Sin resultados';
    searchStatus.classList.remove('hidden');
    return;
  }
  searchStatus.classList.add('hidden');
  for (const r of payload.results) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'sheet-item';

    const img = document.createElement('img');
    img.className = 'sheet-thumb';
    img.src = r.thumbnail || '/icon.svg';
    img.alt = '';

    const info = document.createElement('div');
    info.className = 'sheet-item-info';
    const title = document.createElement('div');
    title.className = 'sheet-item-title';
    title.textContent = r.title;
    const sub = document.createElement('div');
    sub.className = 'sheet-item-sub';
    sub.textContent = r.subtitle;
    info.append(title, sub);

    btn.append(img, info);
    btn.addEventListener('click', () => {
      triggerHaptic(8);
      sendMessage({
        type: 'command',
        action: 'playVideo',
        videoId: r.videoId,
        site: payload.site,
        tabId: latestSnapshot?.activeTabId ?? undefined
      });
      searchSheetCtrl.close();
      showToast(`Reproduciendo: ${r.title}`);
    });
    searchResults.appendChild(btn);
  }
}

searchBtn.addEventListener('click', () => {
  triggerHaptic(8);
  setSearchSite(latestSnapshot?.player?.site === 'youtube' ? 'youtube' : 'ytmusic');
  if (!searchResults.hasChildNodes()) renderSearchRecent();
  searchSheetCtrl.open();
  setTimeout(() => searchInput.focus(), 250);
});

searchForm.addEventListener('submit', (e) => {
  e.preventDefault();
  runSearch(searchInput.value);
});

function setSliderFill(slider: HTMLInputElement): void {
  const min = Number(slider.min) || 0;
  const max = Number(slider.max) || 100;
  const val = Number(slider.value) || 0;
  const pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
  slider.style.setProperty('--fill', `${Math.max(0, Math.min(100, pct))}%`);
}

function getEstimatedTime(player: PlayerState): number {
  const duration = Math.max(0, player.duration || 0);
  if (!player.isPlaying) return Math.max(0, Math.min(duration || Infinity, player.currentTime));
  const elapsed = Math.max(0, (Date.now() - player.updatedAt) / 1000);
  return Math.min(duration || Infinity, player.currentTime + elapsed);
}

function flashSeekFeedback(dir: 'backward' | 'forward'): void {
  const el = dir === 'backward' ? seekFeedbackLeft : seekFeedbackRight;
  el.classList.add('show');
  if (dir === 'backward') {
    if (seekFeedbackLeftTimer) window.clearTimeout(seekFeedbackLeftTimer);
    seekFeedbackLeftTimer = window.setTimeout(() => el.classList.remove('show'), 620);
  } else {
    if (seekFeedbackRightTimer) window.clearTimeout(seekFeedbackRightTimer);
    seekFeedbackRightTimer = window.setTimeout(() => el.classList.remove('show'), 620);
  }
}

new CoverSwipeController({
  stage: artworkStage,
  card: artworkCard,
  prevPeek: artworkPrevPeek,
  nextPeek: artworkNextPeek,
  onSwipeCommit: (dir) => {
    mediaSessionBridge.notifyGesture();
    const peekThumb = dir === 'left' ? adjacentThumbs.next : adjacentThumbs.prev;
    if (peekThumb && artwork.getAttribute('src') !== peekThumb) {
      artwork.src = peekThumb;
      ambientBg.style.backgroundImage = `url("${peekThumb}")`;
      artworkCard.style.backgroundImage = `url("${peekThumb}")`;
    }
    sendCommand(dir === 'left' ? 'next' : 'previous');
  },
  onSwipeUp: () => {
    queueSheetCtrl.open();
  },
  onDoubleTapSeek: (dir) => {
    const player = latestSnapshot?.player;
    if (!player) return;
    mediaSessionBridge.notifyGesture();
    const duration = Math.max(0, player.duration || 0);
    const current = getEstimatedTime(player);
    const delta = dir === 'backward' ? -10 : 10;
    const target = Math.max(0, duration > 0 ? Math.min(duration, current + delta) : current + delta);
    seekSlider.value = String(Math.floor(target));
    setSliderFill(seekSlider);
    timeCurrent.textContent = formatTime(target);
    flashSeekFeedback(dir);
    sendCommand('seek', target);
  }
});


function showToast(message: string): void {
  toastEl.textContent = message;
  toastEl.classList.add('show');
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastEl.classList.remove('show');
  }, 2500);
}

function showPairView(errorMsg?: string): void {
  tabsSheetCtrl.close();
  queueSheetCtrl.close();
  devicesSheetCtrl.close();
  // "Cancel" only makes sense while another computer is still paired and active
  pairCancel.classList.toggle('hidden', !currentToken || loadDevices().length === 0);
  remoteView.classList.add('hidden');
  pairView.classList.remove('hidden');
  ambientBg.style.backgroundImage = '';
  if (errorMsg) {
    pairError.textContent = errorMsg;
    pairError.classList.remove('hidden');
  } else {
    pairError.classList.add('hidden');
  }
}

function showRemoteView(): void {
  pairView.classList.add('hidden');
  remoteView.classList.remove('hidden');
}

/** Commands tapped while the socket is reconnecting (mobile/iOS routinely drops
 *  it): queued and flushed on open instead of silently vanishing. Entries expire
 *  after 10s and are tagged with the room they were meant for: replaying a stale
 *  `toggle` minutes later (or on another computer) would act on the wrong state. */
interface PendingCommand {
  msg: RemoteToServerMessage;
  at: number;
  room: string;
}
let pendingCommands: PendingCommand[] = [];
const COALESCE_ACTIONS = new Set(['seek', 'setVolume', 'toggle', 'toggleMute', 'toggleShuffle', 'toggleRepeat']);

function sendMessage(msg: RemoteToServerMessage): void {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
    return;
  }
  if (msg.type !== 'command') return;
  if (COALESCE_ACTIONS.has(msg.action)) {
    // Only the latest tap/value for the SAME tab matters; a queued toggle +
    // this toggle on the same tab = no-op flash.
    pendingCommands = pendingCommands.filter(
      (p) => !(p.msg.type === 'command' && p.msg.action === msg.action && p.msg.tabId === msg.tabId)
    );
  }
  if (pendingCommands.length < 20) {
    pendingCommands.push({ msg, at: Date.now(), room: currentRoom ?? 'local' });
  }
}

function sendCommand(action: CommandAction, value?: number, tabId?: number): void {
  sendMessage({
    type: 'command',
    action,
    value,
    tabId: tabId ?? latestSnapshot?.activeTabId ?? undefined
  });
}

function setStatus(kind: 'online' | 'warn' | 'offline', label: string): void {
  statusPill.className = `status-pill ${kind}`;
  statusText.textContent = label;
}

function updateArtworkPeeks(player: PlayerState): void {
  const queue = player.queue;
  const currentIdx = queue.findIndex((item) => item.isCurrent);
  const prevItem = currentIdx > 0 ? queue[currentIdx - 1] : null;
  const nextItem = currentIdx >= 0 && currentIdx + 1 < queue.length ? queue[currentIdx + 1] : null;

  adjacentThumbs = {
    prev: prevItem?.thumbnail || null,
    next: nextItem?.thumbnail || null
  };

  artworkPrevLabel.textContent = prevItem?.title || 'Anterior';
  artworkNextLabel.textContent = nextItem?.title || 'Siguiente';
  peeksLoaded = false; // neighbour covers are fetched lazily, on the first touch of the cover
}

let peeksLoaded = false;
function loadPeeks(): void {
  if (peeksLoaded) return;
  peeksLoaded = true;
  artworkPrevImg.src = adjacentThumbs.prev || '/icon.svg';
  artworkNextImg.src = adjacentThumbs.next || '/icon.svg';
}
artworkStage.addEventListener('pointerdown', loadPeeks, { passive: true });
artworkStage.addEventListener('touchstart', loadPeeks, { passive: true });

function renderSnapshot(snapshot: HubSnapshot): void {
  latestSnapshot = snapshot;
  tabsCount.textContent = String(snapshot.tabs.length);

  if (!snapshot.extensionConnected) {
    setStatus('warn', 'Extensión desconectada');
    siteBadge.textContent = 'Sin conexión';
    playerSection.classList.add('hidden');
    emptyState.classList.remove('hidden');
    emptyTitle.textContent = 'Chrome no está conectado';
    emptyDesc.textContent = 'Asegúrate de tener Chrome abierto con la extensión YT Hub instalada.';
    renderTabsList(snapshot);
    return;
  }

  setStatus('online', 'Conectado');
  const player = snapshot.player;
  if (!player) {
    siteBadge.textContent = 'Sin pestaña';
    playerSection.classList.add('hidden');
    emptyState.classList.remove('hidden');
    emptyTitle.textContent = 'No hay reproducción activa';
    emptyDesc.textContent = 'Abre YouTube o YouTube Music en Chrome para empezar a controlarlo desde aquí.';
    renderTabsList(snapshot);
    return;
  }

  emptyState.classList.add('hidden');
  playerSection.classList.remove('hidden');

  siteBadge.textContent = player.site === 'ytmusic' ? 'YT Music' : 'YouTube';
  trackTitle.textContent = player.title || 'Sin título';
  trackArtist.textContent = player.artist || (player.site === 'ytmusic' ? 'YouTube Music' : 'YouTube');

  const artSrc = player.thumbnail || '/icon.svg';
  if (artwork.getAttribute('src') !== artSrc) {
    artwork.src = artSrc;
    ambientBg.style.backgroundImage = player.thumbnail ? `url("${player.thumbnail}")` : '';
    artworkCard.style.backgroundImage = player.thumbnail ? `url("${player.thumbnail}")` : '';
  }

  artworkCard.classList.toggle('is-paused', !player.isPlaying);
  updateArtworkPeeks(player);

  playIcon.classList.toggle('hidden', player.isPlaying);
  pauseIcon.classList.toggle('hidden', !player.isPlaying);
  shuffleBtn.classList.toggle('active', Boolean(player.shuffleActive));
  repeatBtn.classList.toggle('active', Boolean(player.repeatActive));
  shuffleBtn.setAttribute('aria-pressed', String(Boolean(player.shuffleActive)));
  repeatBtn.setAttribute('aria-pressed', String(Boolean(player.repeatActive)));

  likeBtn.classList.toggle('active', player.likeState === 'like');
  dislikeBtn.classList.toggle('active', player.likeState === 'dislike');

  if (!isSeeking) {
    const duration = Math.max(0, player.duration || 0);
    const current = Math.min(duration || player.currentTime, Math.max(0, player.currentTime));
    seekSlider.max = String(Math.max(1, Math.floor(duration)));
    seekSlider.value = String(Math.floor(current));
    setSliderFill(seekSlider);
    timeCurrent.textContent = formatTime(current);
    timeDuration.textContent = formatTime(duration);
  }

  if (!isAdjustingVolume) {
    const vol = Math.round((player.muted ? 0 : player.volume) * 100);
    volumeSlider.value = String(vol);
    setSliderFill(volumeSlider);
    volumePct.textContent = `${vol}%`;
  }
  volIcon.classList.toggle('hidden', player.muted || player.volume === 0);
  muteIcon.classList.toggle('hidden', !player.muted && player.volume > 0);

  queueCount.textContent = String(player.queue.length);
  mediaSessionBridge.sync(player);
  renderTabsList(snapshot);
  renderQueueList(snapshot);
}

function renderTabsList(snapshot: HubSnapshot): void {
  const key = `${snapshot.activeTabId}|${snapshot.tabs.map((t) => `${t.tabId}:${t.title}:${t.isPlaying}`).join(',')}`;
  if (key === lastTabsKey) return;
  lastTabsKey = key;

  tabsList.innerHTML = '';
  if (snapshot.tabs.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = 'No hay pestañas de YouTube o YouTube Music abiertas.';
    tabsList.appendChild(empty);
    return;
  }

  for (const tab of snapshot.tabs) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `sheet-item ${tab.tabId === snapshot.activeTabId ? 'active' : ''}`;

    const img = document.createElement('img');
    img.className = 'sheet-thumb';
    img.src = tab.thumbnail || '/icon.svg';
    img.alt = '';

    const info = document.createElement('div');
    info.className = 'sheet-item-info';

    const title = document.createElement('div');
    title.className = 'sheet-item-title';
    title.textContent = tab.title || 'Pestaña sin título';

    const sub = document.createElement('div');
    sub.className = 'sheet-item-sub';
    sub.textContent = `${tab.site === 'ytmusic' ? 'YT Music' : 'YouTube'} · ${tab.artist || 'Chrome'}`;

    info.append(title, sub);

    const meta = document.createElement('span');
    meta.className = 'sheet-item-meta';
    meta.textContent = tab.isPlaying ? '▶' : '❚❚';

    btn.append(img, info, meta);
    btn.addEventListener('click', () => {
      triggerHaptic(8);
      sendCommand('selectTab', undefined, tab.tabId);
      tabsSheetCtrl.close();
    });
    tabsList.appendChild(btn);
  }
}

function renderQueueList(snapshot: HubSnapshot): void {
  const queue = snapshot.player?.queue ?? [];
  const key = queue.map((q) => `${q.index}:${q.title}:${q.isCurrent}`).join(',');
  if (key === lastQueueKey) return;
  lastQueueKey = key;

  queueList.innerHTML = '';
  if (queue.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = 'La cola no está disponible para este elemento.';
    queueList.appendChild(empty);
    return;
  }

  for (const item of queue) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `sheet-item ${item.isCurrent ? 'active' : ''}`;

    const img = document.createElement('img');
    img.className = 'sheet-thumb';
    img.src = item.thumbnail || '/icon.svg';
    img.alt = '';

    const info = document.createElement('div');
    info.className = 'sheet-item-info';

    const title = document.createElement('div');
    title.className = 'sheet-item-title';
    title.textContent = item.title;

    const sub = document.createElement('div');
    sub.className = 'sheet-item-sub';
    sub.textContent = item.artist || '—';

    info.append(title, sub);

    const meta = document.createElement('span');
    meta.className = 'sheet-item-meta';
    meta.textContent = item.duration || (item.isCurrent ? 'Sonando' : '');

    btn.append(img, info, meta);
    btn.addEventListener('click', () => {
      triggerHaptic(8);
      sendCommand('playQueueIndex', item.index);
      queueSheetCtrl.close();
    });
    queueList.appendChild(btn);
  }
}

function connectWebSocket(token: string): void {
  if (reconnectTimer) {
    window.clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (ws) {
    ws.onclose = null;
    ws.close();
  }

  let url: string;
  if (CLOUD) {
    const relay = new URL(RELAY);
    const proto = relay.protocol === 'https:' ? 'wss:' : 'ws:';
    const q = new URLSearchParams({ room: currentRoom ?? '', role: 'remote', token });
    url = `${proto}//${relay.host}/ws?${q}`;
  } else {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    url = `${proto}//${location.host}/ws?role=remote&token=${encodeURIComponent(token)}`;
  }
  setStatus('warn', 'Conectando…');

  const socket = new WebSocket(url);
  ws = socket;

  socket.onopen = () => {
    setStatus('online', 'Conectado');
    sendMessage({ type: 'remote:requestSnapshot' });
    const queued = pendingCommands;
    pendingCommands = [];
    const now = Date.now();
    for (const p of queued) {
      if (now - p.at > 10_000) continue; // stale tap: state has moved on
      if (p.room !== (currentRoom ?? 'local')) continue; // queued for another computer
      socket.send(JSON.stringify(p.msg));
    }
    startPing(socket);
  };

  socket.onmessage = (event) => {
    if (event.data === RELAY_PONG) {
      lastPongAt = Date.now();
      return;
    }
    try {
      const msg = JSON.parse(event.data) as ServerToRemoteMessage;
      if (msg.type === 'remote:snapshot') {
        renderSnapshot(msg.snapshot);
      } else if (msg.type === 'remote:searchResults') {
        renderSearchResults(msg.payload);
      } else if (msg.type === 'remote:error') {
        showToast(msg.message);
      }
    } catch {
      // ignore
    }
  };

  socket.onclose = async (event) => {
    if (ws !== socket) return; // superseded by a newer connection
    stopPing();
    if (event.code === RELAY_REVOKED_CLOSE_CODE) {
      clearSession();
      recoverAfterLoss('Esa computadora te desvinculó. Vuelve a emparejar.');
      return;
    }
    setStatus('offline', 'Reconectando…');
    // Upgrade refused (token revoked while offline) looks like a plain failure: ask the relay.
    if (CLOUD && event.code === 1006 && (await checkSession(token)) === 'invalid') {
      clearSession();
      recoverAfterLoss('Sesión expirada o desvinculada. Vuelve a emparejar.');
      return;
    }
    reconnectTimer = window.setTimeout(() => {
      if (currentToken) connectWebSocket(currentToken);
    }, 2000);
  };
}

function startPing(socket: WebSocket): void {
  stopPing();
  lastPongAt = Date.now();
  pingTimer = window.setInterval(() => {
    if (socket.readyState !== WebSocket.OPEN) return;
    if (CLOUD) {
      // Plain-text keepalive answered by the relay without waking its Durable Object.
      if (Date.now() - lastPongAt > STALE_AFTER_MS) {
        socket.close(); // half-open connection (common on mobile): reconnect
        return;
      }
      socket.send(RELAY_PING);
    } else {
      sendMessage({ type: 'remote:ping', ts: Date.now() });
    }
  }, PING_INTERVAL_MS);
}

function stopPing(): void {
  if (pingTimer) {
    window.clearInterval(pingTimer);
    pingTimer = null;
  }
}

/** Forgets the active computer (the others stay paired). */
function clearSession(): void {
  pendingCommands = [];
  removeDevice(currentRoom ?? 'local');
  localStorage.removeItem(TOKEN_STORAGE_KEY);
  localStorage.removeItem(ROOM_STORAGE_KEY);
  currentToken = null;
  currentRoom = null;
}

/** After losing the active computer: jump to another paired one, or ask to pair. */
function recoverAfterLoss(message: string): void {
  const next = loadDevices()[0];
  if (next) {
    activateDevice(next.id);
    showToast(message);
  } else {
    showPairView(message);
  }
}

function activateDevice(id: string): void {
  const device = loadDevices().find((d) => d.id === id);
  if (!device) return;
  saveSession(device.token, id === 'local' ? null : id);
  pendingCommands = []; // queued taps were meant for the previous computer
  latestSnapshot = null;
  lastTabsKey = '__init__';
  lastQueueKey = '__init__';
  playerSection.classList.add('hidden');
  emptyState.classList.remove('hidden');
  emptyTitle.textContent = 'Conectando…';
  emptyDesc.textContent = device.name;
  enterRemote();
}

function saveSession(token: string, room: string | null): void {
  localStorage.setItem(TOKEN_STORAGE_KEY, token);
  if (room) localStorage.setItem(ROOM_STORAGE_KEY, room);
  else localStorage.removeItem(ROOM_STORAGE_KEY);
  currentToken = token;
  currentRoom = room;
  upsertDevice(room ?? 'local', token);
  refreshDevicesUi();
}

/** 'invalid' only when the server explicitly rejects the token; network errors are 'unknown'. */
async function checkSession(token: string): Promise<'valid' | 'invalid' | 'unknown'> {
  try {
    const endpoint = CLOUD ? `${RELAY}/api/rooms/${currentRoom}/session` : '/api/session';
    const res = await fetch(endpoint, { headers: { Authorization: `Bearer ${token}` } });
    if (res.ok) return 'valid';
    return res.status === 401 || res.status === 400 ? 'invalid' : 'unknown';
  } catch {
    return 'unknown';
  }
}

async function pairWithCloudCode(rawCode: string): Promise<string | null> {
  const normalized = normalizePairingCode(rawCode);
  if (!isValidPairingCode(normalized)) return 'Código inválido. Formato: XXXX-XXXX';
  try {
    const res = await fetch(`${RELAY}/api/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: formatPairingCode(normalized) })
    });
    const data = (await res.json().catch(() => ({}))) as Partial<RelayPairResponse> & { error?: string };
    if (!res.ok || !data.token || !data.roomId) return data.error || 'Código inválido o expirado';
    saveSession(data.token, data.roomId);
    return null;
  } catch {
    return 'No se pudo contactar al relay. Revisa tu conexión.';
  }
}

function enterRemote(): void {
  showRemoteView();
  if (currentToken) connectWebSocket(currentToken);
  setupHttpsBanner();
}

async function bootstrap(): Promise<void> {
  if (window.isSecureContext && 'serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }

  const params = new URLSearchParams(location.search);

  if (CLOUD) {
    const urlCode = params.get('code');
    if (urlCode) {
      history.replaceState({}, '', location.pathname);
      const error = await pairWithCloudCode(urlCode);
      if (!error) {
        enterRemote();
        return;
      }
      showPairView(error);
      return;
    }

    const savedToken = localStorage.getItem(TOKEN_STORAGE_KEY);
    const savedRoom = localStorage.getItem(ROOM_STORAGE_KEY);
    if (savedToken && savedRoom) upsertDevice(savedRoom, savedToken); // migrate single-device installs
    if (savedToken && savedRoom) {
      currentToken = savedToken;
      currentRoom = savedRoom;
      // Only drop the session if the relay explicitly rejects it; stay paired when merely offline.
      if ((await checkSession(savedToken)) !== 'invalid') {
        enterRemote();
        return;
      }
      clearSession();
      const next = loadDevices()[0];
      if (next) {
        activateDevice(next.id);
        return;
      }
    }
    showPairView();
    return;
  }

  // Legacy: same-origin local bridge.
  const urlToken = params.get('token');
  if (urlToken) {
    history.replaceState({}, '', location.pathname);
    if ((await checkSession(urlToken)) === 'valid') {
      saveSession(urlToken, null);
      enterRemote();
      return;
    }
  }

  const saved = localStorage.getItem(TOKEN_STORAGE_KEY);
  if (saved && (await checkSession(saved)) === 'valid') {
    saveSession(saved, null);
    enterRemote();
    return;
  }

  clearSession();
  showPairView();
}

async function setupHttpsBanner(): Promise<void> {
  if (CLOUD || window.isSecureContext) {
    httpsBanner.classList.add('hidden');
    return;
  }
  try {
    const res = await fetch('/api/info');
    if (!res.ok) return;
    const info = (await res.json()) as { httpsPort?: number | null };
    if (!info.httpsPort) return;
    httpsBanner.classList.remove('hidden');
    openHttpsBtn.onclick = () => {
      const tokenPart = currentToken ? `/?token=${encodeURIComponent(currentToken)}` : '/';
      location.href = `https://${location.hostname}:${info.httpsPort}${tokenPart}`;
    };
  } catch {
    // ignore
  }
}

pairForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  pairError.classList.add('hidden');
  const value = pinInput.value.trim();

  const fail = (message: string) => {
    pairError.textContent = message;
    pairError.classList.remove('hidden');
  };

  if (CLOUD) {
    const error = await pairWithCloudCode(value);
    if (error) return fail(error);
    pinInput.value = '';
    enterRemote();
    return;
  }

  try {
    const res = await fetch('/api/pair', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: value })
    });
    const data = (await res.json()) as { ok?: boolean; token?: string; error?: string };
    if (!res.ok || !data.token) return fail(data.error || 'No se pudo emparejar');
    saveSession(data.token, null);
    pinInput.value = '';
    enterRemote();
  } catch {
    fail('Error de red al conectar con el servidor.');
  }
});

function refreshDevicesUi(): void {
  const n = loadDevices().length;
  devicesCount.textContent = String(n);
  devicesCount.classList.toggle('hidden', n < 2);
}

function renderDevicesList(): void {
  devicesList.innerHTML = '';
  const activeId = currentRoom ?? 'local';
  for (const device of loadDevices()) {
    const row = document.createElement('div');
    row.className = `sheet-item sheet-row ${device.id === activeId ? 'active' : ''}`;

    const main = document.createElement('button');
    main.type = 'button';
    main.className = 'sheet-row-main';
    const info = document.createElement('div');
    info.className = 'sheet-item-info';
    const title = document.createElement('div');
    title.className = 'sheet-item-title';
    title.textContent = device.name;
    const sub = document.createElement('div');
    sub.className = 'sheet-item-sub';
    sub.textContent = device.id === activeId ? 'Controlando ahora' : 'Toca para controlar';
    info.append(title, sub);
    main.append(info);
    main.addEventListener('click', () => {
      triggerHaptic(10);
      devicesSheetCtrl.close();
      if (device.id !== activeId) activateDevice(device.id);
    });

    const rename = document.createElement('button');
    rename.type = 'button';
    rename.className = 'icon-btn-sm';
    rename.setAttribute('aria-label', 'Renombrar');
    rename.textContent = '✎';
    rename.addEventListener('click', () => {
      const name = window.prompt('Nombre de la computadora', device.name);
      if (name) {
        renameDevice(device.id, name);
        renderDevicesList();
      }
    });

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'icon-btn-sm';
    remove.setAttribute('aria-label', 'Quitar');
    remove.textContent = '✕';
    remove.addEventListener('click', () => {
      if (!window.confirm(`¿Quitar "${device.name}" de este teléfono?`)) return;
      triggerHaptic(10);
      if (device.id === activeId) {
        stopPing();
        if (ws) {
          ws.onclose = null;
          ws.close();
          ws = null;
        }
        clearSession();
        devicesSheetCtrl.close();
        recoverAfterLoss('Computadora quitada');
      } else {
        removeDevice(device.id);
        refreshDevicesUi();
        renderDevicesList();
      }
    });

    row.append(main, rename, remove);
    devicesList.appendChild(row);
  }
}

devicesBtn.addEventListener('click', () => {
  triggerHaptic(8);
  renderDevicesList();
  devicesSheetCtrl.open();
});

addDeviceBtn.addEventListener('click', () => {
  triggerHaptic(10);
  devicesSheetCtrl.close();
  showPairView();
});

pairCancel.addEventListener('click', () => {
  triggerHaptic(8);
  pairView.classList.add('hidden');
  remoteView.classList.remove('hidden');
});

refreshDevicesUi();

statusPill.addEventListener('click', () => {
  if (!currentToken) return;
  triggerHaptic(8);
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    connectWebSocket(currentToken);
  } else {
    sendMessage({ type: 'remote:requestSnapshot' });
    showToast('Estado actualizado');
  }
});

playBtn.addEventListener('click', () => {
  triggerHaptic(12);
  mediaSessionBridge.notifyGesture();
  sendCommand('toggle');
});
shuffleBtn.addEventListener('click', () => {
  triggerHaptic(10);
  shuffleBtn.classList.toggle('active');
  shuffleBtn.setAttribute('aria-pressed', String(shuffleBtn.classList.contains('active')));
  sendCommand('toggleShuffle');
});
repeatBtn.addEventListener('click', () => {
  triggerHaptic(10);
  repeatBtn.classList.toggle('active');
  repeatBtn.setAttribute('aria-pressed', String(repeatBtn.classList.contains('active')));
  sendCommand('toggleRepeat');
});
prevBtn.addEventListener('click', () => {
  triggerHaptic(10);
  mediaSessionBridge.notifyGesture();
  sendCommand('previous');
});
nextBtn.addEventListener('click', () => {
  triggerHaptic(10);
  mediaSessionBridge.notifyGesture();
  sendCommand('next');
});
likeBtn.addEventListener('click', () => {
  triggerHaptic(10);
  sendCommand('like');
});
dislikeBtn.addEventListener('click', () => {
  triggerHaptic(10);
  sendCommand('dislike');
});
muteBtn.addEventListener('click', () => {
  triggerHaptic(8);
  sendCommand('toggleMute');
});

seekSlider.addEventListener('pointerdown', () => {
  isSeeking = true;
});
seekSlider.addEventListener('pointerup', () => {
  isSeeking = false;
});
seekSlider.addEventListener('pointercancel', () => {
  isSeeking = false;
});
seekSlider.addEventListener('input', () => {
  isSeeking = true;
  setSliderFill(seekSlider);
  timeCurrent.textContent = formatTime(Number(seekSlider.value));
});
seekSlider.addEventListener('change', () => {
  isSeeking = false;
  setSliderFill(seekSlider);
  sendCommand('seek', Number(seekSlider.value));
});

volumeSlider.addEventListener('pointerdown', () => {
  isAdjustingVolume = true;
});
volumeSlider.addEventListener('pointerup', () => {
  isAdjustingVolume = false;
});
volumeSlider.addEventListener('pointercancel', () => {
  isAdjustingVolume = false;
});
volumeSlider.addEventListener('input', () => {
  isAdjustingVolume = true;
  setSliderFill(volumeSlider);
  const pct = Number(volumeSlider.value);
  volumePct.textContent = `${pct}%`;
  const now = Date.now();
  if (now - lastVolumeSentAt > 80) {
    lastVolumeSentAt = now;
    sendCommand('setVolume', pct / 100);
  }
});
volumeSlider.addEventListener('change', () => {
  isAdjustingVolume = false;
  setSliderFill(volumeSlider);
  sendCommand('setVolume', Number(volumeSlider.value) / 100);
});

tabsBtn.addEventListener('click', () => {
  triggerHaptic(8);
  tabsSheetCtrl.open();
});

queueBtn.addEventListener('click', () => {
  triggerHaptic(8);
  queueSheetCtrl.open();
});

// Swipe up from bottom bar opens Queue sheet like native player mini-bar
let barTouchY: number | null = null;
bottomBar.addEventListener(
  'touchstart',
  (e) => {
    barTouchY = e.touches.length === 1 ? e.touches[0].clientY : null;
  },
  { passive: true }
);
bottomBar.addEventListener(
  'touchend',
  (e) => {
    if (barTouchY === null || e.changedTouches.length === 0) return;
    const dy = e.changedTouches[0].clientY - barTouchY;
    barTouchY = null;
    if (dy < -36) {
      triggerHaptic(8);
      queueSheetCtrl.open();
    }
  },
  { passive: true }
);

let bottomEdgeTouch: { id: number; y: number } | null = null;
document.addEventListener(
  'touchstart',
  (e) => {
    const edgeHeight = Math.max(60, Math.min(96, window.innerHeight * 0.08));
    const target = e.target;
    if (
      e.touches.length !== 1 ||
      remoteView.classList.contains('hidden') ||
      queueSheetCtrl.isOpened() ||
      tabsSheetCtrl.isOpened() ||
      devicesSheetCtrl.isOpened() ||
      (target instanceof Element && target.closest('button, input, .sheet'))
    ) {
      bottomEdgeTouch = null;
      return;
    }
    const touch = e.touches[0];
    bottomEdgeTouch = touch.clientY >= window.innerHeight - edgeHeight
      ? { id: touch.identifier, y: touch.clientY }
      : null;
  },
  { capture: true, passive: true }
);
document.addEventListener(
  'touchend',
  (e) => {
    if (!bottomEdgeTouch) return;
    const touch = Array.from(e.changedTouches).find((item) => item.identifier === bottomEdgeTouch?.id);
    const dy = touch ? touch.clientY - bottomEdgeTouch.y : 0;
    bottomEdgeTouch = null;
    if (dy < -48 && !queueSheetCtrl.isOpened()) {
      triggerHaptic(8);
      queueSheetCtrl.open();
    }
  },
  { capture: true, passive: true }
);
document.addEventListener('touchcancel', () => {
  bottomEdgeTouch = null;
}, { capture: true, passive: true });

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (tabsSheetCtrl.isOpened()) tabsSheetCtrl.close();
    if (queueSheetCtrl.isOpened()) queueSheetCtrl.close();
  }
});

// Reconnect immediately if iOS suspended WebSocket while screen was locked
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !currentToken) return;
  if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
    connectWebSocket(currentToken);
  } else if (ws.readyState === WebSocket.OPEN) {
    sendMessage({ type: 'remote:requestSnapshot' });
  }
});

// Smooth progress interpolation between WebSocket snapshots
window.setInterval(() => {
  const player = latestSnapshot?.player;
  if (document.hidden || !player || !player.isPlaying || isSeeking) return;
  const estimated = getEstimatedTime(player);
  if (Number.isFinite(estimated)) {
    seekSlider.value = String(Math.floor(estimated));
    setSliderFill(seekSlider);
    timeCurrent.textContent = formatTime(estimated);
  }
}, 500);

setSliderFill(seekSlider);
setSliderFill(volumeSlider);

if (CLOUD) {
  const label = document.querySelector<HTMLLabelElement>('label[for="pin-input"]');
  if (label) label.textContent = 'Código de emparejamiento (XXXX-XXXX)';
  pinInput.removeAttribute('pattern');
  pinInput.setAttribute('inputmode', 'text');
  pinInput.setAttribute('maxlength', '9');
  pinInput.setAttribute('autocapitalize', 'characters');
  pinInput.setAttribute('autocomplete', 'off');
  pinInput.setAttribute('placeholder', 'ABCD-EFGH');
  pinInput.addEventListener('input', () => {
    const norm = normalizePairingCode(pinInput.value).slice(0, 8);
    pinInput.value = norm.length > 4 ? `${norm.slice(0, 4)}-${norm.slice(4)}` : norm;
  });
  const hint = document.querySelector<HTMLParagraphElement>('.pair-card .hint');
  if (hint) hint.textContent = 'Abre la extensión → pestaña Dispositivos → Generar código. También puedes escanear el QR.';
}

// ---------- QR scanner ----------
const scanBtn = $<HTMLButtonElement>('scan-btn');
const scanOverlay = $<HTMLElement>('scan-overlay');
const scanVideo = $<HTMLVideoElement>('scan-video');
const scanMsg = $<HTMLElement>('scan-msg');
let scanStream: MediaStream | null = null;
let scanning = false;

function codeFromScan(text: string): string | null {
  let candidate = text.trim();
  try {
    const fromUrl = new URL(candidate).searchParams.get('code');
    if (fromUrl) candidate = fromUrl;
  } catch {
    // not a URL: maybe a raw code
  }
  const normalized = normalizePairingCode(candidate);
  return isValidPairingCode(normalized) ? formatPairingCode(normalized) : null;
}

function stopScan(): void {
  scanning = false;
  scanStream?.getTracks().forEach((t) => t.stop());
  scanStream = null;
  scanVideo.srcObject = null;
  scanOverlay.classList.add('hidden');
}

async function startScan(): Promise<void> {
  if (!navigator.mediaDevices?.getUserMedia) {
    pairError.textContent = 'Este navegador no permite usar la cámara. Escribe el código a mano.';
    pairError.classList.remove('hidden');
    return;
  }
  try {
    scanStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' } },
      audio: false
    });
  } catch {
    pairError.textContent = 'Sin permiso de cámara. Actívalo en el navegador o escribe el código.';
    pairError.classList.remove('hidden');
    return;
  }
  scanMsg.textContent = 'Apunta al QR de la extensión';
  scanVideo.srcObject = scanStream;
  scanOverlay.classList.remove('hidden');
  await scanVideo.play().catch(() => {});
  scanning = true;

  type Detector = { detect(src: CanvasImageSource): Promise<Array<{ rawValue: string }>> };
  const BD = (window as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => Detector }).BarcodeDetector;
  const detector = BD ? new BD({ formats: ['qr_code'] }) : null;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const jsQR = detector ? null : (await import('jsqr')).default;

  const tick = async (): Promise<void> => {
    if (!scanning) return;
    if (scanVideo.readyState >= 2 && scanVideo.videoWidth) {
      let text: string | null = null;
      try {
        if (detector) {
          text = (await detector.detect(scanVideo))[0]?.rawValue ?? null;
        } else if (ctx && jsQR) {
          const w = 480;
          const h = Math.round((scanVideo.videoHeight / scanVideo.videoWidth) * w);
          canvas.width = w;
          canvas.height = h;
          ctx.drawImage(scanVideo, 0, 0, w, h);
          text = jsQR(ctx.getImageData(0, 0, w, h).data, w, h)?.data ?? null;
        }
      } catch {
        // keep scanning
      }
      if (text) {
        const code = codeFromScan(text);
        if (code) {
          stopScan();
          pairError.classList.add('hidden');
          const error = await pairWithCloudCode(code);
          if (error) return showPairView(error);
          pinInput.value = '';
          enterRemote();
          return;
        }
        scanMsg.textContent = 'Ese QR no es de YT Hub. Prueba otro.';
      }
    }
    setTimeout(tick, 200);
  };
  tick();
}

if (CLOUD) scanBtn.classList.remove('hidden');
scanBtn.addEventListener('click', startScan);
$<HTMLButtonElement>('scan-close').addEventListener('click', stopScan);

bootstrap();
