import { formatTime, type CommandAction, type HubSnapshot, type RelayStatusResponse } from '@yt-hub/shared';
import QRCode from 'qrcode';

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
};

const ICON_PLAY = '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>';
const ICON_PAUSE = '<svg viewBox="0 0 24 24"><path d="M6 5h4v14H6zm8 0h4v14h-4z"/></svg>';
const ICON_VOL = '<svg viewBox="0 0 24 24"><path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3A4.5 4.5 0 0 0 14 8v8a4.5 4.5 0 0 0 2.5-4zM14 3.2v2.1c2.9.9 5 3.5 5 6.7s-2.1 5.8-5 6.7v2.1c4-.9 7-4.5 7-8.8s-3-7.9-7-8.8z"/></svg>';
const ICON_MUTE = '<svg viewBox="0 0 24 24"><path d="M16.5 12A4.5 4.5 0 0 0 14 8v2.2l2.5 2.5V12zM19 12c0 .9-.2 1.8-.5 2.6l1.5 1.500A8.8 8.8 0 0 0 21 12c0-4.300-3-7.9-7-8.8v2.100c2.900.9 5 3.5 5 6.700zM4.300 3 3 4.300 7.700 9H3v6h4l5 5v-6.700l4.300 4.300c-.7.500-1.400.9-2.300 1.100v2.100c1.400-.3 2.600-.9 3.700-1.800l2 2 1.300-1.300L4.300 3zM12 4 9.900 6.100 12 8.200V4z"/></svg>';

const bgEl = document.getElementById('bg');
let lastArt = '';
function setBackdrop(url: string): void {
  if (!bgEl || url === lastArt) return;
  lastArt = url;
  if (url) {
    bgEl.style.setProperty('--art', `url("${url}")`);
    bgEl.classList.add('has-art');
  } else {
    bgEl.classList.remove('has-art');
  }
}

function fillSlider(el: HTMLInputElement): void {
  const max = Number(el.max) || 100;
  el.style.setProperty('--p', `${Math.min(100, (Number(el.value) / max) * 100)}%`);
}

const navControl = $<HTMLButtonElement>('nav-control');
const navPhone = $<HTMLButtonElement>('nav-phone');
const panelControl = $<HTMLElement>('panel-control');
const panelPhone = $<HTMLElement>('panel-phone');

const tabSelect = $<HTMLSelectElement>('tab-select');
const focusBtn = $<HTMLButtonElement>('focus-btn');
const noPlayer = $<HTMLDivElement>('no-player');
const playerCard = $<HTMLDivElement>('player-card');
const openYtm = $<HTMLButtonElement>('open-ytm');
const openYt = $<HTMLButtonElement>('open-yt');

const artwork = $<HTMLImageElement>('artwork');
const trackTitle = $<HTMLDivElement>('track-title');
const trackArtist = $<HTMLDivElement>('track-artist');
const likeBtn = $<HTMLButtonElement>('like-btn');
const dislikeBtn = $<HTMLButtonElement>('dislike-btn');

const seekSlider = $<HTMLInputElement>('seek-slider');
const timeCurrent = $<HTMLSpanElement>('time-current');
const timeDuration = $<HTMLSpanElement>('time-duration');

const prevBtn = $<HTMLButtonElement>('prev-btn');
const playBtn = $<HTMLButtonElement>('play-btn');
const nextBtn = $<HTMLButtonElement>('next-btn');
const shuffleBtn = $<HTMLButtonElement>('shuffle-btn');
const repeatBtn = $<HTMLButtonElement>('repeat-btn');

const muteBtn = $<HTMLButtonElement>('mute-btn');
const volumeSlider = $<HTMLInputElement>('volume-slider');
const volPct = $<HTMLSpanElement>('vol-pct');

const queueWrap = $<HTMLDivElement>('queue-wrap');
const queueList = $<HTMLDivElement>('queue-list');

const bridgeDot = $<HTMLSpanElement>('bridge-dot');
const bridgeStatus = $<HTMLSpanElement>('bridge-status');

const pairingLoading = $<HTMLDivElement>('pairing-loading');
const pairingOffline = $<HTMLDivElement>('pairing-offline');
const pairingReady = $<HTMLDivElement>('pairing-ready');
const retryPairing = $<HTMLButtonElement>('retry-pairing');
const qrContainer = $<HTMLDivElement>('qr-container');
const pinValue = $<HTMLElement>('pin-value');
const urlsList = $<HTMLDivElement>('urls-list');
const copyUrlBtn = $<HTMLButtonElement>('copy-url-btn');
const resetPinBtn = $<HTMLButtonElement>('reset-pin-btn');
const serverUrlInput = $<HTMLInputElement>('server-url-input');
const saveServerBtn = $<HTMLButtonElement>('save-server-btn');

