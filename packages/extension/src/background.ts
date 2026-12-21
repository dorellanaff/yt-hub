import {
  DEFAULT_SERVER_PORT,
  RELAY_PING,
  type SearchResultsPayload,
  type SiteKind,
  type RelayCodeResponse,
  type RelayCreateRoomResponse,
  type RelayStatusResponse,
  type ExtensionSnapshotPayload,
  type HubSnapshot,
  type PlayerState,
  type RemoteCommand,
  type ServerToExtensionMessage,
  type TabSummary
} from '@yt-hub/shared';

// Injected by esbuild (see build.mjs). Override with RELAY_URL / REMOTE_URL at build time.
declare const __RELAY_URL__: string;
declare const __REMOTE_URL__: string;

const STORAGE_SERVER_URL = 'yt_hub_server_url';
const STORAGE_CONFIG = 'yt_hub_config';
const DEFAULT_HTTP_URL = `http://127.0.0.1:${DEFAULT_SERVER_PORT}`;
const PING_INTERVAL_MS = 20_000;

type ConnectionMode = 'cloud' | 'local';

interface RoomCredentials {
  roomId: string;
  extToken: string;
}

interface CloudConfig {
  mode: ConnectionMode;
  relayUrl: string;
  remoteUrl: string;
  room: RoomCredentials | null;
}

let config: CloudConfig = {
  mode: 'cloud',
  relayUrl: __RELAY_URL__,
  remoteUrl: __REMOTE_URL__,
  room: null
};
const TARGET_URL_PATTERNS = ['https://music.youtube.com/*', 'https://www.youtube.com/*'];

const tabStates = new Map<number, PlayerState>();
let activeTabId: number | null = null;
let pinnedTabId: number | null = null;

let serverUrl = DEFAULT_HTTP_URL;
let ws: WebSocket | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectDelayMs = 1000;
let pingTimer: ReturnType<typeof setInterval> | null = null;
let failedConnects = 0;

function stripSlash(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

function toWsUrl(): string | null {
  if (config.mode === 'cloud') {
    if (!config.room) return null; // not paired yet: nothing to connect to
    const parsed = new URL(stripSlash(config.relayUrl));
    const wsProto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
    const q = new URLSearchParams({ room: config.room.roomId, role: 'extension', token: config.room.extToken });
    return `${wsProto}//${parsed.host}/ws?${q}`;
  }
  const parsed = new URL(serverUrl);
  const wsProto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${wsProto}//${parsed.host}/ws?role=extension`;
}

async function saveConfig(): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_CONFIG]: config });
}

async function relayFetch<T>(path: string, init: RequestInit = {}, token?: string): Promise<{ status: number; data: T | null }> {
  const res = await fetch(`${stripSlash(config.relayUrl)}${path}`, {
    ...init,
    headers: {
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    }
  });
  const data = (await res.json().catch(() => null)) as T | null;
  return { status: res.status, data };
}

async function ensureRoom(): Promise<RoomCredentials> {
  if (config.room) return config.room;
  const { status, data } = await relayFetch<RelayCreateRoomResponse>('/api/rooms', { method: 'POST' });
  if (status !== 201 || !data) throw new Error('No se pudo crear la sala en el relay');
  config.room = { roomId: data.roomId, extToken: data.extToken };
  await saveConfig();
  return config.room;
}

async function createPairingCode(): Promise<RelayCodeResponse> {
  let room = await ensureRoom();
  let res = await relayFetch<RelayCodeResponse>(`/api/rooms/${room.roomId}/code`, { method: 'POST' }, room.extToken);
  if (res.status === 401) {
    // Room was lost on the relay: start over with a fresh one.
    config.room = null;
    room = await ensureRoom();
    res = await relayFetch<RelayCodeResponse>(`/api/rooms/${room.roomId}/code`, { method: 'POST' }, room.extToken);
  }
  if (res.status !== 200 || !res.data) throw new Error('No se pudo generar el código');
  if (!ws || ws.readyState === WebSocket.CLOSED) connectWebSocket();
  return res.data;
}

async function getCloudStatus(): Promise<RelayStatusResponse | null> {
  if (!config.room) return null;
  try {
    const { status, data } = await relayFetch<RelayStatusResponse>(
      `/api/rooms/${config.room.roomId}/status`,
      {},
      config.room.extToken
    );
    if (status === 401) {
      config.room = null;
      await saveConfig();
      return null;
    }
    return data;
  } catch {
    return null;
  }
}

