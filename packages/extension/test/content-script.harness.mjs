// Harness: loads built content-script.js in a vm with fake YTM DOM + fake video.
// Requires a prior build (npm run build). Usage:
//   node packages/extension/test/content-script.harness.mjs [path-to-content-script.js]
// Covers: toggle/play/pause via player button, hidden/opacity-0 button fallback,
// AbortError handling, next/previous visibility, command serialization
// (regression: void run() made commandChain a no-op), re-injection without
// listener leaks.
import fs from 'node:fs';
import vm from 'node:vm';

const bundlePath = process.argv[2] ?? new URL('../dist/content-script.js', import.meta.url).pathname;
const code = fs.readFileSync(bundlePath, 'utf8');

let passed = 0, failed = 0;
function check(name, cond, extra = '') {
  if (cond) { passed++; console.log(`  ok   ${name}`); }
  else { failed++; console.log(`  FAIL ${name} ${extra}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class FakeEl {
  constructor() {
    this.clicks = 0; this.visible = true; this.attrs = {}; this.textContent = '';
    this.onClick = null; this._op = '1'; this._vs = 'visible'; this.disabled = false;
  }
  getAttribute(k) { return this.attrs[k] ?? null; }
  setAttribute(k, v) { this.attrs[k] = v; }
  getClientRects() { return this.visible ? [{}] : []; }
  click() { this.clicks++; this.onClick?.(); }
  querySelector() { return null; }
  querySelectorAll() { return []; }
}

function makeEnv() {
  const video = new FakeEl();
  video.paused = true; video.currentTime = 10; video.duration = 200;
  video.volume = 1; video.muted = false; video.ended = false;
  video.playCalls = 0; video.playMode = 'normal'; // normal|slow|reject
  video.listeners = new Map();
  video.addEventListener = (ev, fn) => {
    if (!video.listeners.has(ev)) video.listeners.set(ev, new Set());
    video.listeners.get(ev).add(fn);
  };
  video.removeEventListener = (ev, fn) => { video.listeners.get(ev)?.delete(fn); };
  video.play = () => {
    video.playCalls++;
    if (video.playMode === 'reject') return Promise.reject(Object.assign(new Error('AbortError'), { name: 'AbortError' }));
    if (video.playMode === 'slow') return sleep(250).then(() => { video.paused = false; });
    video.paused = false; return Promise.resolve();
  };
  video.pause = () => { video.paused = true; };

  const ppBtn = new FakeEl(); ppBtn.onClick = () => { video.paused = !video.paused; };
  const nextBtn = new FakeEl();
  const prevBtn = new FakeEl();
  const registry = {
    'ytmusic-player-bar .play-pause-button': [ppBtn],
    'ytmusic-player-bar .next-button': [nextBtn],
    'ytmusic-player-bar .previous-button': [prevBtn],
  };

  const listeners = new Set();
  const obs = [];
  class FakeMO { constructor(cb) { this.cb = cb; obs.push(this); } observe() {} disconnect() { this.disconnected = true; } }
  class FakeCE { constructor(type, opts) { this.type = type; Object.assign(this, opts); } }

  const document = {
    title: '', documentElement: {},
    querySelector(sel) {
      if (sel === 'video.html5-main-video' || sel === 'video') return video;
      return registry[sel]?.[0] ?? null;
    },
    querySelectorAll(sel) { return registry[sel] ?? []; },
    addEventListener() {},
  };

  const ctx = {
    console, setTimeout, clearTimeout, URL, URLSearchParams, Promise, JSON, Math, Date,
    location: { hostname: 'music.youtube.com', href: 'https://music.youtube.com/watch?v=x', origin: 'https://music.youtube.com' },
    navigator: {},
    document,
    CustomEvent: FakeCE,
    MutationObserver: FakeMO,
    getComputedStyle: (el) => ({ visibility: el?._vs ?? 'visible', opacity: el?._op ?? '1' }),
    matchMedia: () => ({ matches: false }),
    chrome: {
      runtime: {
        sendMessage: () => Promise.resolve(),
        onMessage: {
          addListener: (fn) => listeners.add(fn),
          removeListener: (fn) => listeners.delete(fn),
        },
      },
    },
  };
  ctx.window = ctx; ctx.self = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  return { ctx, video, ppBtn, nextBtn, prevBtn, listeners, obs, registry };
}

function dispatch(env, command) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout waiting response')), 6000);
    let done = false;
    const msg = { type: 'bg:command', command };
    for (const fn of [...env.listeners]) {
      fn(msg, {}, (res) => { if (!done) { done = true; clearTimeout(timer); resolve(res); } });
    }
    if (env.listeners.size === 0) { clearTimeout(timer); reject(new Error('no listeners')); }
  });
}

async function main() {
  console.log('bundle:', bundlePath);

  // --- basic toggle/play/pause via visible button ---
  {
    const env = makeEnv();
    vm.runInContext(code, env.ctx);
    env.video.paused = true;
    let r = await dispatch(env, { type: 'command', action: 'toggle' });
    check('toggle paused->playing ok', r.ok === true && env.video.paused === false && env.ppBtn.clicks === 1, JSON.stringify({ r, paused: env.video.paused, clicks: env.ppBtn.clicks }));
    r = await dispatch(env, { type: 'command', action: 'toggle' });
    check('toggle playing->paused ok', r.ok === true && env.video.paused === true && env.ppBtn.clicks === 2, JSON.stringify({ r, paused: env.video.paused, clicks: env.ppBtn.clicks }));
    r = await dispatch(env, { type: 'command', action: 'play' });
    check('play ok', r.ok === true && env.video.paused === false, JSON.stringify(r));
    const clicksBefore = env.ppBtn.clicks;
    r = await dispatch(env, { type: 'command', action: 'play' });
    check('play when already playing = no-op ok, no extra click', r.ok === true && env.ppBtn.clicks === clicksBefore, JSON.stringify({ r, clicks: env.ppBtn.clicks, before: clicksBefore }));
    r = await dispatch(env, { type: 'command', action: 'pause' });
    check('pause ok', r.ok === true && env.video.paused === true, JSON.stringify(r));
  }

  // --- hidden button: fallback to <video> ---
  {
    const env = makeEnv(); vm.runInContext(code, env.ctx);
    env.ppBtn.visible = false;
    env.video.paused = true;
    let r = await dispatch(env, { type: 'command', action: 'play' });
    check('play hidden-btn fallback video.play', r.ok === true && env.video.paused === false && env.ppBtn.clicks === 0, JSON.stringify({ r, paused: env.video.paused, clicks: env.ppBtn.clicks }));
    r = await dispatch(env, { type: 'command', action: 'pause' });
    check('pause hidden-btn fallback video.pause', r.ok === true && env.video.paused === true && env.ppBtn.clicks === 0, JSON.stringify({ r, paused: env.video.paused, clicks: env.ppBtn.clicks }));
  }

  // --- opacity:0 button must not be clicked ---
  {
    const env = makeEnv(); vm.runInContext(code, env.ctx);
    env.ppBtn._op = '0';
    env.video.paused = true;
    const r = await dispatch(env, { type: 'command', action: 'play' });
    check('play opacity-0 btn skipped, fallback used', r.ok === true && env.video.paused === false && env.ppBtn.clicks === 0, JSON.stringify({ r, paused: env.video.paused, clicks: env.ppBtn.clicks }));
  }

  // --- play() rejects AbortError, stays paused -> ok:false ---
  {
    const env = makeEnv(); vm.runInContext(code, env.ctx);
    env.ppBtn.visible = false; env.video.playMode = 'reject'; env.video.paused = true;
    const r = await dispatch(env, { type: 'command', action: 'play' });
    check('play AbortError handled -> ok:false (no hang)', r.ok === false, JSON.stringify(r));
  }

  // --- next/prev visible vs hidden ---
  {
    const env = makeEnv(); vm.runInContext(code, env.ctx);
    let r = await dispatch(env, { type: 'command', action: 'next' });
    check('next visible btn clicked ok', r.ok === true && env.nextBtn.clicks === 1, JSON.stringify({ r, clicks: env.nextBtn.clicks }));
    env.nextBtn.visible = false;
    r = await dispatch(env, { type: 'command', action: 'next' });
    check('next hidden btn -> ok:false', r.ok === false && env.nextBtn.clicks === 1, JSON.stringify({ r, clicks: env.nextBtn.clicks }));
    r = await dispatch(env, { type: 'command', action: 'previous' });
    check('previous visible btn clicked ok', r.ok === true && env.prevBtn.clicks === 1, JSON.stringify({ r, clicks: env.prevBtn.clicks }));
  }

  // --- slow button flip (400ms): poll must wait, fallback must NOT fire ---
  {
    const env = makeEnv(); vm.runInContext(code, env.ctx);
    env.ppBtn.onClick = () => { setTimeout(() => { env.video.paused = !env.video.paused; }, 400); };
    env.video.paused = true; env.video.playCalls = 0;
    const r = await dispatch(env, { type: 'command', action: 'play' });
    check('play slow-flip button (400ms): ok via button, no video.play fallback',
      r.ok === true && env.video.paused === false && env.video.playCalls === 0 && env.ppBtn.clicks === 1,
      JSON.stringify({ r, paused: env.video.paused, playCalls: env.video.playCalls, clicks: env.ppBtn.clicks }));
  }

  // --- dead button click (never flips): poll expires, fallback video.play fires ---
  {
    const env = makeEnv(); vm.runInContext(code, env.ctx);
    env.ppBtn.onClick = () => {}; // YT ignores the click
    env.video.paused = true; env.video.playCalls = 0;
    const r = await dispatch(env, { type: 'command', action: 'play' });
    check('play dead-click button: poll expires -> fallback video.play',
      r.ok === true && env.video.paused === false && env.video.playCalls >= 1,
      JSON.stringify({ r, paused: env.video.paused, playCalls: env.video.playCalls }));
  }

  // --- visibility:hidden button must not be clicked ---
  {
    const env = makeEnv(); vm.runInContext(code, env.ctx);
    env.ppBtn._vs = 'hidden';
    env.video.paused = true;
    const r = await dispatch(env, { type: 'command', action: 'play' });
    check('play visibility-hidden btn skipped, fallback used',
      r.ok === true && env.video.paused === false && env.ppBtn.clicks === 0,
      JSON.stringify({ r, paused: env.video.paused, clicks: env.ppBtn.clicks }));
  }

  // --- SERIALIZATION (reviewer HIGH #1): two toggles back-to-back, slow play() ---
  {
    const env = makeEnv(); vm.runInContext(code, env.ctx);
    env.ppBtn.visible = false; // force fallback slow play
    env.video.playMode = 'slow'; env.video.paused = true;
    const order = [];
    const p1 = dispatch(env, { type: 'command', action: 'toggle' }).then((r) => { order.push(1); return r; });
    const p2 = dispatch(env, { type: 'command', action: 'toggle' }).then((r) => { order.push(2); return r; });
    const [r1, r2] = await Promise.all([p1, p2]);
    check('serialization: responses in order, both ok', r1.ok === true && r2.ok === true && order.join(',') === '1,2', JSON.stringify({ r1, r2, order }));
    check('serialization: second toggle saw first result (ends paused, exactly 1 play call)',
      env.video.paused === true && env.video.playCalls === 1,
      `paused=${env.video.paused} playCalls=${env.video.playCalls}`);
  }

  // --- re-injection: single listener, single video listener set, command executed once ---
  {
    const env = makeEnv(); vm.runInContext(code, env.ctx);
    const listenersAfterFirst = env.listeners.size;
    let playListeners = env.video.listeners.get('play')?.size ?? 0;
    check('first load: 1 message listener', listenersAfterFirst === 1, `n=${listenersAfterFirst}`);
    check('first load: 1 video play listener', playListeners === 1, `n=${playListeners}`);
    vm.runInContext(code, env.ctx); // re-inject same bundle
    check('re-inject: still 1 message listener', env.listeners.size === 1, `n=${env.listeners.size}`);
    playListeners = env.video.listeners.get('play')?.size ?? 0;
    check('re-inject: still 1 video play listener (no leak)', playListeners === 1, `n=${playListeners}`);
    env.video.paused = true;
    const r = await dispatch(env, { type: 'command', action: 'toggle' });
    check('re-inject: toggle executed exactly once', r.ok === true && env.ppBtn.clicks === 1 && env.video.paused === false,
      JSON.stringify({ r, clicks: env.ppBtn.clicks, paused: env.video.paused }));
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => { console.error('HARNESS ERROR', e); process.exit(2); });
