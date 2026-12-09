/**
 * Quick Match: pairs two guests waiting in the "chess:lobby" presence channel.
 *
 * Every waiting player tracks { status: 'waiting' }. On each presence sync the sorted ids are paired
 * (0-1, 2-3, ...). The lower id of a pair is the host: it sends an `offer` with a fresh room code and
 * the color assignment; the partner answers `accept`, and both leave the lobby for "chess:<CODE>".
 * An unanswered offer expires so a changing lobby can't leave anyone stuck.
 */
import { openChannel } from '../../shared/etingi-realtime.js';
import { LOBBY_CHANNEL, findPartner, newCode, newId, parseMessage, pickColors, waitingPlayers } from './protocol.js';

const OFFER_TIMEOUT_MS = 4000;
const OFFER_VALID_MS = 10000;

export class QuickMatch {
  /**
   * @param {object} opts
   * @param {object} opts.client     Supabase client
   * @param {string} [opts.id]       this player's id
   * @param {function} opts.onMatched ({ id, code, color, white, host, opponentId }) => void, called once
   * @param {function} [opts.onStatus] (realtimeStatus) => void
   * @param {function} [opts.random]  random source for colors (tests)
   */
  constructor({ client, id = newId(), onMatched, onStatus, random = Math.random, openChannelFn = openChannel }) {
    if (!client || typeof onMatched !== 'function') throw new Error('QuickMatch needs a client and onMatched');
    Object.assign(this, { client, id, onMatched, onStatus, random, openChannelFn });
    this.channel = null;
    this.pending = null; // offer we are waiting on: { to, code, white }
    this.offers = new Map(); // code -> { to, white, at } for late accepts
    this.done = false;
    this.timer = null;
  }

  start() {
    if (this.channel) return;
    this.channel = this.openChannelFn(this.client, LOBBY_CHANNEL, {
      key: this.id,
      meta: { status: 'waiting', at: Date.now() },
      onSync: () => this.evaluate(),
      onMessage: (raw) => this.handle(parseMessage(raw)),
      onStatus: this.onStatus,
    });
  }

  /** Leaves the lobby without a match. */
  cancel() {
    this.done = true;
    return this.stop();
  }

  /** Re-subscribe after the phone woke up. */
  reconnect() {
    this.channel?.reconnect();
  }

  stop() {
    clearTimeout(this.timer);
    const ch = this.channel;
    this.channel = null;
    return ch ? ch.close() : Promise.resolve();
  }

  evaluate() {
    if (this.done || this.pending || !this.channel) return;
    const pair = findPartner(waitingPlayers(this.channel.presence()), this.id);
    if (!pair || !pair.iAmHost) return;
    const code = newCode();
    const white = pickColors(this.id, pair.partner, this.random).w;
    this.pending = { to: pair.partner, code, white };
    this.offers.set(code, { to: pair.partner, white, at: Date.now() });
    this.channel.send({ t: 'offer', sid: this.id, to: pair.partner, code, white });
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.pending = null;
      this.evaluate();
    }, OFFER_TIMEOUT_MS);
  }

  handle(msg) {
    if (!msg || this.done || msg.to !== this.id) return;
    if (msg.t === 'offer') this.onOffer(msg);
    else if (msg.t === 'accept') this.onAccept(msg);
  }

  async onOffer(msg) {
    // We are hosting our own offer: ignore; the other side's offer will expire.
    if (this.pending) return;
    if (msg.white !== this.id && msg.white !== msg.sid) return;
    this.done = true;
    await this.channel?.send({ t: 'accept', sid: this.id, to: msg.sid, code: msg.code });
    this.finish({ code: msg.code, white: msg.white, host: false, opponentId: msg.sid });
  }

  onAccept(msg) {
    const offer = this.offers.get(msg.code);
    if (!offer || offer.to !== msg.sid || Date.now() - offer.at > OFFER_VALID_MS) return;
    this.done = true;
    this.finish({ code: msg.code, white: offer.white, host: true, opponentId: msg.sid });
  }

  finish(match) {
    this.stop();
    this.onMatched({ ...match, id: this.id, color: match.white === this.id ? 'w' : 'b' });
  }
}