async function revokeAllDevices(): Promise<boolean> {
  if (!config.room) return true;
  const { status } = await relayFetch(`/api/rooms/${config.room.roomId}/revoke`, { method: 'POST' }, config.room.extToken);
  return status === 200;
}

function reconnectNow(): void {
  if (ws) {
    ws.onclose = null;
    ws.close();
    ws = null;
  }
  stopPing();
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  reconnectDelayMs = 1000;
  failedConnects = 0;
  connectWebSocket();
}

function startPing(): void {
  stopPing();
  if (config.mode !== 'cloud') return;
  // The relay answers 'ping' with 'pong' without waking its Durable Object.
  // Sending keeps the MV3 service worker (and the socket) alive.
  pingTimer = setInterval(() => {
    if (ws?.readyState === WebSocket.OPEN) ws.send(RELAY_PING);
  }, PING_INTERVAL_MS);
}

function stopPing(): void {
  if (pingTimer) {
    clearInterval(pingTimer);
    pingTimer = null;
  }
}

function chooseActiveTabId(): number | null {
  if (pinnedTabId !== null && tabStates.has(pinnedTabId)) {
    return pinnedTabId;
  }
  const current = activeTabId !== null ? tabStates.get(activeTabId) : undefined;
  const playing = Array.from(tabStates.values()).find((s) => s.isPlaying);
  if (playing) {
    return playing.tabId;
  }
  if (current) {
    return current.tabId;
  }
  const ytMusic = Array.from(tabStates.values()).find((s) => s.site === 'ytmusic');
  if (ytMusic) return ytMusic.tabId;
  const first = tabStates.values().next().value;
  return first ? first.tabId : null;
}

function buildExtensionPayload(): ExtensionSnapshotPayload {
  activeTabId = chooseActiveTabId();
  const tabs: TabSummary[] = Array.from(tabStates.values()).map((s) => ({
    tabId: s.tabId,
    site: s.site,
    isPwa: s.isPwa,
    title: s.title,
    artist: s.artist,
    isPlaying: s.isPlaying,
    thumbnail: s.thumbnail,
    url: s.url
  }));

  const player = activeTabId !== null ? tabStates.get(activeTabId) ?? null : null;
  return { activeTabId, tabs, player };
}

function buildFullSnapshot(): HubSnapshot {
  const payload = buildExtensionPayload();
  return {
    ...payload,
    extensionConnected: ws?.readyState === WebSocket.OPEN,
    serverTime: Date.now()
  };
}

let lastSent: { sig: string; time: number; at: number; playing: boolean } | null = null;

function stateSignature(payload: ExtensionSnapshotPayload): string {
  return JSON.stringify(payload, (key, value) => (key === 'currentTime' || key === 'updatedAt' ? undefined : value));
}

/**
 * Sends the snapshot to the server. Plain playback progress is NOT re-sent: the remote
 * interpolates it, which keeps relay traffic (and its free-tier quota) minimal.
 */
function sendStateToServer(force = false): void {
  if (ws?.readyState !== WebSocket.OPEN) return;
  const payload = buildExtensionPayload();
  const sig = stateSignature(payload);
  const player = payload.player;
  const now = Date.now();

  if (!force && lastSent && lastSent.sig === sig) {
    if (!player) return;
    const expected = lastSent.time + (lastSent.playing ? (now - lastSent.at) / 1000 : 0);
    if (Math.abs(player.currentTime - expected) < 2) return;
  }

  lastSent = { sig, time: player?.currentTime ?? 0, at: now, playing: player?.isPlaying ?? false };
  ws.send(JSON.stringify({ type: 'ext:state', snapshot: payload }));
}

async function pollTab(tabId: number): Promise<void> {
  try {
    const res = (await chrome.tabs.sendMessage(tabId, { type: 'bg:getState' })) as
      | { state?: Omit<PlayerState, 'tabId'> }
      | undefined;
    if (res?.state) {
      tabStates.set(tabId, { ...res.state, tabId });
    }
  } catch {
    // Content script not injected yet on pre-existing tab — inject now
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ['content-script.js']
      });
      const res = (await chrome.tabs.sendMessage(tabId, { type: 'bg:getState' })) as
        | { state?: Omit<PlayerState, 'tabId'> }
        | undefined;
      if (res?.state) {
        tabStates.set(tabId, { ...res.state, tabId });
      }
    } catch {
      // Tab may be restricted or navigating
    }
  }
}

