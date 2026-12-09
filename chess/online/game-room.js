/**
 * GameRoom: one casual guest game over the Realtime channel "chess:<CODE>".
 *
 * Roles: the host created the room (or was the lower id in Quick Match). The guest sends `hello`
 * until the host answers `start` with the colors, round number and moves so far (this also resyncs a
 * guest that reconnects). Both sides keep their own rules engine and accept a move only if it comes
 * from the opponent, is for the current round and ply, is that player's turn and is legal.
 *
 * Events passed to onEvent(evt):
 *   { type: 'start', color, round, moves, opponentId }   new round (or a resync)
 *   { type: 'move', move, ply }                          validated opponent move
 *   { type: 'over', winner: 'w'|'b'|'draw', reason, by } game finished
 *   { type: 'opponent-away' | 'opponent-back' | 'opponent-left' | 'rematch-requested' }
 *   { type: 'not-found' }  (guest: nobody answered)      { type: 'full' } (room already has two players)
 *   { type: 'status', status }                           Realtime channel status
 */
import { openChannel } from '../../shared/etingi-realtime.js';
import { checkMove, cleanMove, colorOf, gameResult, newId, parseMessage, pickColors, roomChannel } from './protocol.js';

const HELLO_EVERY_MS = 1500;
const other = (c) => (c === 'w' ? 'b' : 'w');

export class GameRoom {
  /**
   * @param {object} opts
   * @param {object} opts.client        Supabase client
   * @param {function} opts.Chess       chess.js Chess class (the rules engine)
   * @param {string} opts.code          room code
   * @param {boolean} opts.host         true if this side created the room
   * @param {function} opts.onEvent     event callback (see above)
   * @param {string} [opts.id]          this player's id
   * @param {string} [opts.opponentId]  known opponent (Quick Match)
   * @param {string} [opts.white]       id that plays white (Quick Match); otherwise the host picks
   * @param {number} [opts.joinTimeoutMs]  guest: give up after this long without a host
   * @param {number} [opts.leaveGraceMs]   how long an opponent may be gone before they count as left
   */
  constructor(opts) {
    const { client, Chess, code, host, onEvent } = opts;
    if (!client || !Chess || typeof onEvent !== 'function') throw new Error('GameRoom needs client, Chess and onEvent');
    this.channelName = roomChannel(code); // validates the code
    Object.assign(this, {
      client,
      code,
      host: !!host,
      onEvent,
      id: opts.id || newId(),
      opponentId: opts.opponentId || null,
      presetWhite: opts.white || null,
      random: opts.random || Math.random,
      joinTimeoutMs: opts.joinTimeoutMs ?? 12000,
      leaveGraceMs: opts.leaveGraceMs ?? 10000,
      openChannelFn: opts.openChannelFn || openChannel,
    });
    this.game = new Chess();
    this.colors = null;
    this.round = 0;
    this.moves = [];
    this.result = null;
    this.rematch = { me: false, them: false };
    this.opponentPresent = false;
    this.opponentGone = false;
    this.awayNotified = false;
    this.seenInPresence = false;
    this.awaitingStart = false;
    this.timers = {};
  }

  get color() {
    return colorOf(this.colors, this.id);
  }

  get started() {
    return !!this.colors;
  }

  open() {
    if (this.channel) return;
    this.channel = this.openChannelFn(this.client, this.channelName, {
      key: this.id,
      meta: { role: this.host ? 'host' : 'guest', at: Date.now() },
      onMessage: (raw) => this.handle(parseMessage(raw)),
      onSync: (state) => this.onPresence(state),
      onStatus: (status) => {
        this.emit({ type: 'status', status });
        if (status === 'SUBSCRIBED' && !this.host) this.sayHello();
      },
    });
    if (!this.host) {
      this.timers.join = setTimeout(() => !this.started && this.emit({ type: 'not-found' }), this.joinTimeoutMs);
    }
  }

  /** Re-subscribe after the phone woke up (the guest then re-announces itself and resyncs). */
  reconnect() {
    this.channel?.reconnect();
  }

  /** Leave the room for good. */
  async leave() {
    Object.values(this.timers).forEach((t) => clearTimeout(t));
    const ch = this.channel;
    this.channel = null;
    if (!ch) return;
    await ch.send({ t: 'bye', sid: this.id });
    await ch.close();
  }

  /**
   * Validates and plays this player's move, then sends it.
   * @returns {boolean} false if the move was rejected
   */
  playLocal(move) {
    const ply = this.moves.length;
    const check = this.started && !this.result ? checkMove(this.game, ply, { ...move, ply }, this.color) : { ok: false };
    if (!check.ok) return false;
    this.apply(move);
    this.send({ t: 'move', round: this.round, ply, ...cleanMove(move) });
    this.checkOver();
    return true;
  }

  resign() {
    if (!this.started || this.result) return;
    this.send({ t: 'resign', round: this.round });
    this.finish({ winner: other(this.color), reason: 'resignation', by: 'me' });
  }

  requestRematch() {
    if (!this.result || this.opponentGone) return;
    this.rematch.me = true;
    this.send({ t: 'rematch', round: this.round });
    this.maybeRestart();
  }

  // ---------- internals ----------

  emit(evt) {
    try {
      this.onEvent(evt);
    } catch (e) {
      console.error('[chess-room] event handler failed', e);
    }
  }

  send(msg) {
    return this.channel ? this.channel.send({ ...msg, sid: this.id }) : Promise.resolve('closed');
  }

  apply(move) {
    this.game.move(cleanMove(move));
    this.moves.push(cleanMove(move));
  }

  checkOver() {
    const res = gameResult(this.game);
    if (res) this.finish({ ...res, by: null });
  }