const cloudSection = $<HTMLDivElement>('cloud-section');
const localSection = $<HTMLDivElement>('local-section');
const cloudIdle = $<HTMLDivElement>('cloud-idle');
const cloudCode = $<HTMLDivElement>('cloud-code');
const cloudQr = $<HTMLDivElement>('cloud-qr');
const cloudCodeValue = $<HTMLElement>('cloud-code-value');
const cloudExpiry = $<HTMLSpanElement>('cloud-expiry');
const cloudLink = $<HTMLDivElement>('cloud-link');
const cloudError = $<HTMLParagraphElement>('cloud-error');
const cloudStatus = $<HTMLDivElement>('cloud-status');
const genCodeBtn = $<HTMLButtonElement>('gen-code-btn');
const cloudCopyBtn = $<HTMLButtonElement>('cloud-copy-btn');
const cloudNewBtn = $<HTMLButtonElement>('cloud-new-btn');
const revokeBtn = $<HTMLButtonElement>('revoke-btn');

let connectionMode: 'cloud' | 'local' = 'cloud';
let cloudLinkUrl = '';
let codeExpiresAt = 0;

let currentSnapshot: HubSnapshot | null = null;
let commandErrorUntil = 0;
let currentServerUrl = 'http://127.0.0.1:4242';
let currentPrimaryUrl = '';
let isSeeking = false;
let isAdjustingVolume = false;

interface PairingResponse {
  pin: string;
  httpPort?: number;
  httpsPort?: number | null;
  primaryUrl: string;
  urls: Array<{ label: string; baseUrl: string; httpBaseUrl?: string; kind: string }>;
  qrSvg: string;
}

function switchTab(tab: 'control' | 'phone'): void {
  const isControl = tab === 'control';
  navControl.classList.toggle('active', isControl);
  navPhone.classList.toggle('active', !isControl);
  panelControl.classList.toggle('hidden', !isControl);
  panelPhone.classList.toggle('hidden', isControl);
  if (!isControl) {
    loadPhonePanel();
  }
}

async function loadPhonePanel(): Promise<void> {
  const cfg = (await chrome.runtime.sendMessage({ type: 'popup:getCloudConfig' })) as {
    mode: 'cloud' | 'local';
    relayUrl: string;
    remoteUrl: string;
    paired: boolean;
  };
  connectionMode = cfg.mode;
  cloudSection.classList.toggle('hidden', cfg.mode !== 'cloud');
  localSection.classList.toggle('hidden', cfg.mode !== 'local');
  if (cfg.mode === 'local') {
    loadPairingInfo();
  } else {
    refreshCloudStatus();
  }
}

async function refreshCloudStatus(): Promise<void> {
  const res = (await chrome.runtime.sendMessage({ type: 'popup:cloudStatus' })) as {
    status: RelayStatusResponse | null;
    paired: boolean;
  };
  const status = res.status;
  const hasDevices = !!status && status.deviceCount > 0;
  cloudStatus.classList.toggle('hidden', !status);
  revokeBtn.classList.toggle('hidden', !hasDevices);
  if (status) {
    cloudStatus.textContent = `Dispositivos emparejados: ${status.deviceCount} · conectados ahora: ${status.remoteCount}`;
  }
}

function showCloudError(message: string | null): void {
  cloudError.textContent = message ?? '';
  cloudError.classList.toggle('hidden', !message);
}

function updateExpiryLabel(): void {
  const left = Math.max(0, codeExpiresAt - Date.now());
  const mins = Math.floor(left / 60_000);
  const secs = Math.floor((left % 60_000) / 1000);
  cloudExpiry.textContent = left > 0 ? `${mins}:${String(secs).padStart(2, '0')}` : 'expirado';
}