async function refreshAllTabs(): Promise<void> {
  const tabs = await chrome.tabs.query({ url: TARGET_URL_PATTERNS });
  const openIds = new Set<number>();
  for (const tab of tabs) {
    if (typeof tab.id === 'number') {
      openIds.add(tab.id);
      await pollTab(tab.id);
    }
  }
  for (const existingId of tabStates.keys()) {
    if (!openIds.has(existingId)) {
      tabStates.delete(existingId);
      if (pinnedTabId === existingId) pinnedTabId = null;
    }
  }
  sendStateToServer();
}

async function focusWindowTab(tabId: number): Promise<void> {
  const tab = await chrome.tabs.update(tabId, { active: true });
  if (typeof tab.windowId === 'number') {
    const win = await chrome.windows.get(tab.windowId);
    const props = win.state === 'minimized' ? { state: 'normal' as const, focused: true } : { focused: true };
    await chrome.windows.update(tab.windowId, props);
  }
}

function findPwaTab(site: 'ytmusic' | 'youtube', preferredTabId?: number): number | null {
  if (typeof preferredTabId === 'number') {
    const preferred = tabStates.get(preferredTabId);
    if (preferred && preferred.site === site && preferred.isPwa) return preferred.tabId;
  }
  if (activeTabId !== null) {
    const active = tabStates.get(activeTabId);
    if (active && active.site === site && active.isPwa) return active.tabId;
  }
  for (const s of tabStates.values()) {
    if (s.site === site && s.isPwa) return s.tabId;
  }
  return null;
}

interface SendResult<T> {
  value?: T;
  error?: string;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Sends a message to a tab's content script, injecting it and retrying once —
 * but ONLY when nobody received the message ("Receiving end does not exist").
 * Other failures (e.g. "message port closed" mid-navigation) may mean the
 * command already executed and only the response was lost: re-sending a
 * non-idempotent toggle/next would double-apply it, so those are not retried.
 * Without injection retry, commands died on tabs opened before install /
 * before an extension reload (orphaned script) or discarded tabs.
 */
async function sendToTab<T>(tabId: number, message: unknown): Promise<SendResult<T>> {
  try {
    return { value: (await chrome.tabs.sendMessage(tabId, message)) as T | undefined };
  } catch (err) {
    const firstError = errorText(err);
    if (!/receiving end does not exist|could not establish connection/i.test(firstError)) {
      return { error: firstError };
    }
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: ['content-script.js'] });
    } catch {
      return { error: firstError };
    }
    try {
      return { value: (await chrome.tabs.sendMessage(tabId, message)) as T | undefined };
    } catch (err2) {
      return { error: errorText(err2) };
    }
  }
}

/**
 * Preferred tab if still known; otherwise refresh. Falls back to the
 * active/playing tab only when `strict` is false: tab-relative actions
 * (seek to absolute time, like, queue index…) must never silently run on a
 * different tab than the one the user was looking at.
 */
async function resolveCommandTabId(preferred?: number, strict = false): Promise<number | null> {
  if (typeof preferred === 'number' && tabStates.has(preferred)) return preferred;
  if (tabStates.size === 0 || typeof preferred === 'number') {
    await refreshAllTabs();
    if (typeof preferred === 'number' && tabStates.has(preferred)) return preferred;
  }
  if (strict) return null; // tab-relative action: never guess a tab
  return chooseActiveTabId();
}

