import {
  emptySnapshot,
  type ExtensionToServerMessage,
  type HubSnapshot,
  type RemoteCommand,
  type RemoteToServerMessage,
  type ServerToExtensionMessage,
  type ServerToRemoteMessage
} from '@yt-hub/shared';
import WebSocket from 'ws';

export class HubState {
  private extensionSocket: WebSocket | null = null;
  private remoteSockets: Set<WebSocket> = new Set();
  private snapshot: HubSnapshot = emptySnapshot(false);
  private heartbeatTimer: NodeJS.Timeout | null = null;

  getSnapshot(): HubSnapshot {
    return this.snapshot;
  }

  getStats(): { extensionConnected: boolean; remoteCount: number } {
    return {
      extensionConnected: this.extensionSocket?.readyState === WebSocket.OPEN,
      remoteCount: this.remoteSockets.size
    };
  }

  attachExtension(ws: WebSocket): void {
    if (this.extensionSocket && this.extensionSocket !== ws) {
      try {
        this.extensionSocket.close(1000, 'Replaced by new extension connection');
      } catch {
        // ignore
      }
    }
    this.extensionSocket = ws;
    this.snapshot = {
      ...this.snapshot,
      extensionConnected: true,
      serverTime: Date.now()
    };
    this.broadcastSnapshot();
    this.sendToExtension({ type: 'srv:requestState' });
    this.startHeartbeat();

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as ExtensionToServerMessage;
        this.handleExtensionMessage(msg);
      } catch {
        // Ignore malformed JSON
      }
    });

    ws.on('close', () => {
      if (this.extensionSocket === ws) {
        this.extensionSocket = null;
        this.stopHeartbeat();
        this.snapshot = emptySnapshot(false);
        this.broadcastSnapshot();
      }
    });
  }

  attachRemote(ws: WebSocket): void {
    this.remoteSockets.add(ws);
    this.sendToRemote(ws, { type: 'remote:snapshot', snapshot: this.snapshot });

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as RemoteToServerMessage;
        this.handleRemoteMessage(ws, msg);
      } catch {
        this.sendToRemote(ws, { type: 'remote:error', message: 'Invalid JSON message' });
      }
    });

    ws.on('close', () => {
      this.remoteSockets.delete(ws);
    });
  }

  disconnectAllRemotes(reason = 'Pairing reset'): void {
    for (const ws of this.remoteSockets) {
      try {
        ws.close(4001, reason);
      } catch {
        // ignore
      }
    }
    this.remoteSockets.clear();
  }

  destroy(): void {
    this.stopHeartbeat();
    this.disconnectAllRemotes('Server shutting down');
    if (this.extensionSocket) {
      try {
        this.extensionSocket.close(1001, 'Server shutting down');
      } catch {
        // ignore
      }
      this.extensionSocket = null;
    }
  }

  private handleExtensionMessage(msg: ExtensionToServerMessage): void {
    if (msg.type === 'ext:state') {
      this.snapshot = {
        ...msg.snapshot,
        extensionConnected: true,
        serverTime: Date.now()
      };
      this.broadcastSnapshot();
    } else if (msg.type === 'ext:commandResult' && !msg.ok && msg.error) {
      for (const remote of this.remoteSockets) {
        this.sendToRemote(remote, { type: 'remote:error', message: msg.error });
      }
    }
  }

  private handleRemoteMessage(ws: WebSocket, msg: RemoteToServerMessage): void {
    if (msg.type === 'remote:ping') {
      this.sendToRemote(ws, { type: 'remote:pong', ts: msg.ts });
      return;
    }
    if (msg.type === 'remote:requestSnapshot') {
      this.sendToRemote(ws, { type: 'remote:snapshot', snapshot: this.snapshot });
      return;
    }
    if (msg.type === 'command') {
      this.forwardCommand(ws, msg);
    }
  }

  private forwardCommand(originRemote: WebSocket, command: RemoteCommand): void {
    if (!this.extensionSocket || this.extensionSocket.readyState !== WebSocket.OPEN) {
      this.sendToRemote(originRemote, {
        type: 'remote:error',
        message: 'Chrome extension is not connected'
      });
      return;
    }
    this.sendToExtension({ type: 'srv:command', command });
  }

  private sendToExtension(msg: ServerToExtensionMessage): void {
    if (this.extensionSocket?.readyState === WebSocket.OPEN) {
      this.extensionSocket.send(JSON.stringify(msg));
    }
  }

  private sendToRemote(ws: WebSocket, msg: ServerToRemoteMessage): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  }

  private broadcastSnapshot(): void {
    const payload = JSON.stringify({
      type: 'remote:snapshot',
      snapshot: this.snapshot
    } satisfies ServerToRemoteMessage);
    for (const remote of this.remoteSockets) {
      if (remote.readyState === WebSocket.OPEN) {
        remote.send(payload);
      }
    }
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      if (this.extensionSocket?.readyState === WebSocket.OPEN) {
        this.sendToExtension({ type: 'srv:ping', ts: Date.now() });
      }
    }, 20_000);
    this.heartbeatTimer.unref();
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }
}
