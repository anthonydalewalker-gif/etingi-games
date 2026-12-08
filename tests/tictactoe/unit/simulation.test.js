'use strict';
// Randomised simulation: many players run the real reducer over a lossy, reordering "network" with delayed presence.
// Invariants: nobody is matched twice, both sides of a match agree on the code, and no player is left behind
// when an even number of responsive players is searching.
const test = require('node:test');
const assert = require('node:assert/strict');
const mm = require('../../../tictactoe/matchmaking.js');

function prng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
const ID = (n) => 'sim' + String(n).padStart(3, '0');

function simulate({ seed, players, joinSpreadMs, presenceLagMs, messageLagMs, dropRate, zombies = 0, durationMs = 60000 }) {
  const rand = prng(seed);
  const between = (lo, hi) => lo + rand() * (hi - lo);
  let codeCounter = 0;
  const newCode = () => 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'[(codeCounter++) % 31].repeat(5);
  const agents = [];
  for (let n = 0; n < players; n++) {
    const joinedAt = 1000 + Math.floor(between(0, joinSpreadMs));
    agents.push({ id: ID(n), joinedAt, state: mm.initialState(ID(n), joinedAt), present: true, zombie: n < zombies,
      beat: 0, matched: null, pendingViews: [] });
  }
  const queue = []; // { at, run }
  const at = (time, run) => queue.push({ at: time, run });
  const view = (now) => agents.filter((a) => a.present && now >= a.joinedAt)
    .map((a) => ({ id: a.id, joinedAt: a.joinedAt, beat: a.beat }));

  function apply(agent, event, now) {
    if (agent.zombie || agent.matched) return;
    const result = mm.reduce(agent.state, event, { now, newCode });
    agent.state = result.state;
    result.effects.forEach((effect) => {
      if (effect.kind === 'send') {
        if (rand() < dropRate) return;
        const target = agents.find((a) => a.id === effect.message.to);
        const message = mm.validateMessage(effect.message, effect.message.to);
        if (target && message) at(now + between(5, messageLagMs), (t) => apply(target, { type: 'message', message }, t));
      } else if (effect.kind === 'matched') {
        agent.matched = { role: effect.role, code: effect.code, partnerId: effect.partnerId };
        agent.present = false; // leaves the lobby
      }
    });
  }
  function publishPresence(now) {
    agents.forEach((agent) => {
      const snapshot = view(now);
      at(now + between(1, presenceLagMs), (t) => apply(agent, { type: 'presence', players: snapshot }, t));
    });
  }
  agents.forEach((a) => {
    for (let t = a.joinedAt; t < durationMs; t += 5000) at(t, (now) => { if (a.present && !a.zombie) a.beat += 1; publishPresence(now); });
  });
  for (let t = 0; t < durationMs; t += 1000) at(t, (now) => agents.forEach((a) => apply(a, { type: 'tick' }, now)));
  agents.filter((a) => a.zombie).forEach((a) => { a.beat = 0; }); // zombies: present but silent forever
  for (let i = 0; i < queue.length || queue.length; i++) {
    queue.sort((x, y) => x.at - y.at);
    const next = queue.shift();
    if (!next || next.at > durationMs) break;
    next.run(next.at);
  }
  return agents;
}

/**
 * Every guest must have a host that agrees on the code (a guest never joins a room nobody hosts).
 * With a lossy network a host may be left "dangling" when its confirm is lost; the UI's room timeout re-queues it,
 * so that is only tolerated when `allowDanglingHosts` is set.
 */
function checkInvariants(agents, { allowDanglingHosts = false } = {}) {
  const byId = new Map(agents.map((a) => [a.id, a]));
  const guestsPerHost = new Map();
  agents.filter((a) => a.matched).forEach((a) => {
    const partner = byId.get(a.matched.partnerId);
    assert.ok(partner && !partner.zombie, `${a.id} matched with a missing or silent player`);
    if (a.matched.role === 'guest') {
      assert.ok(partner.matched && partner.matched.role === 'host', `${a.id} guest has no host`);
      assert.equal(partner.matched.partnerId, a.id, 'a guest\'s host must be hosting for that guest');
      assert.equal(partner.matched.code, a.matched.code, 'partners must agree on the room code');
      guestsPerHost.set(partner.id, (guestsPerHost.get(partner.id) || 0) + 1);
    } else if (!allowDanglingHosts) {
      assert.ok(partner.matched && partner.matched.partnerId === a.id, `${a.id} host is dangling`);
    }
  });
  guestsPerHost.forEach((count, host) => assert.equal(count, 1, `${host} was given ${count} guests`));
}

test('simulation: 2..9 responsive players always end up in complete pairs, never double-paired', () => {
  for (let seed = 1; seed <= 120; seed++) {
    const players = 2 + (seed % 8);
    const agents = simulate({ seed, players, joinSpreadMs: seed % 3 === 0 ? 5 : 4000, presenceLagMs: 1500, messageLagMs: 800, dropRate: 0 });
    checkInvariants(agents);
    const matched = agents.filter((a) => a.matched).length;
    assert.equal(matched, players - (players % 2), `seed ${seed}: ${players} players -> ${matched} matched`);
  }
});

test('simulation: with 5% message loss no guest is double-paired and nearly everyone is eventually paired', () => {
  let unmatchedTotal = 0;
  for (let seed = 200; seed < 260; seed++) {
    const players = 2 + (seed % 7);
    const agents = simulate({ seed, players, joinSpreadMs: 3000, presenceLagMs: 1200, messageLagMs: 600, dropRate: 0.05, durationMs: 90000 });
    checkInvariants(agents, { allowDanglingHosts: true });
    unmatchedTotal += players - (players % 2) - agents.filter((a) => a.matched).length;
  }
  assert.ok(unmatchedTotal <= 10, `dropped messages recover through timeouts and re-offers (left unmatched: ${unmatchedTotal})`);
});

test('simulation: silent zombie players in the lobby do not block responsive players', () => {
  for (let seed = 300; seed < 340; seed++) {
    const agents = simulate({ seed, players: 6, zombies: 2, joinSpreadMs: 2000, presenceLagMs: 800, messageLagMs: 500, dropRate: 0, durationMs: 90000 });
    checkInvariants(agents);
    assert.equal(agents.filter((a) => a.matched).length, 4, `seed ${seed}: 4 live players should pair up`);
  }
});
