import { formatTime, type CommandAction, type HubSnapshot, type RelayStatusResponse } from '@yt-hub/shared';
import QRCode from 'qrcode';

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
};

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
const modeSelect = $<HTMLSelectElement>('mode-select');
const relayUrlInput = $<HTMLInputElement>('relay-url-input');
const remoteUrlInput = $<HTMLInputElement>('remote-url-input');
const saveCloudBtn = $<HTMLButtonElement>('save-cloud-btn');

let connectionMode: 'cloud' | 'local' = 'cloud';
let cloudLinkUrl = '';
let codeExpiresAt = 0;

let currentSnapshot: HubSnapshot | null = null;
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
  modeSelect.value = cfg.mode;
  if (document.activeElement !== relayUrlInput) relayUrlInput.value = cfg.relayUrl;
  if (document.activeElement !== remoteUrlInput) remoteUrlInput.value = cfg.remoteUrl;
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
      showCloudError(res.error ?? 'No se pudo generar el código. Revisa la URL del relay en Avanzado.');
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

  bridgeDot.className = `dot ${serverConnected ? 'online' : 'offline'}`;
  const where = connectionMode === 'cloud' ? 'Relay en la nube' : 'Puente local';
  bridgeStatus.textContent = serverConnected
    ? `${where} conectado (listo para emparejar)`
    : connectionMode === 'cloud'
      ? 'Relay no conectado (genera un código en la pestaña Remoto)'
      : 'Puente local desconectado (solo control en Chrome)';

  tabSelect.innerHTML = '';
  if (snapshot.tabs.length === 0) {
    const opt = document.createElement('option');
    opt.textContent = 'Sin pestañas de YouTube abiertas';
    tabSelect.appendChild(opt);
    tabSelect.disabled = true;
    focusBtn.disabled = true;
  } else {
    tabSelect.disabled = false;
    focusBtn.disabled = false;
    for (const tab of snapshot.tabs) {
      const opt = document.createElement('option');
      opt.value = String(tab.tabId);
      const prefix = tab.site === 'ytmusic' ? '[YT Music]' : '[YouTube]';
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
  playBtn.textContent = player.isPlaying ? '❚❚' : '▶';

  likeBtn.classList.toggle('active', player.likeState === 'like');
  dislikeBtn.classList.toggle('active', player.likeState === 'dislike');

  if (!isSeeking) {
    const duration = Math.max(0, player.duration || 0);
    const current = Math.min(duration || player.currentTime, Math.max(0, player.currentTime));
    seekSlider.max = String(Math.max(1, Math.floor(duration)));
    seekSlider.value = String(Math.floor(current));
    timeCurrent.textContent = formatTime(current);
    timeDuration.textContent = formatTime(duration);
  }

  if (!isAdjustingVolume) {
    const pct = Math.round((player.muted ? 0 : player.volume) * 100);
    volumeSlider.value = String(pct);
    volPct.textContent = `${pct}%`;
  }
  muteBtn.textContent = player.muted || player.volume === 0 ? '🔇' : '🔊';

  if (player.queue.length > 0) {
    queueWrap.classList.remove('hidden');
    queueList.innerHTML = '';
    for (const item of player.queue.slice(0, 15)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `queue-item ${item.isCurrent ? 'active' : ''}`;
      btn.textContent = `${item.isCurrent ? '▶ ' : ''}${item.title}${item.artist ? ` · ${item.artist}` : ''}`;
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
  const res = (await chrome.runtime.sendMessage({
    type: 'popup:command',
    command: {
      type: 'command',
      action,
      value,
      tabId: tabId ?? currentSnapshot?.activeTabId ?? undefined
    }
  })) as { snapshot?: HubSnapshot };

  if (res?.snapshot) {
    renderSnapshot(res.snapshot, res.snapshot.extensionConnected);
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
likeBtn.addEventListener('click', () => sendCommand('like'));
dislikeBtn.addEventListener('click', () => sendCommand('dislike'));
muteBtn.addEventListener('click', () => sendCommand('toggleMute'));

seekSlider.addEventListener('input', () => {
  isSeeking = true;
  timeCurrent.textContent = formatTime(Number(seekSlider.value));
});
seekSlider.addEventListener('change', () => {
  isSeeking = false;
  sendCommand('seek', Number(seekSlider.value));
});

volumeSlider.addEventListener('input', () => {
  isAdjustingVolume = true;
  const pct = Number(volumeSlider.value);
  volPct.textContent = `${pct}%`;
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
saveCloudBtn.addEventListener('click', async () => {
  await chrome.runtime.sendMessage({
    type: 'popup:setCloudConfig',
    config: { mode: modeSelect.value, relayUrl: relayUrlInput.value, remoteUrl: remoteUrlInput.value }
  });
  cloudCode.classList.add('hidden');
  cloudIdle.classList.remove('hidden');
  loadPhonePanel();
});

refreshSnapshot();
window.setInterval(refreshSnapshot, 1000);
window.setInterval(() => {
  if (!panelPhone.classList.contains('hidden') && connectionMode === 'cloud') refreshCloudStatus();
}, 3000);
window.setInterval(() => {
  if (!cloudCode.classList.contains('hidden')) updateExpiryLabel();
}, 1000);
