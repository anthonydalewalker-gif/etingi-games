'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const mm = require('../../../tictactoe/matchmaking.js');

const T = mm.DEFAULT_TIMING;
const ID = (n) => 'player' + String(n).padStart(2, '0');
const CODES = ['AAAAA', 'BBBBB', 'CCCCC', 'DDDDD', 'EEEEE', 'FFFFF'];
const codeSource = () => { let i = 0; return () => CODES[i++ % CODES.length]; };
const ctx = (now, extra) => Object.assign({ now, newCode: codeSource() }, extra);
const sent = (effects) => effects.filter((e) => e.kind === 'send').map((e) => e.message);
const player = (n, joinedAt, beat = 0) => ({ id: ID(n), joinedAt, beat });

/** State for player n after it has seen `others` in the lobby at time `now`. */
function seeing(n, joinedAt, others, now = 1000) {
  const base = mm.initialState(ID(n), joinedAt);
  return mm.reduce(base, { type: 'presence', players: others }, ctx(now));
}

test('parsePresence keeps valid players and drops malformed entries', () => {
  const players = mm.parsePresence({
    [ID(1)]: [{ id: ID(1), joinedAt: 10, beat: 3 }],
    [ID(2)]: [{ id: ID(9), joinedAt: 10 }],            // key/id mismatch
    [ID(3)]: [{ id: ID(3), joinedAt: 'soon' }],         // bad timestamp
    BAD: [{ id: 'BAD', joinedAt: 10 }],                 // bad id (uppercase)
    [ID(4)]: []                                         // no meta
  });
  assert.deepEqual(players, [{ id: ID(1), joinedAt: 10, beat: 3 }]);
  assert.deepEqual(mm.parsePresence(null), []);
  assert.deepEqual(mm.parsePresence('x'), []);
});

test('validateMessage accepts well-formed messages addressed to us', () => {
  const offer = { t: 'offer', from: ID(1), to: ID(2), code: 'ABCDE', joinedAt: 5, extra: 'ignored' };
  assert.deepEqual(mm.validateMessage(offer, ID(2)), { t: 'offer', from: ID(1), to: ID(2), code: 'ABCDE', joinedAt: 5 });
  assert.deepEqual(mm.validateMessage({ t: 'cancel', from: ID(1), to: ID(2) }, ID(2)), { t: 'cancel', from: ID(1), to: ID(2) });
});

test('validateMessage rejects bad payloads', () => {
  const good = { t: 'ack', from: ID(1), to: ID(2), code: 'ABCDE' };
  const bad = [
    null, 'str', 42, [],
    { ...good, t: 'hack' },
    { ...good, to: ID(3) },            // not for us
    { ...good, from: ID(2) },          // from ourselves
    { ...good, from: 'x' },            // invalid id
    { ...good, from: { a: 1 } },
    { ...good, code: 'abcde' },        // lowercase
    { ...good, code: 'ABCD' },         // too short
    { ...good, code: 'ABCDI' },        // 'I' is not in the room code alphabet
    { ...good, code: undefined },
    { t: 'offer', from: ID(1), to: ID(2), code: 'ABCDE' },                 // offer missing joinedAt
    { t: 'offer', from: ID(1), to: ID(2), code: 'ABCDE', joinedAt: -1 }
  ];
  bad.forEach((raw) => assert.equal(mm.validateMessage(raw, ID(2)), null, JSON.stringify(raw)));
});

test('compareSeniority orders by joinedAt then id', () => {
  const sorted = [player(3, 5), player(2, 5), player(1, 9)].sort(mm.compareSeniority).map((p) => p.id);
  assert.deepEqual(sorted, [ID(2), ID(3), ID(1)]);
});