async function generateCode(): Promise<void> {
  showCloudError(null);
  genCodeBtn.disabled = true;
  try {
    const res = (await chrome.runtime.sendMessage({ type: 'popup:cloudCode' })) as {
      ok: boolean;
      error?: string;
      code?: string;
      expiresAt?: number;
      remoteUrl?: string;
    };
    if (!res.ok || !res.code) {
      showCloudError(res.error ?? 'No se pudo generar el código. Revisa tu conexión a internet.');
      return;
    }
    const base = (res.remoteUrl ?? '').replace(/\/+$/, '');
    cloudLinkUrl = `${base}/?code=${encodeURIComponent(res.code)}`;
    codeExpiresAt = res.expiresAt ?? Date.now() + 300_000;
    cloudCodeValue.textContent = res.code;
    cloudLink.textContent = cloudLinkUrl;
    cloudQr.innerHTML = await QRCode.toString(cloudLinkUrl, {
      type: 'svg',
      margin: 1,
      width: 240,
      color: { dark: '#0f172a', light: '#ffffff' }
    });
    cloudIdle.classList.add('hidden');
    cloudCode.classList.remove('hidden');
    updateExpiryLabel();
  } catch {
    showCloudError('No se pudo contactar al relay.');
  } finally {
    genCodeBtn.disabled = false;
  }
}

function renderSnapshot(snapshot: HubSnapshot, serverConnected: boolean): void {
  currentSnapshot = snapshot;

  const showingCommandError = Date.now() < commandErrorUntil;
  bridgeDot.className = `dot ${showingCommandError || !serverConnected ? 'offline' : 'online'}`;
  const where = connectionMode === 'cloud' ? 'Relay en la nube' : 'Puente local';
  if (!showingCommandError) {
    bridgeStatus.textContent = serverConnected ? 'Conectado' : 'Sin conexión';
  }
  bridgeDot.parentElement?.setAttribute(
    'title',
    serverConnected
      ? `${where} conectado`
      : connectionMode === 'cloud'
        ? 'Relay no conectado: genera un código en Dispositivos'
        : 'Puente local desconectado (solo control en Chrome)'
  );

  tabSelect.innerHTML = '';
  if (snapshot.tabs.length === 0) {
    const opt = document.createElement('option');
    opt.textContent = 'Sin pestañas abiertas';
    tabSelect.appendChild(opt);
    tabSelect.disabled = true;
    focusBtn.disabled = true;
  } else {
    tabSelect.disabled = false;
    focusBtn.disabled = false;
    for (const tab of snapshot.tabs) {
      const opt = document.createElement('option');
      opt.value = String(tab.tabId);
      const prefix = tab.site === 'ytmusic' ? 'YT Music ·' : 'YouTube ·';
      const stateIcon = tab.isPlaying ? '▶ ' : '';
      opt.textContent = `${stateIcon}${prefix} ${tab.title}`;
      if (tab.tabId === snapshot.activeTabId) opt.selected = true;
      tabSelect.appendChild(opt);
    }
  }

  const player = snapshot.player;
  if (!player) {
    noPlayer.classList.remove('hidden');
    playerCard.classList.add('hidden');
    return;
  }

  noPlayer.classList.add('hidden');
  playerCard.classList.remove('hidden');

  artwork.src = player.thumbnail || 'icons/icon128.png';
  trackTitle.textContent = player.title || 'Sin título';
  trackArtist.textContent = player.artist || (player.site === 'ytmusic' ? 'YouTube Music' : 'YouTube');
  playBtn.innerHTML = player.isPlaying ? ICON_PAUSE : ICON_PLAY;
  playerCard.classList.toggle('paused', !player.isPlaying);
  shuffleBtn.classList.toggle('active', Boolean(player.shuffleActive));
  repeatBtn.classList.toggle('active', Boolean(player.repeatActive));
  shuffleBtn.setAttribute('aria-pressed', String(Boolean(player.shuffleActive)));
  repeatBtn.setAttribute('aria-pressed', String(Boolean(player.repeatActive)));
  setBackdrop(player.thumbnail || '');

  likeBtn.classList.toggle('active', player.likeState === 'like');
  dislikeBtn.classList.toggle('active', player.likeState === 'dislike');

  if (!isSeeking) {
    const duration = Math.max(0, player.duration || 0);
    const current = Math.min(duration || player.currentTime, Math.max(0, player.currentTime));
    seekSlider.max = String(Math.max(1, Math.floor(duration)));
    seekSlider.value = String(Math.floor(current));
    timeCurrent.textContent = formatTime(current);
    timeDuration.textContent = formatTime(duration);
    fillSlider(seekSlider);
  }

  if (!isAdjustingVolume) {
    const pct = Math.round((player.muted ? 0 : player.volume) * 100);
    volumeSlider.value = String(pct);
    volPct.textContent = `${pct}%`;
    fillSlider(volumeSlider);
  }
  muteBtn.innerHTML = player.muted || player.volume === 0 ? ICON_MUTE : ICON_VOL;

  if (player.queue.length > 0) {
    queueWrap.classList.remove('hidden');
    queueList.innerHTML = '';
    for (const item of player.queue.slice(0, 15)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `queue-item ${item.isCurrent ? 'active' : ''}`;
      const num = document.createElement('span');
      num.className = 'q-num';
      num.textContent = item.isCurrent ? '▶' : String(item.index + 1);
      const text = document.createElement('span');
      text.className = 'q-text';
      const qt = document.createElement('span');
      qt.className = 'q-title';
      qt.textContent = item.title;
      text.appendChild(qt);
      if (item.artist) {
        const qa = document.createElement('span');
        qa.className = 'q-artist';
        qa.textContent = item.artist;
        text.appendChild(qa);
      }
      btn.append(num, text);
      btn.addEventListener('click', () => sendCommand('playQueueIndex', item.index));
      queueList.appendChild(btn);
    }
  } else {
    queueWrap.classList.add('hidden');
  }
}

