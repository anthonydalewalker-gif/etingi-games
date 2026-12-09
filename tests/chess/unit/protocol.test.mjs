import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from '../../../chess/vendor/chess.js';
import {
  checkMove,
  findPartner,
  gameResult,
  isValidCode,
  newCode,
  newId,
  normalizeCode,
  parseMessage,
  pickColors,
  roomChannel,
  waitingPlayers,
} from '../../../chess/online/protocol.js';

const ID_A = 'aaaaaaaaaaaaaaaa';
const ID_B = 'bbbbbbbbbbbbbbbb';

test('codes: generated codes are valid and normalisation strips junk', () => {
  for (let i = 0; i < 50; i++) assert.ok(isValidCode(newCode()));
  assert.equal(normalizeCode(' ab-c 2x9 '), 'ABC2X');
  assert.equal(normalizeCode(null), '');
  assert.ok(!isValidCode('ABC0O'), '0 and O are not code characters');
  assert.equal(roomChannel('ABCDE'), 'chess:ABCDE');
  assert.throws(() => roomChannel('bad'), /Invalid room code/);
});

test('ids are 16 lowercase base-36 chars', () => {
  assert.match(newId(), /^[a-z0-9]{16}$/);
});

test('waitingPlayers keeps only waiting, valid ids, sorted', () => {
  const state = {
    [ID_B]: [{ status: 'waiting' }],
    [ID_A]: [{ status: 'waiting' }],
    cccccccccccccccc: [{ status: 'playing' }],
    'bad id!': [{ status: 'waiting' }],
  };
  assert.deepEqual(waitingPlayers(state), [ID_A, ID_B]);
  assert.deepEqual(waitingPlayers(undefined), []);
});

test('findPartner pairs neighbours, lower id hosts, odd one out waits', () => {
  const ids = ['a1aaaaaa', 'b2bbbbbb', 'c3cccccc'];
  assert.deepEqual(findPartner(ids, 'a1aaaaaa'), { partner: 'b2bbbbbb', iAmHost: true });
  assert.deepEqual(findPartner(ids, 'b2bbbbbb'), { partner: 'a1aaaaaa', iAmHost: false });
  assert.equal(findPartner(ids, 'c3cccccc'), null);
  assert.equal(findPartner(ids, 'zzzzzzzz'), null);
});

test('pickColors uses the random source', () => {
  assert.deepEqual(pickColors(ID_A, ID_B, () => 0.1), { w: ID_A, b: ID_B });
  assert.deepEqual(pickColors(ID_A, ID_B, () => 0.9), { w: ID_B, b: ID_A });
});

test('parseMessage accepts good payloads and rejects bad ones', () => {
  assert.ok(parseMessage({ t: 'move', sid: ID_A, round: 0, ply: 0, from: 'e2', to: 'e4', promotion: null }));
  assert.equal(parseMessage({ t: 'move', sid: ID_A, round: 0, ply: 0, to: 'e4' }), null, 'move needs both squares');
  assert.ok(parseMessage({ t: 'hello', sid: ID_A }));
  assert.equal(parseMessage({ t: 'hello', sid: 'x' }), null, 'bad sender id');
  assert.equal(parseMessage({ t: 'nope', sid: ID_A }), null, 'unknown type');
  assert.equal(parseMessage('hello'), null);
  assert.equal(parseMessage({ t: 'start', sid: ID_A, to: ID_B, w: ID_A, b: ID_A, round: 0, moves: [] }), null, 'same player both colors');
  assert.ok(parseMessage({ t: 'start', sid: ID_A, to: ID_B, w: ID_A, b: ID_B, round: 0, moves: [{ from: 'e2', to: 'e4' }] }));
  assert.equal(parseMessage({ t: 'start', sid: ID_A, to: ID_B, w: ID_A, b: ID_B, round: 0, moves: [{ from: 'e2', to: 'z9' }] }), null);
  assert.equal(parseMessage({ t: 'resign', sid: ID_A, round: -1 }), null);
});

test('checkMove: legal, out of turn, wrong ply, illegal, promotion', () => {
  const g = new Chess();
  const mv = (from, to, ply, promotion) => ({ from, to, ply, promotion });
  assert.deepEqual(checkMove(g, 0, mv('e2', 'e4', 0), 'w'), { ok: true });
  assert.equal(checkMove(g, 0, mv('e7', 'e5', 0), 'b').reason, 'out of turn');
  assert.equal(checkMove(g, 0, mv('e2', 'e4', 1), 'w').reason, 'wrong ply');
  assert.equal(checkMove(g, 0, mv('e2', 'e5', 0), 'w').reason, 'illegal move');
  assert.equal(checkMove(g, 0, mv('e2', 'e4', 0), 'x').reason, 'not a player');
  assert.equal(checkMove(g, 0, { from: 'e2', to: 'e9', ply: 0 }, 'w').reason, 'malformed move');
  const p = new Chess('8/P6k/8/8/8/8/8/K7 w - - 0 1');
  assert.equal(checkMove(p, 0, mv('a7', 'a8', 0), 'w').reason, 'illegal move', 'promotion piece required');
  assert.deepEqual(checkMove(p, 0, mv('a7', 'a8', 0, 'q'), 'w'), { ok: true });
});

test('gameResult reports checkmate and stalemate', () => {
  const g = new Chess();
  ['f3', 'e5', 'g4', 'Qh4#'].forEach((m) => g.move(m));
  assert.deepEqual(gameResult(g), { winner: 'b', reason: 'checkmate' });
  assert.deepEqual(gameResult(new Chess('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1')), { winner: 'draw', reason: 'stalemate' });
  assert.equal(gameResult(new Chess()), null);
});