test('chooseOfferTarget: only the oldest eligible player offers, to the next oldest', () => {
  const eligible = [player(1, 1), player(2, 2), player(3, 3)];
  assert.equal(mm.chooseOfferTarget(ID(1), eligible), ID(2));
  assert.equal(mm.chooseOfferTarget(ID(2), eligible), null);
  assert.equal(mm.chooseOfferTarget(ID(3), eligible), null);
  assert.equal(mm.chooseOfferTarget(ID(1), [player(1, 1)]), null);
});

test('a lone player stays waiting and sends nothing', () => {
  const { state, effects } = seeing(1, 100, [player(1, 100)]);
  assert.equal(state.phase, 'waiting');
  assert.deepEqual(effects, []);
  assert.equal(mm.countSearching(state, 1000, T), 1);
});

test('the older player offers to the younger; the younger waits', () => {
  const lobby = [player(1, 100), player(2, 200)];
  const older = seeing(1, 100, lobby);
  const younger = seeing(2, 200, lobby);
  assert.equal(older.state.phase, 'offering');
  assert.deepEqual(sent(older.effects), [{ t: 'offer', from: ID(1), to: ID(2), code: 'AAAAA', joinedAt: 100 }]);
  assert.equal(younger.state.phase, 'waiting');
  assert.deepEqual(younger.effects, []);
});

test('equal joinedAt falls back to id order so exactly one side offers', () => {
  const lobby = [player(1, 100), player(2, 100)];
  assert.equal(seeing(1, 100, lobby).state.phase, 'offering');
  assert.equal(seeing(2, 100, lobby).state.phase, 'waiting');
});

test('full handshake: offer -> ack -> confirm leaves both matched with the same code', () => {
  const lobby = [player(1, 100), player(2, 200)];
  const host0 = seeing(1, 100, lobby), guest0 = seeing(2, 200, lobby);
  const [offer] = sent(host0.effects);
  const guest1 = mm.reduce(guest0.state, { type: 'message', message: mm.validateMessage(offer, ID(2)) }, ctx(1100));
  assert.equal(guest1.state.phase, 'accepting');
  const [ack] = sent(guest1.effects);
  assert.deepEqual(ack, { t: 'ack', from: ID(2), to: ID(1), code: 'AAAAA' });
  const host1 = mm.reduce(host0.state, { type: 'message', message: mm.validateMessage(ack, ID(1)) }, ctx(1200));
  assert.equal(host1.state.phase, 'matched');
  assert.deepEqual(host1.effects.find((e) => e.kind === 'matched'), { kind: 'matched', role: 'host', code: 'AAAAA', partnerId: ID(2) });
  const [confirm] = sent(host1.effects);
  const guest2 = mm.reduce(guest1.state, { type: 'message', message: mm.validateMessage(confirm, ID(2)) }, ctx(1300));
  assert.equal(guest2.state.phase, 'matched');
  assert.deepEqual(guest2.effects, [{ kind: 'matched', role: 'guest', code: 'AAAAA', partnerId: ID(1) }]);
});

test('a guest never joins until the host confirms (ack alone is not a match)', () => {
  const guest = seeing(2, 200, [player(1, 100), player(2, 200)]).state;
  const offer = { t: 'offer', from: ID(1), to: ID(2), code: 'AAAAA', joinedAt: 100 };
  const accepting = mm.reduce(guest, { type: 'message', message: offer }, ctx(1100)).state;
  assert.equal(accepting.phase, 'accepting');
  const wrongCode = { t: 'confirm', from: ID(1), to: ID(2), code: 'ZZZZZ' };
  assert.equal(mm.reduce(accepting, { type: 'message', message: wrongCode }, ctx(1200)).state.phase, 'accepting');
  const wrongHost = { t: 'confirm', from: ID(3), to: ID(2), code: 'AAAAA' };
  assert.equal(mm.reduce(accepting, { type: 'message', message: wrongHost }, ctx(1200)).state.phase, 'accepting');
});