async function handleSearch(command: RemoteCommand): Promise<{ ok: boolean; error?: string }> {
  const query = typeof command.query === 'string' ? command.query.trim().slice(0, 200) : '';
  if (!query) return { ok: false, error: 'Búsqueda vacía' };
  const site: SiteKind = command.site === 'youtube' ? 'youtube' : 'ytmusic';
  const payload: SearchResultsPayload = { query, site, results: [] };
  // La API de YouTube rechaza (403) las llamadas desde el service worker: se hace desde una pestaña del sitio.
  const pickSearchTab = (): number | null => {
    for (const c of [command.tabId, activeTabId, ...tabStates.keys()]) {
      if (typeof c === 'number' && tabStates.get(c)?.site === site) return c;
    }
    return null;
  };
  let tabId = pickSearchTab();
  if (tabId === null) {
    await refreshAllTabs();
    tabId = pickSearchTab();
  }
  if (tabId === null) {
    payload.error = `Abre ${site === 'ytmusic' ? 'YT Music' : 'YouTube'} en el navegador`;
  } else {
    const out = await sendToTab<{ ok: boolean; error?: string; results?: SearchResultsPayload['results'] }>(tabId, {
      type: 'bg:command',
      command: { ...command, query, tabId }
    });
    const res = out.value;
    if (res?.ok) payload.results = res.results ?? [];
    else payload.error = res?.error ?? out.error ?? 'Sin respuesta de la pestaña';
  }
  if (ws?.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'ext:searchResults', payload }));
  }
  return payload.error ? { ok: false, error: `Búsqueda fallida: ${payload.error}` } : { ok: true };
}

async function handleCommand(command: RemoteCommand): Promise<{ ok: boolean; error?: string }> {
  if (command.action === 'search') return handleSearch(command);

  if (command.action === 'playVideo') {
    const id = typeof command.videoId === 'string' ? command.videoId : '';
    if (!/^[\w-]{11}$/.test(id)) return { ok: false, error: 'Video inválido' };
    const site: SiteKind = command.site === 'youtube' ? 'youtube' : 'ytmusic';
    const origin = site === 'ytmusic' ? 'https://music.youtube.com' : 'https://www.youtube.com';
    // Prefiere una pestaña del mismo sitio (la indicada, la activa o cualquiera).
    const pickPlayTab = (): number | null => {
      for (const c of [command.tabId, activeTabId, ...tabStates.keys()]) {
        if (typeof c === 'number' && tabStates.get(c)?.site === site) return c;
      }
      return null;
    };
    let tabId = pickPlayTab();
    if (tabId === null) {
      await refreshAllTabs();
      tabId = pickPlayTab();
    }
    if (tabId === null) {
      await chrome.tabs.create({ url: `${origin}/watch?v=${id}` });
      return { ok: true };
    }
    const out = await sendToTab<{ ok: boolean; error?: string }>(tabId, {
      type: 'bg:command',
      command: { ...command, tabId }
    });
    return out.value ?? { ok: false, error: out.error ?? 'Sin respuesta de la pestaña' };
  }

  if (command.action === 'navigate') {
    if (typeof command.url !== 'string' || !command.url) {
      return { ok: false, error: 'URL inválida' };
    }
    let target: URL;
    try {
      target = new URL(command.url);
    } catch {
      return { ok: false, error: 'URL inválida' };
    }
    const host = target.hostname.toLowerCase().replace(/^www\./, '');
    if (target.protocol !== 'https:' || (host !== 'music.youtube.com' && host !== 'youtube.com')) {
      return { ok: false, error: 'URL fuera de YouTube / YouTube Music' };
    }
    const site = host === 'music.youtube.com' ? 'ytmusic' : 'youtube';
    let pwaTabId = findPwaTab(site, command.tabId);
    if (pwaTabId === null) {
      await refreshAllTabs();
      pwaTabId = findPwaTab(site, command.tabId);
    }
    if (pwaTabId === null) {
      return { ok: false, error: 'No hay ventana PWA abierta para ese sitio' };
    }
    try {
      await focusWindowTab(pwaTabId);
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Error al navegar en la PWA' };
    }
    const out = await sendToTab<{ ok: boolean; error?: string }>(pwaTabId, {
      type: 'bg:command',
      command: { ...command, tabId: pwaTabId }
    });
    return out.value ?? { ok: false, error: out.error ?? 'Sin respuesta de la PWA' };
  }

  if (command.action === 'selectTab') {
    const targetId = command.tabId ?? command.value;
    if (typeof targetId === 'number' && tabStates.has(targetId)) {
      pinnedTabId = targetId;
      activeTabId = targetId;
      sendStateToServer();
      return { ok: true };
    }
    return { ok: false, error: 'Pestaña no encontrada' };
  }

  // The remote always sends the tabId from its last snapshot, which goes stale
  // when tabs are closed/reused: re-resolve instead of messaging a dead tab.
  // Transport actions may fall back to the playing tab; tab-relative ones
  // (seek/like/queue/shuffle/repeat) must error instead of acting elsewhere.
  const strictTab = ['seek', 'like', 'dislike', 'toggleShuffle', 'toggleRepeat', 'playQueueIndex'].includes(
    command.action
  );
  const preferredTab = command.tabId ?? activeTabId ?? undefined;
  const targetTabId = await resolveCommandTabId(preferredTab, strictTab);
  if (targetTabId === null) {
    return {
      ok: false,
      error: strictTab ? 'Pestaña no encontrada' : 'No hay pestañas de YouTube o YT Music abiertas'
    };
  }

  if (command.action === 'focusTab') {
    try {
      await focusWindowTab(targetTabId);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: errorText(err) };
    }
  }

  let out = await sendToTab<{ ok: boolean; error?: string }>(targetTabId, {
    type: 'bg:command',
    command: { ...command, tabId: targetTabId }
  });
  // Only retry on a different tab when nothing received the message: on
  // "message port closed" the first tab may already have executed it, and
  // re-running toggle/next elsewhere would double-apply the command.
  if (
    !out.value &&
    !strictTab &&
    /receiving end does not exist|could not establish connection|no tab with id/i.test(out.error ?? '')
  ) {
    // Known-but-dead tab: refresh once and retry on a DIFFERENT tab only.
    await refreshAllTabs();
    const retryTabId = chooseActiveTabId();
    if (retryTabId !== null && retryTabId !== targetTabId) {
      out = await sendToTab<{ ok: boolean; error?: string }>(retryTabId, {
        type: 'bg:command',
        command: { ...command, tabId: retryTabId }
      });
    }
  }
  return out.value ?? { ok: false, error: out.error ?? 'Sin respuesta de la pestaña' };
}

