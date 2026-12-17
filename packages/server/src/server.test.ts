import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import WebSocket from 'ws';
import { createHubServer } from './server.js';

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'yt-hub-test-'));
}

test('pairing flow, auth enforcement, and WebSocket state/command relay', async () => {
  const dataDir = tempDir();
  const remoteDistDir = tempDir();
  fs.writeFileSync(path.join(remoteDistDir, 'index.html'), '<html><body>YT Hub Remote</body></html>');

  const srv = await createHubServer({
    port: 0,
    httpsPort: 0,
    host: '127.0.0.1',
    dataDir,
    remoteDistDir
  });

  try {
    const baseUrl = `http://127.0.0.1:${srv.port}`;

    // Verify /ca.crt and /silence.wav endpoints
    const caRes = await fetch(`${baseUrl}/ca.crt`);
    assert.equal(caRes.status, 200);
    const caText = await caRes.text();
    assert.ok(caText.includes('BEGIN CERTIFICATE'));

    const wavRes = await fetch(`${baseUrl}/silence.wav`);
    assert.equal(wavRes.status, 200);
    const wavBuf = Buffer.from(await wavRes.arrayBuffer());
    assert.equal(wavBuf.subarray(0, 4).toString('ascii'), 'RIFF');

    // 1. Fetch pairing info from loopback
    const pairingRes = await fetch(`${baseUrl}/api/pairing`);
    assert.equal(pairingRes.status, 200);
    const pairingData = (await pairingRes.json()) as { pin: string; token: string; qrSvg: string };
    assert.match(pairingData.pin, /^\d{6}$/);
    assert.ok(pairingData.qrSvg.includes('<svg'));

    // 2. Wrong PIN fails, right PIN succeeds and returns token
    const badPinRes = await fetch(`${baseUrl}/api/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: pairingData.pin === '000000' ? '111111' : '000000' })
    });
    assert.equal(badPinRes.status, 401);

    const goodPinRes = await fetch(`${baseUrl}/api/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: pairingData.pin })
    });
    assert.equal(goodPinRes.status, 200);
    const goodPinBody = (await goodPinRes.json()) as { ok: boolean; token: string };
    assert.equal(goodPinBody.ok, true);
    assert.equal(goodPinBody.token, pairingData.token);

    // 3. Remote WS without valid token is rejected
    await assert.rejects(
      () =>
        new Promise<void>((resolve, reject) => {
          const badWs = new WebSocket(`ws://127.0.0.1:${srv.port}/ws?role=remote&token=invalid`);
          badWs.on('open', () => {
            badWs.close();
            resolve();
          });
          badWs.on('error', reject);
        })
    );

    // 4. Connect extension + authenticated remote, verify snapshot relay & command forwarding
    const extWs = new WebSocket(`ws://127.0.0.1:${srv.port}/ws?role=extension`);
    const remoteWs = new WebSocket(
      `ws://127.0.0.1:${srv.port}/ws?role=remote&token=${encodeURIComponent(pairingData.token)}`
    );

    await Promise.all([
      new Promise<void>((resolve) => extWs.once('open', () => resolve())),
      new Promise<void>((resolve) => remoteWs.once('open', () => resolve()))
    ]);

    const snapshotPromise = new Promise<Record<string, unknown>>((resolve) => {
      remoteWs.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as { type: string; snapshot?: Record<string, unknown> };
        if (msg.type === 'remote:snapshot' && msg.snapshot && (msg.snapshot as { activeTabId: number | null }).activeTabId === 42) {
          resolve(msg.snapshot);
        }
      });
    });

    extWs.send(
      JSON.stringify({
        type: 'ext:state',
        snapshot: {
          activeTabId: 42,
          tabs: [
            {
              tabId: 42,
              site: 'ytmusic',
              title: 'Test Track',
              artist: 'Test Artist',
              isPlaying: true,
              url: 'https://music.youtube.com/watch?v=abc'
            }
          ],
          player: {
            tabId: 42,
            site: 'ytmusic',
            title: 'Test Track',
            artist: 'Test Artist',
            url: 'https://music.youtube.com/watch?v=abc',
            isPlaying: true,
            currentTime: 12,
            duration: 180,
            volume: 0.8,
            muted: false,
            likeState: 'none',
            queue: [],
            updatedAt: Date.now()
          }
        }
      })
    );

    const relayed = await snapshotPromise;
    assert.equal(relayed.extensionConnected, true);
    assert.equal((relayed.player as { title: string }).title, 'Test Track');

    const commandPromise = new Promise<{ action: string }>((resolve) => {
      extWs.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as { type: string; command?: { action: string } };
        if (msg.type === 'srv:command' && msg.command) {
          resolve(msg.command);
        }
      });
    });

    remoteWs.send(JSON.stringify({ type: 'command', action: 'next' }));
    const receivedCmd = await commandPromise;
    assert.equal(receivedCmd.action, 'next');

    extWs.close();
    remoteWs.close();
  } finally {
    await srv.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(remoteDistDir, { recursive: true, force: true });
  }
});