test('a host ignores acks with a wrong sender or code, and acks when not offering', () => {
  const host = seeing(1, 100, [player(1, 100), player(2, 200), player(3, 300)]).state;
  assert.equal(host.phase, 'offering');
  const wrongSender = { t: 'ack', from: ID(3), to: ID(1), code: 'AAAAA' };
  const wrongCode = { t: 'ack', from: ID(2), to: ID(1), code: 'BBBBB' };
  assert.equal(mm.reduce(host, { type: 'message', message: wrongSender }, ctx(1100)).state.phase, 'offering');
  assert.equal(mm.reduce(host, { type: 'message', message: wrongCode }, ctx(1100)).state.phase, 'offering');
  const idle = mm.initialState(ID(1), 100);
  assert.equal(mm.reduce(idle, { type: 'message', message: { t: 'ack', from: ID(2), to: ID(1), code: 'AAAAA' } }, ctx(1000)).state.phase, 'waiting');
});

test('three players: only the two oldest pair up and the third keeps waiting', () => {
  const lobby = [player(1, 100), player(2, 200), player(3, 300)];
  const a = seeing(1, 100, lobby), b = seeing(2, 200, lobby), c = seeing(3, 300, lobby);
  assert.equal(a.state.phase, 'offering');
  assert.equal(a.state.partnerId, ID(2));
  assert.equal(b.state.phase, 'waiting');
  assert.equal(c.state.phase, 'waiting');
  assert.deepEqual(c.effects, []);
  // after A and B leave, C is alone and still waiting
  const alone = mm.reduce(c.state, { type: 'presence', players: [player(3, 300)] }, ctx(2000));
  assert.equal(alone.state.phase, 'waiting');
  assert.deepEqual(alone.effects, []);
});

test('a second offer while accepting is ignored (no double-pairing for a guest)', () => {
  const guest = seeing(3, 300, [player(1, 100), player(2, 200), player(3, 300)]).state;
  const first = mm.reduce(guest, { type: 'message', message: { t: 'offer', from: ID(2), to: ID(3), code: 'BBBBB', joinedAt: 200 } }, ctx(1100));
  assert.equal(first.state.partnerId, ID(2));
  const second = mm.reduce(first.state, { type: 'message', message: { t: 'offer', from: ID(1), to: ID(3), code: 'AAAAA', joinedAt: 100 } }, ctx(1150));
  assert.equal(second.state.partnerId, ID(2));
  assert.deepEqual(sent(second.effects), []);
});

test('race: two would-be hosts - the older one wins and the younger switches to guest', () => {
  // B has not seen A yet, so B thinks it is the oldest of {B, C} and offers C. Then A's offer to B arrives.
  const b = seeing(2, 200, [player(2, 200), player(3, 300)]);
  assert.equal(b.state.phase, 'offering');
  assert.equal(b.state.partnerId, ID(3));
  const fromA = { t: 'offer', from: ID(1), to: ID(2), code: 'AAAAA', joinedAt: 100 };
  const after = mm.reduce(b.state, { type: 'message', message: fromA }, ctx(1100));
  assert.equal(after.state.phase, 'accepting');
  assert.equal(after.state.partnerId, ID(1));
  assert.deepEqual(sent(after.effects), [
    { t: 'cancel', from: ID(2), to: ID(3) },
    { t: 'ack', from: ID(2), to: ID(1), code: 'AAAAA' }
  ]);
});

test('race: a younger would-be host does not displace an older host mid-offer', () => {
  const a = seeing(1, 100, [player(1, 100), player(2, 200)]);
  const fromYounger = { t: 'offer', from: ID(2), to: ID(1), code: 'BBBBB', joinedAt: 200 };
  const after = mm.reduce(a.state, { type: 'message', message: fromYounger }, ctx(1100));
  assert.equal(after.state.phase, 'offering');
  assert.deepEqual(sent(after.effects), []);
});

