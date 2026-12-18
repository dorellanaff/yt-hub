import { DurableObject } from 'cloudflare:workers';
import {
  emptySnapshot,
  RELAY_CODE_TTL_MS,
  RELAY_MAX_CODE_ATTEMPTS,
  RELAY_PING,
  RELAY_PONG,
  RELAY_REVOKED_CLOSE_CODE,
  RELAY_SECRET_LENGTH,
  type ExtensionToServerMessage,
  type HubSnapshot,
  type RelayCodeResponse,
  type RelayStatusResponse,
  type RemoteToServerMessage,
  type ServerToExtensionMessage,
  type ServerToRemoteMessage
} from '@yt-hub/shared';
import { bearer, json, randomCode, randomToken, safeEqualHex, sha256Hex } from './util.js';

interface RoomMeta {
  extTokenHash: string;
  createdAt: number;
}

interface PendingCode {
  secretHash: string;
  expiresAt: number;
  attempts: number;
}

type DeviceMap = Record<string, { hash: string; createdAt: number }>;

interface SocketAttachment {
  deviceId?: string;
}

const MAX_DEVICES = 10;
const MAX_MESSAGE_BYTES = 256 * 1024;

/**
 * One Durable Object per room (= one extension + its paired phones/browsers).
 * Uses the WebSocket Hibernation API: the object sleeps between messages so idle
 * connections cost nothing. The latest snapshot lives in memory only; after a
 * hibernation wake-up it is re-requested from the extension.
 */
