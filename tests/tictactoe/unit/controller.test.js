'use strict';
// createMatchmaker() wired to an in-memory fake of the Supabase Realtime client (same channel API surface we use).
const test = require('node:test');
const assert = require('node:assert/strict');
const mm = require('../../../tictactoe/matchmaking.js');

const FAST = { offerTimeoutMs: 400, acceptTimeoutMs: 400, cooldownMs: 1000, staleMs: 3000, beatMs: 100, tickMs: 50, connectTimeoutMs: 300 };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const waitFor = async (predicate, ms = 3000) => {
  const start = Date.now();
  while (!predicate()) { if (Date.now() - start > ms) throw new Error('timed out waiting for condition'); await sleep(10); }
};

class FakeHub {
  constructor() { this.channels = []; this.autoSubscribe = true; }
  client() {
    return {
      channel: (name, config) => { const ch = new FakeChannel(this, name, config); this.channels.push(ch); return ch; },
      removeChannel: (ch) => { ch.leave(); }
    };
  }
  peers(ch) { return this.channels.filter((c) => c !== ch && c.name === ch.name && c.joined); }
  syncPresence(name) { this.channels.filter((c) => c.name === name && c.joined).forEach((c) => c.presenceHandlers.forEach((h) => h())); }
}
class FakeChannel {
  constructor(hub, name, config) {
    Object.assign(this, { hub, name, key: config.config.presence.key, joined: false, meta: null, presenceHandlers: [], broadcastHandlers: [], sent: [] });
  }
  on(type, filter, handler) { (type === 'presence' ? this.presenceHandlers : this.broadcastHandlers).push(handler); return this; }
  subscribe(cb) {
    if (this.hub.autoSubscribe) setTimeout(() => { this.joined = true; cb('SUBSCRIBED'); }, 5);
    return this;
  }
  track(meta) { this.meta = meta; setTimeout(() => this.hub.syncPresence(this.name), 5); return Promise.resolve('ok'); }
  untrack() { this.meta = null; setTimeout(() => this.hub.syncPresence(this.name), 5); }
  leave() { this.joined = false; this.meta = null; setTimeout(() => this.hub.syncPresence(this.name), 5); }
  presenceState() {
    const state = {};
    this.hub.channels.filter((c) => c.name === this.name && c.joined && c.meta).forEach((c) => { state[c.key] = [c.meta]; });
    return state;
  }
  send({ payload }) {
    this.sent.push(payload);
    this.hub.peers(this).forEach((peer) => setTimeout(() => peer.broadcastHandlers.forEach((h) => h({ payload })), 3));
    return Promise.resolve('ok');
  }
}

function makePlayer(hub, n, extra = {}) {
  const log = { matches: [], errors: [], updates: [] };
  const matcher = mm.createMatchmaker({
    client: hub.client(), selfId: 'ctl' + String(n).padStart(3, '0'), timing: FAST,
    onUpdate: (info) => log.updates.push(info), onMatch: (m) => log.matches.push(m), onError: (e) => log.errors.push(e), ...extra
  });
  return { matcher, log };
}
// valid 5-char room codes, different per player
const codeFor = (n) => { let i = 0; return () => 'ABCDE'.slice(0, 4) + 'FGHJKMNPQ'[(n + i++) % 9]; };
const player = (hub, n, extra) => makePlayer(hub, n, { newCode: codeFor(n), ...extra });

test('two players are paired: one host, one guest, same valid room code', async () => {
  const hub = new FakeHub();
  const a = player(hub, 1), b = player(hub, 2);
  a.matcher.start(); await sleep(15); b.matcher.start();
  await waitFor(() => a.log.matches.length && b.log.matches.length);
  assert.equal(a.log.matches[0].role, 'host');
  assert.equal(b.log.matches[0].role, 'guest');
  assert.equal(a.log.matches[0].code, b.log.matches[0].code);
  assert.ok(mm.isRoomCode(a.log.matches[0].code));
  await sleep(500); // both leave the lobby channel after matching
  assert.equal(hub.channels.filter((c) => c.joined).length, 0);
  assert.deepEqual([a.log.errors, b.log.errors], [[], []]);
});