test('race: cross offers between the same two players - only the older one stays host', () => {
  const lobby = [player(1, 100), player(2, 200)];
  const a = seeing(1, 100, lobby).state, b = seeing(2, 200, lobby).state;
  // force both into offering to each other
  const bOffering = { ...b, phase: 'offering', partnerId: ID(1), code: 'BBBBB', phaseSince: 1000 };
  const aAfter = mm.reduce(a, { type: 'message', message: { t: 'offer', from: ID(2), to: ID(1), code: 'BBBBB', joinedAt: 200 } }, ctx(1100));
  const bAfter = mm.reduce(bOffering, { type: 'message', message: { t: 'offer', from: ID(1), to: ID(2), code: 'AAAAA', joinedAt: 100 } }, ctx(1100));
  assert.equal(aAfter.state.phase, 'offering');
  assert.equal(bAfter.state.phase, 'accepting');
});

test('vanished partner: no ack before the timeout -> cancel, cool down, requeue with the next player', () => {
  const lobby = [player(1, 100), player(2, 200), player(3, 300)];
  const host = seeing(1, 100, lobby, 1000).state;
  assert.equal(host.partnerId, ID(2));
  // player 2 never acks. Keep players 2 and 3 "alive" by changing their beats.
  const alive = [player(1, 100, 1), player(2, 200, 1), player(3, 300, 1)];
  const refreshed = mm.reduce(host, { type: 'presence', players: alive }, ctx(1000 + T.offerTimeoutMs - 10)).state;
  assert.equal(refreshed.phase, 'offering');
  const timedOut = mm.reduce(refreshed, { type: 'tick' }, ctx(1000 + T.offerTimeoutMs));
  assert.deepEqual(sent(timedOut.effects).slice(0, 1), [{ t: 'cancel', from: ID(1), to: ID(2) }]);
  assert.equal(timedOut.state.cooldown[ID(2)], 1000 + T.offerTimeoutMs + T.cooldownMs);
  // re-queued immediately with player 3 (player 2 is cooling down)
  assert.equal(timedOut.state.phase, 'offering');
  assert.equal(timedOut.state.partnerId, ID(3));
  assert.equal(sent(timedOut.effects)[1].to, ID(3));
});

test('vanished partner leaving presence mid-offer re-queues without waiting for the timeout', () => {
  const host = seeing(1, 100, [player(1, 100), player(2, 200)]).state;
  const after = mm.reduce(host, { type: 'presence', players: [player(1, 100)] }, ctx(1500));
  assert.equal(after.state.phase, 'waiting');
  assert.equal(after.state.partnerId, null);
});

test('a guest whose host never confirms goes back to waiting after the timeout', () => {
  const guest = seeing(2, 200, [player(1, 100), player(2, 200)]).state;
  const accepting = mm.reduce(guest, { type: 'message', message: { t: 'offer', from: ID(1), to: ID(2), code: 'AAAAA', joinedAt: 100 } }, ctx(1000)).state;
  const early = mm.reduce(accepting, { type: 'tick' }, ctx(1000 + T.acceptTimeoutMs - 1));
  assert.equal(early.state.phase, 'accepting');
  const late = mm.reduce(accepting, { type: 'tick' }, ctx(1000 + T.acceptTimeoutMs));
  assert.equal(late.state.phase, 'waiting');
});

test('a guest ignores the host leaving presence (its confirm may still be in flight)', () => {
  const guest = seeing(2, 200, [player(1, 100), player(2, 200)]).state;
  const accepting = mm.reduce(guest, { type: 'message', message: { t: 'offer', from: ID(1), to: ID(2), code: 'AAAAA', joinedAt: 100 } }, ctx(1000)).state;
  const after = mm.reduce(accepting, { type: 'presence', players: [player(2, 200)] }, ctx(1100));
  assert.equal(after.state.phase, 'accepting');
});

