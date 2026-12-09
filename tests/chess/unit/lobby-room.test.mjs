import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from '../../../chess/vendor/chess.js';
import { QuickMatch } from '../../../chess/online/quick-match.js';
import { GameRoom } from '../../../chess/online/game-room.js';
import { createBus, tick } from './fake-channel.mjs';

const client = {}; // the fake bus ignores the client

function quickMatch(bus, id) {
  return new Promise((resolve) => {
    const qm = new QuickMatch({ client, id, onMatched: resolve, openChannelFn: bus.openChannel, random: () => 0.1 });
    qm.start();
  });
}

function room(bus, opts) {
  const events = [];
  const r = new GameRoom({ client, Chess, openChannelFn: bus.openChannel, onEvent: (e) => events.push(e), ...opts });
  r.events = events;
  r.open();
  opened.push(r);
  return r;
}

const opened = [];
test.afterEach(async () => {
  await Promise.all(opened.splice(0).map((r) => r.leave()));
});

const types = (r) => r.events.filter((e) => e.type !== 'status').map((e) => e.type);

test('quick match pairs two waiting guests with opposite colors in the same room', async () => {
  const bus = createBus();
  const [a, b] = await Promise.all([quickMatch(bus, 'aaaaaaaa11'), quickMatch(bus, 'bbbbbbbb22')]);
  assert.equal(a.code, b.code);
  assert.equal(a.host, true);
  assert.equal(b.host, false);
  assert.notEqual(a.color, b.color);
  assert.deepEqual(bus.presenceOf('chess:lobby'), {}, 'both left the lobby');
});

test('a lone guest stays waiting; cancel leaves the lobby', async () => {
  const bus = createBus();
  let matched = false;
  const qm = new QuickMatch({ client, id: 'cccccccc33', onMatched: () => (matched = true), openChannelFn: bus.openChannel });
  qm.start();
  await tick(20);
  assert.equal(matched, false);
  assert.ok(bus.presenceOf('chess:lobby').cccccccc33);
  await qm.cancel();
  assert.deepEqual(bus.presenceOf('chess:lobby'), {});
});

test('three guests: two are paired, the third keeps waiting', async () => {
  const bus = createBus();
  const got = [];
  ['aaaaaaaa01', 'bbbbbbbb02', 'cccccccc03'].forEach((id) =>
    new QuickMatch({ client, id, onMatched: (m) => got.push({ id, ...m }), openChannelFn: bus.openChannel }).start(),
  );
  await tick(30);
  assert.equal(got.length, 2);
  assert.equal(got[0].code, got[1].code);
  assert.deepEqual(Object.keys(bus.presenceOf('chess:lobby')), ['cccccccc03']);
});

test('room: start, moves both ways, illegal/out-of-turn ignored, resign', async () => {
  const bus = createBus();
  const host = room(bus, { code: 'ABCDE', host: true, id: 'hosthost01', random: () => 0.1 }); // host = white
  const guest = room(bus, { code: 'ABCDE', host: false, id: 'guestguest' });
  await tick(20);
  assert.equal(host.color, 'w');
  assert.equal(guest.color, 'b');
  assert.ok(types(guest).includes('start'));

  assert.equal(guest.playLocal({ from: 'e7', to: 'e5' }), false, 'black cannot move first');
  assert.equal(host.playLocal({ from: 'e2', to: 'e5' }), false, 'illegal');
  assert.equal(host.playLocal({ from: 'e2', to: 'e4' }), true);
  await tick(5);
  assert.equal(guest.playLocal({ from: 'e7', to: 'e5' }), true);
  await tick(5);
  assert.equal(host.game.fen(), guest.game.fen());
  assert.equal(host.moves.length, 2);

  // a forged out-of-turn move from the guest is dropped by the host
  guest.channel.send({ t: 'move', sid: 'guestguest', round: 0, ply: 2, from: 'd7', to: 'd5' });
  await tick(5);
  assert.equal(host.moves.length, 2);

  host.resign();
  await tick(5);
  assert.deepEqual(guest.events.find((e) => e.type === 'over'), { type: 'over', winner: 'b', reason: 'resignation', by: 'opponent' });
});

test('room: checkmate ends both sides and rematch swaps colors', async () => {
  const bus = createBus();
  const host = room(bus, { code: 'MATES', host: true, id: 'hosthost02', random: () => 0.9 }); // host = black
  const guest = room(bus, { code: 'MATES', host: false, id: 'guestguest' });
  await tick(20);
  const [w, b] = guest.color === 'w' ? [guest, host] : [host, guest];
  for (const [side, m] of [[w, ['f2', 'f3']], [b, ['e7', 'e5']], [w, ['g2', 'g4']], [b, ['d8', 'h4']]]) {
    assert.ok(side.playLocal({ from: m[0], to: m[1] }));
    await tick(5);
  }
  for (const r of [host, guest]) assert.deepEqual(r.result, { winner: 'b', reason: 'checkmate', by: null });
  const before = host.color;
  host.requestRematch();
  guest.requestRematch();
  await tick(10);
  assert.equal(host.round, 1);
  assert.equal(guest.round, 1);
  assert.notEqual(host.color, before);
  assert.equal(guest.moves.length, 0);
});

test('room: a third player is told the room is full; a bad code finds nobody', async () => {
  const bus = createBus();
  room(bus, { code: 'FVZZR', host: true, id: 'hosthost03' });
  room(bus, { code: 'FVZZR', host: false, id: 'guestguest' });
  await tick(20);
  const third = room(bus, { code: 'FVZZR', host: false, id: 'thirdthird' });
  await tick(20);
  assert.ok(types(third).includes('full'));

  const lost = room(bus, { code: 'NXNNE', host: false, id: 'lonelyguest', joinTimeoutMs: 30 });
  await tick(60);
  assert.ok(types(lost).includes('not-found'));
  await lost.leave();
});

test('room: opponent leaving is reported (bye = at once, dropped = after grace)', async () => {
  const bus = createBus();
  const host = room(bus, { code: 'GXAVE', host: true, id: 'hosthost04', leaveGraceMs: 30 });
  const guest = room(bus, { code: 'GXAVE', host: false, id: 'guestguest', leaveGraceMs: 30 });
  await tick(20);
  await guest.leave();
  await tick(5);
  assert.ok(types(host).includes('opponent-left'));

  const h2 = room(bus, { code: 'DRPPS', host: true, id: 'hosthost05', leaveGraceMs: 30 });
  const g2 = room(bus, { code: 'DRPPS', host: false, id: 'guestguest', leaveGraceMs: 30 });
  await tick(20);
  await g2.channel.close(); // socket died, no bye
  await tick(5);
  assert.ok(types(h2).includes('opponent-away'));
  await tick(50);
  assert.ok(types(h2).includes('opponent-left'));
  await Promise.all([host.leave(), h2.leave()]);
});
