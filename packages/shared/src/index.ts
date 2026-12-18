export type SiteKind = 'ytmusic' | 'youtube';

export type LikeState = 'like' | 'dislike' | 'none';

export interface QueueItem {
  index: number;
  title: string;
  artist: string;
  duration?: string;
  thumbnail?: string;
  isCurrent: boolean;
}

export interface PlayerState {
  tabId: number;
  site: SiteKind;
  isPwa?: boolean;
  title: string;
  artist: string;
  album?: string;
  thumbnail?: string;
  url: string;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  volume: number; // 0..1
  muted: boolean;
  likeState: LikeState;
  shuffleActive?: boolean;
  repeatActive?: boolean;
  queue: QueueItem[];
  updatedAt: number;
}

export interface TabSummary {
  tabId: number;
  site: SiteKind;
  isPwa?: boolean;
  title: string;
  artist: string;
  isPlaying: boolean;
  thumbnail?: string;
  url: string;
}

export interface HubSnapshot {
  extensionConnected: boolean;
  activeTabId: number | null;
  tabs: TabSummary[];
  player: PlayerState | null;
  serverTime: number;
}

export type CommandAction =
  | 'play'
  | 'pause'
  | 'toggle'
  | 'next'
  | 'previous'
  | 'seek'
  | 'setVolume'
  | 'toggleMute'
  | 'like'
  | 'dislike'
  | 'toggleShuffle'
  | 'toggleRepeat'
  | 'selectTab'
  | 'playQueueIndex'
  | 'focusTab'
  | 'navigate';

export interface RemoteCommand {
  type: 'command';
  id?: string;
  tabId?: number;
  action: CommandAction;
  value?: number;
  url?: string;
}

export type ExtensionSnapshotPayload = Omit<HubSnapshot, 'extensionConnected' | 'serverTime'>;

export type ExtensionToServerMessage =
  | { type: 'ext:state'; snapshot: ExtensionSnapshotPayload }
  | { type: 'ext:pong'; ts: number }
  | { type: 'ext:commandResult'; id?: string; ok: boolean; error?: string };

export type ServerToExtensionMessage =
  | { type: 'srv:command'; command: RemoteCommand }
  | { type: 'srv:ping'; ts: number }
  | { type: 'srv:requestState' };

export type ServerToRemoteMessage =
  | { type: 'remote:snapshot'; snapshot: HubSnapshot }
  | { type: 'remote:pong'; ts: number }
  | { type: 'remote:error'; message: string };

export type RemoteToServerMessage =
  | RemoteCommand
  | { type: 'remote:ping'; ts: number }
  | { type: 'remote:requestSnapshot' };

export const DEFAULT_SERVER_PORT = 4242;

export function emptySnapshot(extensionConnected = false): HubSnapshot {
  return {
    extensionConnected,
    activeTabId: null,
    tabs: [],
    player: null,
    serverTime: Date.now()
  };
}

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

// ---------------------------------------------------------------------------
// Cloud relay (Cloudflare Worker + Durable Object) protocol
// ---------------------------------------------------------------------------

/** Unambiguous alphabet (no 0/O/1/I/L) used for room ids and pairing codes. */
export const RELAY_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const RELAY_ROOM_ID_LENGTH = 4;
export const RELAY_SECRET_LENGTH = 4;
export const RELAY_CODE_TTL_MS = 5 * 60_000;
export const RELAY_MAX_CODE_ATTEMPTS = 5;
/** Plain-text keepalive: the relay answers 'pong' without waking the Durable Object. */
export const RELAY_PING = 'ping';
export const RELAY_PONG = 'pong';
export const RELAY_REVOKED_CLOSE_CODE = 4001;

/** Normalizes user input like "abcd-efgh" into "ABCDEFGH". */
export function normalizePairingCode(input: string): string {
  return input.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function isValidPairingCode(normalized: string): boolean {
  if (normalized.length !== RELAY_ROOM_ID_LENGTH + RELAY_SECRET_LENGTH) return false;
  for (const ch of normalized) {
    if (!RELAY_CODE_ALPHABET.includes(ch)) return false;
  }
  return true;
}

export function formatPairingCode(normalized: string): string {
  return `${normalized.slice(0, RELAY_ROOM_ID_LENGTH)}-${normalized.slice(RELAY_ROOM_ID_LENGTH)}`;
}

export interface RelayCreateRoomResponse {
  roomId: string;
  extToken: string;
}

export interface RelayCodeResponse {
  /** Formatted as XXXX-XXXX. */
  code: string;
  expiresAt: number;
}

export interface RelayPairResponse {
  roomId: string;
  token: string;
}

export interface RelayStatusResponse {
  extensionConnected: boolean;
  remoteCount: number;
  deviceCount: number;
}