test('three players: two pair, the third keeps waiting and sees the count drop', async () => {
  const hub = new FakeHub();
  const [a, b, c] = [1, 2, 3].map((n) => player(hub, n));
  a.matcher.start(); await sleep(15); b.matcher.start(); await sleep(15); c.matcher.start();
  await waitFor(() => a.log.matches.length && b.log.matches.length);
  await sleep(600);
  assert.equal(c.log.matches.length, 0);
  assert.equal(c.matcher.snapshot().phase, 'waiting');
  assert.equal(c.matcher.snapshot().online, 1);
  c.matcher.cancel();
});

test('cancel while waiting removes us from the lobby and the other player no longer sees us', async () => {
  const hub = new FakeHub();
  const a = player(hub, 1), b = player(hub, 2);
  a.matcher.start(); b.matcher.start();
  b.matcher.cancel(); a.matcher.cancel();
  await sleep(450);
  assert.equal(hub.channels.filter((c) => c.joined).length, 0);
  assert.equal(a.log.matches.length + b.log.matches.length, 0);
  a.matcher.cancel(); // idempotent
});

test('a partner that vanishes before acking is requeued: we offer to the next player', async () => {
  const hub = new FakeHub();
  const a = player(hub, 1), b = player(hub, 2), c = player(hub, 3);
  a.matcher.start(); await sleep(15);
  b.matcher.start(); // B never reacts: swallow its broadcasts so it can't ack
  hub.channels.find((ch) => ch.key === 'ctl002').broadcastHandlers.length = 0;
  await sleep(60);
  c.matcher.start();
  await waitFor(() => a.log.matches.length && c.log.matches.length, 5000);
  assert.equal(a.log.matches[0].role, 'host');
  assert.equal(c.log.matches[0].role, 'guest');
  assert.equal(b.log.matches.length, 0);
  b.matcher.cancel();
});

test('invalid or foreign broadcast payloads are ignored', async () => {
  const hub = new FakeHub();
  const a = player(hub, 1);
  a.matcher.start();
  await waitFor(() => hub.channels[0].joined);
  const ch = hub.channels[0];
  const junk = [null, 'x', { t: 'offer' }, { t: 'offer', from: 'ctl009', to: 'ctl001', code: 'bad', joinedAt: 5 },
    { t: 'confirm', from: 'ctl009', to: 'ctl001', code: 'AAAAA' }, { t: 'offer', from: 'ctl009', to: 'someoneelse', code: 'AAAAA', joinedAt: 5 }];
  junk.forEach((payload) => ch.broadcastHandlers.forEach((h) => h({ payload })));
  junk.forEach((payload) => ch.broadcastHandlers.forEach((h) => h(payload && { payload })));
  ch.broadcastHandlers.forEach((h) => h(undefined));
  await sleep(60);
  assert.equal(a.matcher.snapshot().phase, 'waiting');
  assert.deepEqual(ch.sent, []);
  a.matcher.cancel();
});

test('lobby that never connects reports a clear error', async () => {
  const hub = new FakeHub(); hub.autoSubscribe = false;
  const a = player(hub, 1);
  a.matcher.start();
  await waitFor(() => a.log.errors.length, 2000);
  assert.match(a.log.errors[0], /Could not reach the matchmaking lobby/);
});

test('start() twice and a missing client throw clear errors', () => {
  const hub = new FakeHub();
  const a = player(hub, 1);
  a.matcher.start();
  assert.throws(() => a.matcher.start(), /only be called once/);
  a.matcher.cancel();
  assert.throws(() => mm.createMatchmaker({ client: {}, selfId: 'ctl001', newCode: () => 'AAAAA' }), /Supabase client is required/);
});
