/*!
 * Tic-Tac-Toe Quick Match: matchmaking over Supabase Realtime presence + broadcast (no tables, no auth).
 *
 * Architecture
 *   1. Pure logic (no timers, no network): parsePresence, validateMessage, chooseOfferTarget, reduce, ...
 *      `reduce(state, event, ctx)` returns `{ state, effects }`, so every race can be unit-tested.
 *   2. createMatchmaker(): the only part that touches Realtime. It feeds events into reduce() and runs the effects.
 *
 * Protocol (lobby channel, broadcast event "mm", presence key = player id):
 *   presence  { id, joinedAt, beat }   beat increases every few seconds so peers can drop players that went silent
 *   offer     { t, from, to, code, joinedAt }   oldest eligible player (host) -> next oldest (guest)
 *   ack       { t, from, to, code }              guest accepts the offer
 *   confirm   { t, from, to, code }              host confirms; BOTH sides now leave the lobby and use room ttt:<code>
 *   cancel    { t, from, to }                    either side backs out
 * Only the oldest eligible player ever offers, a player holds one pending offer at a time, and the host only
 * commits after an ack, so two players can never both host or be double-paired.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TttMatchmaking = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var LOBBY_CHANNEL = 'ttt-lobby';
  var BROADCAST_EVENT = 'mm';
  var ROOM_CODE_PATTERN = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{5}$/;
  var PLAYER_ID_PATTERN = /^[a-z0-9]{6,40}$/;
  var MESSAGE_TYPES = ['offer', 'ack', 'confirm', 'cancel'];
  var DEFAULT_TIMING = {
    offerTimeoutMs: 5000,   // host: give up on a partner that never acks
    acceptTimeoutMs: 5000,  // guest: give up on a host that never confirms
    cooldownMs: 15000,      // don't re-pair with a player that just failed us
    staleMs: 15000,         // a player whose beat has not changed for this long is treated as gone
    beatMs: 5000,           // how often we refresh our presence
    tickMs: 1000,           // how often timeouts are evaluated
    connectTimeoutMs: 12000 // lobby unreachable for this long -> error
  };

  /* ---------------- pure helpers ---------------- */

  function isPlayerId(value) { return typeof value === 'string' && PLAYER_ID_PATTERN.test(value); }
  function isRoomCode(value) { return typeof value === 'string' && ROOM_CODE_PATTERN.test(value); }
  function isTimestamp(value) { return typeof value === 'number' && isFinite(value) && value > 0; }

  /** Oldest first; ties broken by id so every client orders players identically. */
  function compareSeniority(a, b) {
    if (a.joinedAt !== b.joinedAt) return a.joinedAt - b.joinedAt;
    if (a.id === b.id) return 0;
    return a.id < b.id ? -1 : 1;
  }

  /** Turn Supabase's presenceState() ({ key: [meta, ...] }) into a list of valid players. Bad entries are dropped. */
  function parsePresence(presenceState) {
    var players = [];
    if (!presenceState || typeof presenceState !== 'object') return players;
    Object.keys(presenceState).forEach(function (key) {
      var metas = presenceState[key];
      var meta = Array.isArray(metas) ? metas[metas.length - 1] : null;
      if (!meta || meta.id !== key || !isPlayerId(key)) return;
      if (!isTimestamp(meta.joinedAt)) return;
      var beat = typeof meta.beat === 'number' && isFinite(meta.beat) ? meta.beat : 0;
      players.push({ id: key, joinedAt: meta.joinedAt, beat: beat });
    });
    return players;
  }

  /**
   * Validate a raw broadcast payload addressed to `selfId`. Returns a clean message or null.
   * Never trusts shape or types from the network.
   */
  function validateMessage(raw, selfId) {
    if (!raw || typeof raw !== 'object') return null;
    if (MESSAGE_TYPES.indexOf(raw.t) === -1) return null;
    if (!isPlayerId(raw.from) || raw.from === selfId) return null;
    if (raw.to !== selfId) return null;
    var message = { t: raw.t, from: raw.from, to: raw.to };
    if (raw.t !== 'cancel') {
      if (!isRoomCode(raw.code)) return null;
      message.code = raw.code;
    }
    if (raw.t === 'offer') {
      if (!isTimestamp(raw.joinedAt)) return null;
      message.joinedAt = raw.joinedAt;
    }
    return message;
  }

  /** Track when each player's beat last changed *on our clock*, so clock skew between devices never matters. */
  function updateFreshness(previous, players, now) {
    var next = {};
    players.forEach(function (player) {
      var seen = previous[player.id];
      next[player.id] = seen && seen.beat === player.beat ? seen : { beat: player.beat, changedAt: now };
    });
    return next;
  }

  /** Players we may pair with: self, plus others that are fresh and not cooling down. Sorted oldest first. */
  function eligiblePlayers(state, now, timing) {
    return state.players.filter(function (player) {
      if (player.id === state.selfId) return false;
      var seen = state.freshness[player.id];
      var fresh = seen && now - seen.changedAt <= timing.staleMs;
      var cooling = (state.cooldown[player.id] || 0) > now;
      return fresh && !cooling;
    }).concat([{ id: state.selfId, joinedAt: state.joinedAt, beat: 0 }]).sort(compareSeniority);
  }

  /** Only the oldest eligible player offers, and it offers to the next oldest. Everyone else waits. */
  function chooseOfferTarget(selfId, eligible) {
    if (eligible.length < 2 || eligible[0].id !== selfId) return null;
    return eligible[1].id;
  }

  function initialState(selfId, joinedAt) {
    return {
      selfId: selfId, joinedAt: joinedAt,
      phase: 'waiting',   // waiting | offering (we are host) | accepting (we are guest) | matched | cancelled
      partnerId: null, code: null, phaseSince: 0,
      players: [], freshness: {}, cooldown: {}
    };
  }

  function sendEffect(message) { return { kind: 'send', message: message }; }
  function toWaiting(state, coolOffId, now, timing) {
    var cooldown = Object.assign({}, state.cooldown);
    if (coolOffId) cooldown[coolOffId] = now + timing.cooldownMs;
    return Object.assign({}, state, { phase: 'waiting', partnerId: null, code: null, phaseSince: now, cooldown: cooldown });
  }
  function toAccepting(state, offer, now) {
    return Object.assign({}, state, { phase: 'accepting', partnerId: offer.from, code: offer.code, phaseSince: now });
  }

  function expirePending(state, now, timing) {
    var limit = state.phase === 'offering' ? timing.offerTimeoutMs : state.phase === 'accepting' ? timing.acceptTimeoutMs : 0;
    if (!limit || now - state.phaseSince < limit) return { state: state, effects: [] };
    var cancel = sendEffect({ t: 'cancel', from: state.selfId, to: state.partnerId });
    return { state: toWaiting(state, state.partnerId, now, timing), effects: [cancel] };
  }

  /** If we are waiting and are the oldest eligible player, make an offer. */
  function maybeOffer(state, now, ctx, timing) {
    if (state.phase !== 'waiting') return { state: state, effects: [] };
    var target = chooseOfferTarget(state.selfId, eligiblePlayers(state, now, timing));
    if (!target) return { state: state, effects: [] };
    var code = ctx.newCode();
    var offer = { t: 'offer', from: state.selfId, to: target, code: code, joinedAt: state.joinedAt };
    var next = Object.assign({}, state, { phase: 'offering', partnerId: target, code: code, phaseSince: now });
    return { state: next, effects: [sendEffect(offer)] };
  }

  function settle(result, now, ctx, timing) {
    var expired = expirePending(result.state, now, timing);
    var offered = maybeOffer(expired.state, now, ctx, timing);
    return { state: offered.state, effects: result.effects.concat(expired.effects, offered.effects) };
  }

  function onPresence(state, event, now, timing) {
    var next = Object.assign({}, state, {
      players: event.players,
      freshness: updateFreshness(state.freshness, event.players, now)
    });
    var partnerGone = next.phase === 'offering' && !event.players.some(function (p) { return p.id === next.partnerId; });
    // A guest's host may leave presence just before its confirm arrives, so only the host side reacts to a vanished partner.
    return { state: partnerGone ? toWaiting(next, null, now, timing) : next, effects: [] };
  }

  function onOffer(state, offer, now) {
    var ack = sendEffect({ t: 'ack', from: state.selfId, to: offer.from, code: offer.code });
    if (state.phase === 'waiting') return { state: toAccepting(state, offer, now), effects: [ack] };
    if (state.phase === 'accepting' && state.partnerId === offer.from && state.code === offer.code) return { state: state, effects: [ack] };
    if (state.phase === 'offering') {
      var theirs = { id: offer.from, joinedAt: offer.joinedAt };
      var theyAreOlder = compareSeniority(theirs, { id: state.selfId, joinedAt: state.joinedAt }) < 0;
      if (!theyAreOlder) return { state: state, effects: [] };
      // Two would-be hosts: the older one wins. Drop our own offer and accept theirs.
      var withdraw = sendEffect({ t: 'cancel', from: state.selfId, to: state.partnerId });
      return { state: toAccepting(state, offer, now), effects: [withdraw, ack] };
    }
    return { state: state, effects: [] };
  }

  function onAck(state, ack) {
    var expected = state.phase === 'offering' && state.partnerId === ack.from && state.code === ack.code;
    if (!expected) return { state: state, effects: [] };
    return {
      state: Object.assign({}, state, { phase: 'matched' }),
      effects: [
        sendEffect({ t: 'confirm', from: state.selfId, to: ack.from, code: ack.code }),
        { kind: 'matched', role: 'host', code: ack.code, partnerId: ack.from }
      ]
    };
  }

  function onConfirm(state, confirm) {
    var expected = state.phase === 'accepting' && state.partnerId === confirm.from && state.code === confirm.code;
    if (!expected) return { state: state, effects: [] };
    return {
      state: Object.assign({}, state, { phase: 'matched' }),
      effects: [{ kind: 'matched', role: 'guest', code: confirm.code, partnerId: confirm.from }]
    };
  }

  function onCancel(state, cancel, now, timing) {
    var pending = state.phase === 'offering' || state.phase === 'accepting';
    if (!pending || state.partnerId !== cancel.from) return { state: state, effects: [] };
    return { state: toWaiting(state, cancel.from, now, timing), effects: [] };
  }

  function onUserCancel(state) {
    var pending = state.phase === 'offering' || state.phase === 'accepting';
    var effects = pending ? [sendEffect({ t: 'cancel', from: state.selfId, to: state.partnerId })] : [];
    return { state: Object.assign({}, state, { phase: 'cancelled', partnerId: null, code: null }), effects: effects };
  }

  /**
   * The whole matchmaking state machine.
   * event: { type:'presence', players } | { type:'message', message } (already validated) | { type:'tick' } | { type:'cancel' }
   * ctx:   { now:number, newCode:()=>string, timing?:object }
   * Returns { state, effects } where effects are { kind:'send', message } or { kind:'matched', role, code, partnerId }.
   */
  function reduce(state, event, ctx) {
    if (state.phase === 'matched' || state.phase === 'cancelled') return { state: state, effects: [] };
    var timing = Object.assign({}, DEFAULT_TIMING, ctx.timing);
    var now = ctx.now;
    var result;
    switch (event.type) {
      case 'cancel': return onUserCancel(state);
      case 'presence': result = onPresence(state, event, now, timing); break;
      case 'tick': result = { state: state, effects: [] }; break;
      case 'message':
        switch (event.message.t) {
          case 'offer': result = onOffer(state, event.message, now); break;
          case 'ack': result = onAck(state, event.message); break;
          case 'confirm': result = onConfirm(state, event.message); break;
          case 'cancel': result = onCancel(state, event.message, now, timing); break;
          default: result = { state: state, effects: [] };
        }
        break;
      default: result = { state: state, effects: [] };
    }
    if (result.state.phase === 'matched') return result;
    return settle(result, now, ctx, timing);
  }

  /** How many players (including us) are currently searching and responsive. */
  function countSearching(state, now, timing) { return eligiblePlayers(state, now, timing).length; }

  /* ---------------- Realtime wiring ---------------- */

  /**
   * opts: { client (supabase-js), selfId, newCode(), onUpdate(info), onMatch({role,code}), onError(message),
   *         lobbyChannel?, now?, timing? }
   * Returns { start(), cancel(), snapshot() }.
   */
  function createMatchmaker(opts) {
    if (!opts || !opts.client || typeof opts.client.channel !== 'function') throw new Error('createMatchmaker: a Supabase client is required');
    if (!isPlayerId(opts.selfId)) throw new Error('createMatchmaker: selfId must be 6-40 lowercase letters/digits');
    if (typeof opts.newCode !== 'function') throw new Error('createMatchmaker: newCode() is required');
    var client = opts.client;
    var clock = opts.now || Date.now;
    var timing = Object.assign({}, DEFAULT_TIMING, opts.timing);
    var noop = function () {};
    var onUpdate = opts.onUpdate || noop, onMatch = opts.onMatch || noop, onError = opts.onError || noop;
    var state = initialState(opts.selfId, clock());
    var channel = null, subscribed = false, closed = false, beat = 0, unsubscribedSince = clock();
    var tickTimer = null, beatTimer = null, lastInfo = '';

    function snapshot() {
      return { phase: state.phase, online: countSearching(state, clock(), timing), connected: subscribed };
    }
    function notify() {
      var info = snapshot(), key = JSON.stringify(info);
      if (key !== lastInfo) { lastInfo = key; onUpdate(info); }
    }
    function track() {
      beat += 1;
      return channel.track({ id: opts.selfId, joinedAt: state.joinedAt, beat: beat });
    }
    function broadcast(message) {
      if (!channel || !subscribed) return;
      Promise.resolve(channel.send({ type: 'broadcast', event: BROADCAST_EVENT, payload: message })).catch(function (e) {
        console.warn('[ttt-mm] send failed', e);
      });
    }
    function teardown(delayMs) {
      clearInterval(tickTimer); clearInterval(beatTimer);
      var ch = channel; channel = null;
      if (!ch) return;
      setTimeout(function () {
        try { ch.untrack(); } catch (e) { /* already closed */ }
        try { client.removeChannel(ch); } catch (e) { /* already closed */ }
      }, delayMs);
    }
    function fail(message) {
      if (closed) return;
      closed = true; teardown(0); onError(message);
    }
    function dispatch(event) {
      if (closed) return;
      var result = reduce(state, event, { now: clock(), newCode: opts.newCode, timing: timing });
      state = result.state;
      var matched = null;
      result.effects.forEach(function (effect) {
        if (effect.kind === 'send') broadcast(effect.message);
        else if (effect.kind === 'matched') matched = effect;
      });
      if (matched) {
        closed = true; teardown(250); // short delay so the host's confirm leaves the socket first
        onMatch({ role: matched.role, code: matched.code });
        return;
      }
      if (state.phase === 'cancelled') { closed = true; teardown(250); return; }
      notify();
    }
    function onTick() {
      if (!subscribed && clock() - unsubscribedSince > timing.connectTimeoutMs) {
        fail('Could not reach the matchmaking lobby. Check your connection and try again.');
        return;
      }
      dispatch({ type: 'tick' });
    }
    function onStatus(status) {
      if (closed) return;
      if (status === 'SUBSCRIBED') {
        subscribed = true;
        track();
        dispatch({ type: 'presence', players: parsePresence(channel.presenceState()) });
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        if (subscribed) unsubscribedSince = clock();
        subscribed = false;
        notify();
      }
    }

    return {
      start: function () {
        if (channel || closed) throw new Error('createMatchmaker: start() can only be called once');
        channel = client.channel(opts.lobbyChannel || LOBBY_CHANNEL, {
          config: { broadcast: { self: false, ack: false }, presence: { key: opts.selfId } }
        });
        var ch = channel;
        ch.on('broadcast', { event: BROADCAST_EVENT }, function (frame) {
          var message = validateMessage(frame && frame.payload, opts.selfId);
          if (message) dispatch({ type: 'message', message: message });
        });
        ch.on('presence', { event: 'sync' }, function () {
          if (channel === ch) dispatch({ type: 'presence', players: parsePresence(ch.presenceState()) });
        });
        ch.subscribe(onStatus);
        tickTimer = setInterval(onTick, timing.tickMs);
        beatTimer = setInterval(function () { if (subscribed && channel) track(); }, timing.beatMs);
        notify();
      },
      cancel: function () {
        if (closed) return;
        dispatch({ type: 'cancel' }); // reduce() turns this into phase 'cancelled', which tears the channel down
      },
      snapshot: snapshot
    };
  }

  return {
    LOBBY_CHANNEL: LOBBY_CHANNEL, DEFAULT_TIMING: DEFAULT_TIMING,
    isPlayerId: isPlayerId, isRoomCode: isRoomCode, compareSeniority: compareSeniority,
    parsePresence: parsePresence, validateMessage: validateMessage, updateFreshness: updateFreshness,
    eligiblePlayers: eligiblePlayers, chooseOfferTarget: chooseOfferTarget, initialState: initialState,
    reduce: reduce, countSearching: countSearching, createMatchmaker: createMatchmaker
  };
}));
