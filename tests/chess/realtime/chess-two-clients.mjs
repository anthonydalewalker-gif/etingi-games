/**
 * Live two-client test against Supabase Realtime (project from shared/etingi-config.js, anon key).
 * 1) Quick Match pairs two guests in chess:lobby, 2) moves sync both ways in chess:<CODE>,
 * 3) an out-of-turn move is ignored, 4) a friend joins by room code, 5) leaving is reported.
 * Run: npm run test:realtime   (exit code 0 = pass)
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import { Chess } from '../../../chess/vendor/chess.js';
import { QuickMatch } from '../../../chess/online/quick-match.js';
import { GameRoom } from '../../../chess/online/game-room.js';
import { newCode } from '../../../chess/online/protocol.js';

const cfgSrc = readFileSync(fileURLToPath(new URL('../../../shared/etingi-config.js', import.meta.url)), 'utf8');
const url = cfgSrc.match(/supabaseUrl:\s*'([^']+)'/)[1];
const anonKey = cfgSrc.match(/supabaseAnonKey:\s*'([^']+)'/)[1];
const mkClient = () => createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, what, ms = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const v = fn();
    if (v) return v;
    await sleep(100);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

function openRoom(client, opts) {
  const events = [];
  const room = new GameRoom({ client, Chess, onEvent: (e) => events.push(e), ...opts });
  room.events = events;
  room.open();
  return room;
}
const has = (room, type) => room.events.some((e) => e.type === type);

async function playAndCheck(white, black, moves) {
  for (const [i, m] of moves.entries()) {
    const [mover, watcher] = i % 2 === 0 ? [white, black] : [black, white];
    assert.ok(mover.playLocal(m), `local move ${m.from}${m.to} accepted`);
    await waitFor(() => watcher.moves.length === i + 1, `move ${i + 1} to arrive`);
  }
  assert.equal(white.game.fen(), black.game.fen(), 'both boards match');
}

const results = [];
const step = async (name, fn) => {
  const t0 = Date.now();
  await fn();
  results.push(`PASS ${name} (${Date.now() - t0} ms)`);
  console.log(results.at(-1));
};

const c1 = mkClient();
const c2 = mkClient();
try {
  let m1, m2;
  await step('quick match pairs two guests', async () => {
    const q1 = new QuickMatch({ client: c1, onMatched: (m) => (m1 = m) });
    const q2 = new QuickMatch({ client: c2, onMatched: (m) => (m2 = m) });
    q1.start();
    q2.start();
    await waitFor(() => m1 && m2, 'both players matched', 20000);
    assert.equal(m1.code, m2.code);
    assert.notEqual(m1.color, m2.color);
    assert.notEqual(m1.host, m2.host);
  });

  await step('quick-match room: moves sync both ways, out-of-turn ignored', async () => {
    // Same ids as in the lobby, so the host's preset colors match what both sides were told.
    const r1 = openRoom(c1, { code: m1.code, host: m1.host, id: m1.id, opponentId: m1.opponentId, white: m1.white });
    const r2 = openRoom(c2, { code: m2.code, host: m2.host, id: m2.id, opponentId: m2.opponentId, white: m2.white });
    await waitFor(() => r1.started && r2.started, 'room start on both sides');
    assert.notEqual(r1.color, r2.color);
    assert.equal(r1.color, m1.color, 'room colors match the Quick Match offer');
    const [w, b] = r1.color === 'w' ? [r1, r2] : [r2, r1];
    assert.equal(b.playLocal({ from: 'e7', to: 'e5' }), false, 'black may not move first');
    await playAndCheck(w, b, [{ from: 'e2', to: 'e4' }, { from: 'e7', to: 'e5' }, { from: 'g1', to: 'f3' }, { from: 'b8', to: 'c6' }]);
    // forged move from black while it is white's turn
    await b.channel.send({ t: 'move', sid: b.id, round: 0, ply: 4, from: 'd7', to: 'd5' });
    await sleep(1500);
    assert.equal(w.moves.length, 4, 'forged move ignored');
    b.resign();
    await waitFor(() => w.result, 'resign to arrive');
    assert.equal(w.result.winner, w.color);
    await Promise.all([r1.leave(), r2.leave()]);
  });

  await step('play a friend: join by code, move, opponent-left', async () => {
    const code = newCode();
    const host = openRoom(c1, { code, host: true });
    await sleep(800);
    const guest = openRoom(c2, { code, host: false });
    await waitFor(() => host.started && guest.started, 'friend room start');
    const [w, b] = host.color === 'w' ? [host, guest] : [guest, host];
    await playAndCheck(w, b, [{ from: 'd2', to: 'd4' }, { from: 'd7', to: 'd5' }]);
    await guest.leave();
    await waitFor(() => has(host, 'opponent-left'), 'opponent-left on host');
    await host.leave();
  });

  await step('bad code: nobody answers', async () => {
    const lost = openRoom(c2, { code: newCode(), host: false, joinTimeoutMs: 4000 });
    await waitFor(() => has(lost, 'not-found'), 'not-found', 8000);
    await lost.leave();
  });
  console.log(`\nALL ${results.length} REALTIME CHECKS PASSED`);
} catch (e) {
  console.error('FAIL', e.message);
  process.exitCode = 1;
} finally {
  await Promise.all([c1.removeAllChannels(), c2.removeAllChannels()]);
  setTimeout(() => process.exit(process.exitCode || 0), 200);
}