export class RoomDO extends DurableObject {
  private snapshot: HubSnapshot | null = null;

  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env as never);
    // Keepalive ping/pong answered by the runtime without waking the object.
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(RELAY_PING, RELAY_PONG));
  }

  // ------------------------------------------------------------------ HTTP

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    switch (url.pathname) {
      case '/init':
        return this.handleInit();
      case '/code':
        return this.handleCode(request);
      case '/pair':
        return this.handlePair(request);
      case '/session':
        return this.handleSession(request);
      case '/status':
        return this.handleStatus(request);
      case '/revoke':
        return this.handleRevoke(request);
      case '/ws':
        return this.handleWebSocket(request, url);
      default:
        return json({ error: 'Not found' }, 404);
    }
  }

  private async getMeta(): Promise<RoomMeta | undefined> {
    return this.ctx.storage.get<RoomMeta>('meta');
  }

  private async isExtensionAuthorized(token: string | null): Promise<boolean> {
    if (!token) return false;
    const meta = await this.getMeta();
    if (!meta) return false;
    return safeEqualHex(await sha256Hex(token), meta.extTokenHash);
  }

  private async findDevice(token: string | null): Promise<string | null> {
    if (!token) return null;
    const devices = (await this.ctx.storage.get<DeviceMap>('devices')) ?? {};
    const hash = await sha256Hex(token);
    for (const [deviceId, device] of Object.entries(devices)) {
      if (safeEqualHex(hash, device.hash)) return deviceId;
    }
    return null;
  }

  private async handleInit(): Promise<Response> {
    if (await this.getMeta()) return json({ error: 'Room exists' }, 409);
    const extToken = randomToken();
    await this.ctx.storage.put<RoomMeta>('meta', {
      extTokenHash: await sha256Hex(extToken),
      createdAt: Date.now()
    });
    return json({ extToken });
  }

  private async handleCode(request: Request): Promise<Response> {
    if (!(await this.isExtensionAuthorized(bearer(request)))) return json({ error: 'Unauthorized' }, 401);
    const secret = randomCode(RELAY_SECRET_LENGTH);
    const expiresAt = Date.now() + RELAY_CODE_TTL_MS;
    await this.ctx.storage.put<PendingCode>('code', {
      secretHash: await sha256Hex(secret),
      expiresAt,
      attempts: 0
    });
    // Room id is the first part of the code; the Worker prepends it before returning.
    const body: RelayCodeResponse = { code: secret, expiresAt };
    return json(body);
  }

  private async handlePair(request: Request): Promise<Response> {
    const body = (await request.json().catch(() => ({}))) as { secret?: unknown };
    const secret = typeof body.secret === 'string' ? body.secret : '';
    const pending = await this.ctx.storage.get<PendingCode>('code');
    if (!pending || pending.expiresAt < Date.now()) {
      await this.ctx.storage.delete('code');
      return json({ error: 'Código inválido o expirado' }, 401);
    }

    if (!safeEqualHex(await sha256Hex(secret), pending.secretHash)) {
      pending.attempts += 1;
      if (pending.attempts >= RELAY_MAX_CODE_ATTEMPTS) {
        await this.ctx.storage.delete('code'); // burn code after too many failures
      } else {
        await this.ctx.storage.put('code', pending);
      }
      return json({ error: 'Código inválido o expirado' }, 401);
    }

    // One-time use.
    await this.ctx.storage.delete('code');

    const devices = (await this.ctx.storage.get<DeviceMap>('devices')) ?? {};
    const sorted = Object.entries(devices).sort((a, b) => a[1].createdAt - b[1].createdAt);
    while (sorted.length >= MAX_DEVICES) {
      const [oldestId] = sorted.shift()!;
      delete devices[oldestId];
      this.closeDevice(oldestId);
    }

    const token = randomToken();
    const deviceId = randomToken(8);
    devices[deviceId] = { hash: await sha256Hex(token), createdAt: Date.now() };
    await this.ctx.storage.put('devices', devices);

    if (this.hasExtension()) this.sendToExtension({ type: 'srv:requestState' });
    return json({ token });
  }

  private async handleSession(request: Request): Promise<Response> {
    const deviceId = await this.findDevice(bearer(request));
    return deviceId ? json({ ok: true }) : json({ ok: false }, 401);
  }

  private async handleStatus(request: Request): Promise<Response> {
    if (!(await this.isExtensionAuthorized(bearer(request)))) return json({ error: 'Unauthorized' }, 401);
    const devices = (await this.ctx.storage.get<DeviceMap>('devices')) ?? {};
    const body: RelayStatusResponse = {
      extensionConnected: this.hasExtension(),
      remoteCount: this.ctx.getWebSockets('remote').length,
      deviceCount: Object.keys(devices).length
    };
    return json(body);
  }

  private async handleRevoke(request: Request): Promise<Response> {
    if (!(await this.isExtensionAuthorized(bearer(request)))) return json({ error: 'Unauthorized' }, 401);
    await this.ctx.storage.delete('devices');
    await this.ctx.storage.delete('code');
    for (const ws of this.ctx.getWebSockets('remote')) {
      try {
        ws.close(RELAY_REVOKED_CLOSE_CODE, 'Pairing revoked');
      } catch {
        // already closed
      }
    }
    return json({ ok: true });
  }

  private async handleWebSocket(request: Request, url: URL): Promise<Response> {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return json({ error: 'Expected WebSocket upgrade' }, 426);
    }
    const role = url.searchParams.get('role');
    const token = url.searchParams.get('token');

    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];

    if (role === 'extension') {
      if (!(await this.isExtensionAuthorized(token))) return json({ error: 'Unauthorized' }, 401);
      // Only one extension at a time: the newest connection wins.
      for (const old of this.ctx.getWebSockets('extension')) {
        try {
          old.close(1000, 'Replaced by new extension connection');
        } catch {
          // ignore
        }
      }
      this.ctx.acceptWebSocket(server, ['extension']);
      server.serializeAttachment({} satisfies SocketAttachment);
      this.snapshot = null;
      this.sendTo(server, { type: 'srv:requestState' });
      this.broadcastSnapshot(emptySnapshot(true));
    } else if (role === 'remote') {
      const deviceId = await this.findDevice(token);
      if (!deviceId) return json({ error: 'Unauthorized' }, 401);
      this.ctx.acceptWebSocket(server, ['remote']);
      server.serializeAttachment({ deviceId } satisfies SocketAttachment);
      this.sendTo(server, { type: 'remote:snapshot', snapshot: this.currentSnapshot() });
      if (!this.snapshot && this.hasExtension()) this.sendToExtension({ type: 'srv:requestState' });
    } else {
      return json({ error: 'Bad role' }, 400);
    }

    return new Response(null, { status: 101, webSocket: client });
  }

  // ------------------------------------------------------------ WebSockets

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    if (typeof raw !== 'string' || raw.length > MAX_MESSAGE_BYTES) return;
    const tags = this.ctx.getTags(ws);

    let msg: unknown;
    try {
      msg = JSON.parse(raw);
    } catch {
      if (tags.includes('remote')) this.sendTo(ws, { type: 'remote:error', message: 'Invalid JSON message' });
      return;
    }

    if (tags.includes('extension')) {
      this.handleExtensionMessage(msg as ExtensionToServerMessage);
    } else if (tags.includes('remote')) {
      this.handleRemoteMessage(ws, msg as RemoteToServerMessage);
    }
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    this.onSocketGone(ws);
    try {
      ws.close(code, reason);
    } catch {
      // already closed
    }
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    this.onSocketGone(ws);
  }

  private onSocketGone(ws: WebSocket): void {
    if (!this.ctx.getTags(ws).includes('extension')) return;
    const stillConnected = this.ctx
      .getWebSockets('extension')
      .some((other) => other !== ws && other.readyState === WebSocket.READY_STATE_OPEN);
    if (!stillConnected) {
      this.snapshot = null;
      this.broadcastSnapshot(emptySnapshot(false));
    }
  }

  // -------------------------------------------------------------- Messages

  private handleExtensionMessage(msg: ExtensionToServerMessage): void {
    if (msg?.type === 'ext:state') {
      this.snapshot = { ...msg.snapshot, extensionConnected: true, serverTime: Date.now() };
      this.broadcastSnapshot(this.snapshot);
    } else if (msg?.type === 'ext:searchResults' && msg.payload) {
      const payload = JSON.stringify({ type: 'remote:searchResults', payload: msg.payload } satisfies ServerToRemoteMessage);
      for (const remote of this.ctx.getWebSockets('remote')) {
        try {
          remote.send(payload);
        } catch {
          // socket closing
        }
      }
    } else if (msg?.type === 'ext:commandResult' && !msg.ok && msg.error) {
      for (const remote of this.ctx.getWebSockets('remote')) {
        this.sendTo(remote, { type: 'remote:error', message: msg.error });
      }
    }
  }

  private handleRemoteMessage(ws: WebSocket, msg: RemoteToServerMessage): void {
    if (msg?.type === 'remote:ping') {
      this.sendTo(ws, { type: 'remote:pong', ts: msg.ts });
    } else if (msg?.type === 'remote:requestSnapshot') {
      this.sendTo(ws, { type: 'remote:snapshot', snapshot: this.currentSnapshot() });
      if (!this.snapshot && this.hasExtension()) this.sendToExtension({ type: 'srv:requestState' });
    } else if (msg?.type === 'command') {
      if (!this.hasExtension()) {
        this.sendTo(ws, { type: 'remote:error', message: 'La extensión no está conectada' });
        return;
      }
      this.sendToExtension({ type: 'srv:command', command: msg });
    }
  }

  // --------------------------------------------------------------- Helpers

  private currentSnapshot(): HubSnapshot {
    return this.snapshot ?? emptySnapshot(this.hasExtension());
  }

  private hasExtension(): boolean {
    return this.ctx.getWebSockets('extension').some((ws) => ws.readyState === WebSocket.READY_STATE_OPEN);
  }

  private closeDevice(deviceId: string): void {
    for (const ws of this.ctx.getWebSockets('remote')) {
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      if (att?.deviceId === deviceId) {
        try {
          ws.close(RELAY_REVOKED_CLOSE_CODE, 'Pairing revoked');
        } catch {
          // ignore
        }
      }
    }
  }

  private sendTo(ws: WebSocket, msg: ServerToRemoteMessage | ServerToExtensionMessage): void {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      // socket closing
    }
  }

  private sendToExtension(msg: ServerToExtensionMessage): void {
    for (const ws of this.ctx.getWebSockets('extension')) this.sendTo(ws, msg);
  }

  private broadcastSnapshot(snapshot: HubSnapshot): void {
    const payload = JSON.stringify({ type: 'remote:snapshot', snapshot } satisfies ServerToRemoteMessage);
    for (const ws of this.ctx.getWebSockets('remote')) {
      try {
        ws.send(payload);
      } catch {
        // socket closing
      }
    }
  }
}