async function refreshSnapshot(): Promise<void> {
  try {
    const res = (await chrome.runtime.sendMessage({ type: 'popup:getSnapshot' })) as {
      snapshot: HubSnapshot;
      serverConnected: boolean;
      serverUrl: string;
      mode?: 'cloud' | 'local';
      paired?: boolean;
    };
    connectionMode = res.mode ?? connectionMode;
    currentServerUrl = res.serverUrl;
    if (document.activeElement !== serverUrlInput) {
      serverUrlInput.value = res.serverUrl;
    }
    renderSnapshot(res.snapshot, res.serverConnected);
  } catch {
    // ignore
  }
}

async function sendCommand(action: CommandAction, value?: number, tabId?: number): Promise<void> {
  let res: { snapshot?: HubSnapshot; result?: { ok: boolean; error?: string } } | undefined;
  try {
    res = (await chrome.runtime.sendMessage({
      type: 'popup:command',
      command: {
        type: 'command',
        action,
        value,
        tabId: tabId ?? currentSnapshot?.activeTabId ?? undefined
      }
    })) as { snapshot?: HubSnapshot; result?: { ok: boolean; error?: string } };
  } catch (err) {
    res = { result: { ok: false, error: err instanceof Error ? err.message : String(err) } };
  }

  if (res?.snapshot) {
    renderSnapshot(res.snapshot, res.snapshot.extensionConnected);
  }
  if (res?.result?.ok) commandErrorUntil = 0;
  if (res?.result && !res.result.ok && res.result.error) {
    // Was silently swallowed: a dead tab looked like a dead button. Kept for
    // 4s so the 1s snapshot refresh doesn't overwrite it instantly.
    commandErrorUntil = Date.now() + 4000;
    bridgeStatus.textContent = `Error: ${res.result.error}`;
    bridgeDot.className = 'dot offline';
  }
}

function renderPairingData(data: PairingResponse): void {
  currentPrimaryUrl = data.primaryUrl;
  qrContainer.innerHTML = data.qrSvg;
  pinValue.textContent = data.pin;
  urlsList.innerHTML = '';
  for (const item of data.urls) {
    const row = document.createElement('div');
    row.className = 'url-row';
    const label = document.createElement('span');
    label.textContent = item.label;
    const link = document.createElement('span');
    link.textContent = item.baseUrl;
    row.append(label, link);
    urlsList.appendChild(row);
    if (item.httpBaseUrl && item.kind !== 'local') {
      const caRow = document.createElement('div');
      caRow.className = 'url-row';
      const caLabel = document.createElement('span');
      caLabel.textContent = 'Certificado iPhone (1a vez)';
      const caLink = document.createElement('span');
      caLink.textContent = `${item.httpBaseUrl}/ca.crt`;
      caRow.append(caLabel, caLink);
      urlsList.appendChild(caRow);
    }
  }
}

async function loadPairingInfo(): Promise<void> {
  pairingLoading.classList.remove('hidden');
  pairingOffline.classList.add('hidden');
  pairingReady.classList.add('hidden');

  try {
    const res = await fetch(`${currentServerUrl}/api/pairing`);
    if (!res.ok) throw new Error('Pairing unavailable');
    const data = (await res.json()) as PairingResponse;
    renderPairingData(data);
    pairingLoading.classList.add('hidden');
    pairingReady.classList.remove('hidden');
  } catch {
    pairingLoading.classList.add('hidden');
    pairingOffline.classList.remove('hidden');
  }
}