  finish(result) {
    if (this.result) return;
    this.result = result;
    this.emit({ type: 'over', ...result });
  }

  /** Guest: announce ourselves until the host answers with `start`. */
  sayHello() {
    this.awaitingStart = true;
    clearTimeout(this.timers.hello);
    const tick = () => {
      if (!this.awaitingStart || !this.channel) return;
      this.send({ t: 'hello' });
      this.timers.hello = setTimeout(tick, HELLO_EVERY_MS);
    };
    tick();
  }

  handle(msg) {
    if (!msg) return;
    const fromOpponent = msg.sid === this.opponentId;
    switch (msg.t) {
      case 'hello':
        return this.host && this.onHello(msg);
      case 'start':
        return !this.host && msg.to === this.id && this.onStart(msg);
      case 'full':
        return !this.host && msg.to === this.id && !this.started && this.onFull();
      case 'move':
        return fromOpponent && this.onMove(msg);
      case 'resign':
        return fromOpponent && msg.round === this.round && this.finish({ winner: this.color, reason: 'resignation', by: 'opponent' });
      case 'rematch':
        return fromOpponent && this.onRematch(msg);
      case 'bye':
        return fromOpponent && this.markLeft();
      default:
    }
  }

  onFull() {
    this.awaitingStart = false;
    clearTimeout(this.timers.hello);
    clearTimeout(this.timers.join);
    this.emit({ type: 'full' });
  }

  onHello(msg) {
    if (this.opponentId && msg.sid !== this.opponentId) {
      this.send({ t: 'full', to: msg.sid });
      return;
    }
    const first = !this.started;
    this.opponentId = msg.sid;
    if (first) {
      this.colors = this.presetWhite
        ? { w: this.presetWhite, b: this.presetWhite === this.id ? this.opponentId : this.id }
        : pickColors(this.id, this.opponentId, this.random);
    }
    this.sendStart();
    if (first) this.emitStart();
    this.onPresence(this.channel.presence());
  }

  sendStart() {
    this.send({ t: 'start', to: this.opponentId, w: this.colors.w, b: this.colors.b, round: this.round, moves: this.moves });
  }

  emitStart() {
    this.emit({ type: 'start', color: this.color, round: this.round, moves: this.moves.slice(), opponentId: this.opponentId });
  }

  onStart(msg) {
    if (this.opponentId && msg.sid !== this.opponentId) return;
    if (colorOf({ w: msg.w, b: msg.b }, this.id) === null || colorOf({ w: msg.w, b: msg.b }, msg.sid) === null) return;
    if (msg.round < this.round) return;
    const same = this.started && msg.round === this.round && sameMoves(msg.moves, this.moves);
    this.awaitingStart = false;
    clearTimeout(this.timers.hello);
    clearTimeout(this.timers.join);
    this.opponentId = msg.sid;
    this.onPresence(this.channel.presence());
    if (same) return;
    const game = this.replay(msg.moves);
    if (!game) return; // host sent an impossible move list: keep our state
    Object.assign(this, { game, colors: { w: msg.w, b: msg.b }, round: msg.round, moves: msg.moves.map(cleanMove) });
    this.result = null;
    this.rematch = { me: false, them: false };
    this.emitStart();
    this.checkOver();
  }

  replay(moves) {
    const game = new this.game.constructor();
    for (const m of moves) {
      try {
        game.move(cleanMove(m));
      } catch {
        return null;
      }
    }
    return game;
  }

  onMove(msg) {
    if (msg.round !== this.round || this.result) return;
    if (msg.ply < this.moves.length) return; // duplicate
    if (msg.ply > this.moves.length) {
      if (!this.host) this.sayHello(); // we missed something: ask the host for the full state
      return;
    }
    const check = checkMove(this.game, this.moves.length, msg, colorOf(this.colors, msg.sid));
    if (!check.ok) {
      console.warn('[chess-room] ignored move:', check.reason);
      return;
    }
    this.apply(msg);
    this.emit({ type: 'move', move: cleanMove(msg), ply: msg.ply });
    this.checkOver();
  }

  onRematch(msg) {
    if (msg.round !== this.round || !this.result) return;
    if (!this.rematch.them) this.emit({ type: 'rematch-requested' });
    this.rematch.them = true;
    this.maybeRestart();
  }

  maybeRestart() {
    if (!this.host || !this.rematch.me || !this.rematch.them) return;
    this.round += 1;
    this.colors = { w: this.colors.b, b: this.colors.w };
    this.game = new this.game.constructor();
    this.moves = [];
    this.result = null;
    this.rematch = { me: false, them: false };
    this.sendStart();
    this.emitStart();
  }

  onPresence(state) {
    if (!this.opponentId) return;
    const present = Object.prototype.hasOwnProperty.call(state, this.opponentId);
    if (present) this.seenInPresence = true;
    if (this.seenInPresence) this.setOpponentPresence(present); // ignore syncs from before they joined
  }

  setOpponentPresence(present) {
    if (this.opponentGone || present === this.opponentPresent) return;
    this.opponentPresent = present;
    clearTimeout(this.timers.leave);
    if (present) {
      if (this.awayNotified) this.emit({ type: 'opponent-back' });
      this.awayNotified = false;
      return;
    }
    this.awayNotified = true;
    this.emit({ type: 'opponent-away' });
    this.timers.leave = setTimeout(() => this.markLeft(), this.leaveGraceMs);
  }

  markLeft() {
    if (this.opponentGone) return;
    this.opponentGone = true;
    clearTimeout(this.timers.leave);
    this.emit({ type: 'opponent-left' });
  }
}

function sameMoves(a, b) {
  return a.length === b.length && a.every((m, i) => m.from === b[i].from && m.to === b[i].to && (m.promotion || null) === b[i].promotion);
}