function scheduleReconnect(): void {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectWebSocket();
  }, reconnectDelayMs);
  reconnectDelayMs = Math.min(10_000, reconnectDelayMs * 1.5);
}

function connectWebSocket(): void {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    return;
  }

  let socketUrl: string | null;
  try {
    socketUrl = toWsUrl();
  } catch {
    return;
  }
  if (!socketUrl) return;

  try {
    ws = new WebSocket(socketUrl);
  } catch {
    scheduleReconnect();
    return;
  }

  ws.onopen = () => {
    reconnectDelayMs = 1000;
    failedConnects = 0;
    startPing();
    refreshAllTabs().catch(() => undefined).then(() => sendStateToServer(true));
  };

  ws.onmessage = (event) => {
    if (event.data === 'pong') return;
    try {
      const msg = JSON.parse(String(event.data)) as ServerToExtensionMessage;
      if (msg.type === 'srv:ping') {
        ws?.send(JSON.stringify({ type: 'ext:pong', ts: msg.ts }));
      } else if (msg.type === 'srv:requestState') {
        refreshAllTabs().catch(() => undefined).then(() => sendStateToServer(true));
      } else if (msg.type === 'srv:command') {
        const reply = (ok: boolean, error?: string): void => {
          if (ws?.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ext:commandResult', id: msg.command.id, ok, error }));
          }
        };
        handleCommand(msg.command).then(
          (result) => reply(result.ok, result.error),
          (err) => reply(false, errorText(err))
        );
      }
    } catch {
      // ignore malformed messages
    }
  };

  ws.onclose = () => {
    ws = null;
    stopPing();
    failedConnects += 1;
    if (config.mode === 'cloud' && failedConnects >= 3) {
      // Repeated failures may mean the room no longer exists on the relay.
      getCloudStatus().catch(() => undefined);
    }
    scheduleReconnect();
  };

  ws.onerror = () => {
    ws?.close();
  };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === 'content:state' && typeof sender.tab?.id === 'number') {
    const incoming = message.state as Omit<PlayerState, 'tabId'>;
    const tabId = sender.tab.id;
    tabStates.set(tabId, { ...incoming, tabId });
    if (incoming.isPlaying && activeTabId !== tabId) {
      // Switch active control to whichever tab actively starts playing
      pinnedTabId = null;
      activeTabId = tabId;
    }
    sendStateToServer();
    return false;
  }

  if (message?.type === 'popup:getSnapshot') {
    refreshAllTabs().catch(() => undefined).then(() => {
      sendResponse({
        snapshot: buildFullSnapshot(),
        serverConnected: ws?.readyState === WebSocket.OPEN,
        serverUrl,
        mode: config.mode,
        paired: config.room !== null
      });
    });
    return true;
  }

  if (message?.type === 'popup:command') {
    handleCommand(message.command as RemoteCommand).then(
      (result) => {
        setTimeout(() => {
        refreshAllTabs().catch(() => undefined).then(() => {
          sendResponse({ result, snapshot: buildFullSnapshot() });
        });
        }, 100);
      },
      (err) => {
        sendResponse({
          result: { ok: false, error: errorText(err) },
          snapshot: buildFullSnapshot()
        });
      }
    );
    return true;
  }

  if (message?.type === 'popup:setServerUrl') {
    const nextUrl = String(message.serverUrl ?? '').trim() || DEFAULT_HTTP_URL;
    serverUrl = nextUrl;
    chrome.storage.local.set({ [STORAGE_SERVER_URL]: nextUrl }).then(() => {
      reconnectNow();
      sendResponse({ ok: true, serverUrl });
    });
    return true;
  }

  if (message?.type === 'popup:getCloudConfig') {
    sendResponse({
      mode: config.mode,
      relayUrl: config.relayUrl,
      remoteUrl: config.remoteUrl,
      paired: config.room !== null,
      serverUrl
    });
    return false;
  }

  if (message?.type === 'popup:setCloudConfig') {
    const next = message.config as Partial<Pick<CloudConfig, 'mode' | 'relayUrl' | 'remoteUrl'>>;
    const relayChanged = typeof next.relayUrl === 'string' && stripSlash(next.relayUrl) !== stripSlash(config.relayUrl);
    if (next.mode === 'cloud' || next.mode === 'local') config.mode = next.mode;
    if (typeof next.relayUrl === 'string' && next.relayUrl.trim()) config.relayUrl = stripSlash(next.relayUrl);
    if (typeof next.remoteUrl === 'string' && next.remoteUrl.trim()) config.remoteUrl = stripSlash(next.remoteUrl);
    if (relayChanged) config.room = null; // rooms live on one specific relay
    saveConfig().then(() => {
      reconnectNow();
      sendResponse({ ok: true });
    });
    return true;
  }

  if (message?.type === 'popup:cloudCode') {
    createPairingCode().then(
      (data) => sendResponse({ ok: true, ...data, remoteUrl: config.remoteUrl }),
      (err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) })
    );
    return true;
  }

  if (message?.type === 'popup:cloudStatus') {
    getCloudStatus().then((status) => sendResponse({ status, paired: config.room !== null }));
    return true;
  }

  if (message?.type === 'popup:cloudRevoke') {
    revokeAllDevices().then((ok) => sendResponse({ ok }));
    return true;
  }

  return false;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  if (tabStates.delete(tabId)) {
    if (pinnedTabId === tabId) pinnedTabId = null;
    if (activeTabId === tabId) activeTabId = null;
    sendStateToServer();
  }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === 'complete' && tab.url) {
    if (tab.url.startsWith('https://music.youtube.com/') || tab.url.startsWith('https://www.youtube.com/')) {
      pollTab(tabId).then(() => sendStateToServer());
    } else if (tabStates.delete(tabId)) {
      sendStateToServer();
    }
  }
});

// 30s (Chrome's minimum alarm period): MV3 kills idle service workers after
// ~30s and setInterval pings don't reliably keep it alive, so a 1-minute alarm
// let the socket drop between wakes and commands were lost in that window.
chrome.alarms.create('yt-hub-keepalive', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'yt-hub-keepalive') {
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      connectWebSocket();
    }
    refreshAllTabs();
  }
});

async function init(): Promise<void> {
  const stored = await chrome.storage.local.get([STORAGE_SERVER_URL, STORAGE_CONFIG]);
  if (typeof stored[STORAGE_SERVER_URL] === 'string' && stored[STORAGE_SERVER_URL]) {
    serverUrl = stored[STORAGE_SERVER_URL];
  }
  const saved = stored[STORAGE_CONFIG] as Partial<CloudConfig> | undefined;
  if (saved) {
    config = {
      mode: saved.mode === 'local' ? 'local' : 'cloud',
      relayUrl: saved.relayUrl || config.relayUrl,
      remoteUrl: saved.remoteUrl || config.remoteUrl,
      room: saved.room ?? null
    };
  }
  await refreshAllTabs();
  connectWebSocket();
}

init();