navControl.addEventListener('click', () => switchTab('control'));
navPhone.addEventListener('click', () => switchTab('phone'));

tabSelect.addEventListener('change', () => {
  const selectedId = Number(tabSelect.value);
  if (Number.isFinite(selectedId)) {
    sendCommand('selectTab', undefined, selectedId);
  }
});

focusBtn.addEventListener('click', () => sendCommand('focusTab'));
openYtm.addEventListener('click', () => chrome.tabs.create({ url: 'https://music.youtube.com' }));
openYt.addEventListener('click', () => chrome.tabs.create({ url: 'https://www.youtube.com' }));

playBtn.addEventListener('click', () => sendCommand('toggle'));
prevBtn.addEventListener('click', () => sendCommand('previous'));
nextBtn.addEventListener('click', () => sendCommand('next'));
shuffleBtn.addEventListener('click', () => {
  shuffleBtn.classList.toggle('active');
  shuffleBtn.setAttribute('aria-pressed', String(shuffleBtn.classList.contains('active')));
  sendCommand('toggleShuffle');
});
repeatBtn.addEventListener('click', () => {
  repeatBtn.classList.toggle('active');
  repeatBtn.setAttribute('aria-pressed', String(repeatBtn.classList.contains('active')));
  sendCommand('toggleRepeat');
});
likeBtn.addEventListener('click', () => sendCommand('like'));
dislikeBtn.addEventListener('click', () => sendCommand('dislike'));
muteBtn.addEventListener('click', () => sendCommand('toggleMute'));

seekSlider.addEventListener('input', () => {
  isSeeking = true;
  timeCurrent.textContent = formatTime(Number(seekSlider.value));
  fillSlider(seekSlider);
});
seekSlider.addEventListener('change', () => {
  isSeeking = false;
  sendCommand('seek', Number(seekSlider.value));
});

volumeSlider.addEventListener('input', () => {
  isAdjustingVolume = true;
  const pct = Number(volumeSlider.value);
  volPct.textContent = `${pct}%`;
  fillSlider(volumeSlider);
  sendCommand('setVolume', pct / 100);
});
volumeSlider.addEventListener('change', () => {
  isAdjustingVolume = false;
  sendCommand('setVolume', Number(volumeSlider.value) / 100);
});

retryPairing.addEventListener('click', () => loadPairingInfo());
copyUrlBtn.addEventListener('click', async () => {
  if (!currentPrimaryUrl) return;
  await navigator.clipboard.writeText(currentPrimaryUrl);
  copyUrlBtn.textContent = '¡Copiado!';
  setTimeout(() => {
    copyUrlBtn.textContent = 'Copiar enlace';
  }, 1500);
});

resetPinBtn.addEventListener('click', async () => {
  try {
    const res = await fetch(`${currentServerUrl}/api/pairing/reset`, { method: 'POST' });
    if (!res.ok) return;
    const data = (await res.json()) as PairingResponse;
    renderPairingData(data);
  } catch {
    loadPairingInfo();
  }
});

saveServerBtn.addEventListener('click', async () => {
  const nextUrl = serverUrlInput.value.trim();
  const res = (await chrome.runtime.sendMessage({
    type: 'popup:setServerUrl',
    serverUrl: nextUrl
  })) as { serverUrl: string };
  currentServerUrl = res.serverUrl;
  loadPairingInfo();
});

genCodeBtn.addEventListener('click', generateCode);
cloudNewBtn.addEventListener('click', generateCode);
cloudCopyBtn.addEventListener('click', async () => {
  if (!cloudLinkUrl) return;
  await navigator.clipboard.writeText(cloudLinkUrl);
  cloudCopyBtn.textContent = '¡Copiado!';
  setTimeout(() => {
    cloudCopyBtn.textContent = 'Copiar enlace';
  }, 1500);
});
revokeBtn.addEventListener('click', async () => {
  if (!confirm('¿Desvincular todos los teléfonos y navegadores emparejados?')) return;
  await chrome.runtime.sendMessage({ type: 'popup:cloudRevoke' });
  cloudCode.classList.add('hidden');
  cloudIdle.classList.remove('hidden');
  refreshCloudStatus();
});

refreshSnapshot();
window.setInterval(refreshSnapshot, 1000);
window.setInterval(() => {
  if (!panelPhone.classList.contains('hidden') && connectionMode === 'cloud') refreshCloudStatus();
}, 3000);
window.setInterval(() => {
  if (!cloudCode.classList.contains('hidden')) updateExpiryLabel();
}, 1000);
