import {
  formatPairingCode,
  isValidPairingCode,
  normalizePairingCode,
  RELAY_CODE_ALPHABET,
  RELAY_ROOM_ID_LENGTH,
  type RelayCodeResponse,
  type RelayCreateRoomResponse,
  type RelayPairResponse
} from '@yt-hub/shared';
import { RoomDO } from './room.js';
import { json, randomCode } from './util.js';

export { RoomDO };

interface Env {
  ROOM: DurableObjectNamespace;
}

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Max-Age': '86400'
};

const ROOM_ID_RE = new RegExp(`^[${RELAY_CODE_ALPHABET}]{${RELAY_ROOM_ID_LENGTH}}$`);

function roomStub(env: Env, roomId: string): DurableObjectStub {
  return env.ROOM.get(env.ROOM.idFromName(roomId));
}

function forward(stub: DurableObjectStub, path: string, init?: RequestInit): Promise<Response> {
  return stub.fetch(`https://room${path}`, init);
}

function withCors(res: Response): Response {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(CORS_HEADERS)) out.headers.set(k, v);
  return out;
}

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const { pathname } = url;

  if (request.method === 'OPTIONS') return new Response(null, { status: 204 });
  if (pathname === '/health') return json({ ok: true });

  // WebSocket: /ws?room=ABCD&role=extension|remote&token=...
  if (pathname === '/ws') {
    const roomId = url.searchParams.get('room') ?? '';
    if (!ROOM_ID_RE.test(roomId)) return json({ error: 'Bad room' }, 400);
    return roomStub(env, roomId).fetch(new Request(`https://room/ws${url.search}`, request));
  }

  // Extension creates a room.
  if (pathname === '/api/rooms' && request.method === 'POST') {
    for (let attempt = 0; attempt < 8; attempt++) {
      const roomId = randomCode(RELAY_ROOM_ID_LENGTH);
      const res = await forward(roomStub(env, roomId), '/init', { method: 'POST' });
      if (res.status === 409) continue; // id collision → try another
      if (!res.ok) return json({ error: 'Could not create room' }, 500);
      const { extToken } = (await res.json()) as { extToken: string };
      return json({ roomId, extToken } satisfies RelayCreateRoomResponse, 201);
    }
    return json({ error: 'Could not allocate room id' }, 503);
  }

  // Remote exchanges a pairing code for a long-lived device token.
  if (pathname === '/api/pair' && request.method === 'POST') {
    const body = (await request.json().catch(() => ({}))) as { code?: unknown };
    const normalized = normalizePairingCode(typeof body.code === 'string' ? body.code : '');
    if (!isValidPairingCode(normalized)) return json({ error: 'Código inválido o expirado' }, 401);
    const roomId = normalized.slice(0, RELAY_ROOM_ID_LENGTH);
    const secret = normalized.slice(RELAY_ROOM_ID_LENGTH);
    const res = await forward(roomStub(env, roomId), '/pair', {
      method: 'POST',
      body: JSON.stringify({ secret })
    });
    if (!res.ok) return json({ error: 'Código inválido o expirado' }, 401);
    const { token } = (await res.json()) as { token: string };
    return json({ roomId, token } satisfies RelayPairResponse);
  }

  // /api/rooms/:id/(code|status|revoke|session)
  const match = pathname.match(/^\/api\/rooms\/([^/]+)\/(code|status|revoke|session)$/);
  if (match) {
    const [, roomId, action] = match;
    if (!ROOM_ID_RE.test(roomId)) return json({ error: 'Bad room' }, 400);
    const headers = { Authorization: request.headers.get('Authorization') ?? '' };
    const stub = roomStub(env, roomId);

    if (action === 'code' && request.method === 'POST') {
      const res = await forward(stub, '/code', { method: 'POST', headers });
      if (!res.ok) return json({ error: 'Unauthorized' }, res.status);
      const { code, expiresAt } = (await res.json()) as { code: string; expiresAt: number };
      return json({ code: formatPairingCode(roomId + code), expiresAt } satisfies RelayCodeResponse);
    }
    if (action === 'revoke' && request.method === 'POST') return forward(stub, '/revoke', { method: 'POST', headers });
    if (action === 'status' && request.method === 'GET') return forward(stub, '/status', { headers });
    if (action === 'session' && request.method === 'GET') return forward(stub, '/session', { headers });
  }

  return json({ error: 'Not found' }, 404);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const res = await route(request, env);
    // WebSocket upgrade responses must be returned untouched.
    if (res.status === 101) return res;
    return withCors(res);
  }
} satisfies ExportedHandler<Env>;