test('cancel from the partner returns us to waiting and cools the partner down', () => {
  const guest = seeing(2, 200, [player(1, 100), player(2, 200)]).state;
  const accepting = mm.reduce(guest, { type: 'message', message: { t: 'offer', from: ID(1), to: ID(2), code: 'AAAAA', joinedAt: 100 } }, ctx(1000)).state;
  const stranger = mm.reduce(accepting, { type: 'message', message: { t: 'cancel', from: ID(3), to: ID(2) } }, ctx(1100)).state;
  assert.equal(stranger.phase, 'accepting');
  const after = mm.reduce(accepting, { type: 'message', message: { t: 'cancel', from: ID(1), to: ID(2) } }, ctx(1100)).state;
  assert.equal(after.phase, 'waiting');
  assert.ok(after.cooldown[ID(1)] > 1100);
});

test('user cancel: tells a pending partner, becomes terminal, and ignores later events', () => {
  const host = seeing(1, 100, [player(1, 100), player(2, 200)]).state;
  const cancelled = mm.reduce(host, { type: 'cancel' }, ctx(1100));
  assert.equal(cancelled.state.phase, 'cancelled');
  assert.deepEqual(sent(cancelled.effects), [{ t: 'cancel', from: ID(1), to: ID(2) }]);
  const ack = { t: 'ack', from: ID(2), to: ID(1), code: 'AAAAA' };
  const later = mm.reduce(cancelled.state, { type: 'message', message: ack }, ctx(1200));
  assert.equal(later.state.phase, 'cancelled');
  assert.deepEqual(later.effects, []);
  const idle = mm.reduce(mm.initialState(ID(1), 1), { type: 'cancel' }, ctx(10));
  assert.deepEqual(idle.effects, []);
});

test('players whose beat stops changing become stale and are skipped as partners', () => {
  const lobby = [player(1, 100), player(2, 200)];
  let state = mm.initialState(ID(2), 200);
  state = mm.reduce(state, { type: 'presence', players: lobby }, ctx(1000)).state;
  // player 1 (older, silent zombie) never changes beat; after staleMs we are the oldest eligible
  const later = 1000 + T.staleMs + 1;
  assert.equal(mm.eligiblePlayers(state, later, T).length, 1);
  assert.equal(mm.countSearching(state, later, T), 1);
  const beat = mm.reduce(state, { type: 'presence', players: [player(1, 100, 1), player(2, 200)] }, ctx(later));
  assert.equal(mm.eligiblePlayers(beat.state, later, T).length, 2, 'a changed beat makes the player fresh again');
});

test('a stale older player is skipped: the next oldest hosts', () => {
  let state = mm.initialState(ID(2), 200);
  const lobby = [player(1, 100), player(2, 200), player(3, 300)];
  state = mm.reduce(state, { type: 'presence', players: lobby }, ctx(1000)).state;
  assert.equal(state.phase, 'waiting'); // player 1 looks alive and is the oldest
  const later = 1000 + T.staleMs + 1;
  const result = mm.reduce(state, { type: 'presence', players: [player(1, 100), player(2, 200, 1), player(3, 300, 1)] }, ctx(later));
  assert.equal(result.state.phase, 'offering');
  assert.equal(result.state.partnerId, ID(3));
});

test('updateFreshness only moves changedAt when the beat changes', () => {
  const first = mm.updateFreshness({}, [player(1, 1, 0)], 100);
  assert.deepEqual(first[ID(1)], { beat: 0, changedAt: 100 });
  const same = mm.updateFreshness(first, [player(1, 1, 0)], 500);
  assert.equal(same[ID(1)].changedAt, 100);
  const moved = mm.updateFreshness(same, [player(1, 1, 1)], 900);
  assert.equal(moved[ID(1)].changedAt, 900);
  assert.deepEqual(mm.updateFreshness(moved, [], 1000), {}, 'players that left are forgotten');
});

test('createMatchmaker validates its options with clear errors', () => {
  const client = { channel() {} };
  assert.throws(() => mm.createMatchmaker(), /Supabase client is required/);
  assert.throws(() => mm.createMatchmaker({ client, selfId: 'Bad Id', newCode: () => 'AAAAA' }), /selfId/);
  assert.throws(() => mm.createMatchmaker({ client, selfId: ID(1) }), /newCode/);
});
