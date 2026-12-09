/**
 * Guest online chess: pure protocol helpers (no network, no DOM).
 *
 * Channels:  "chess:lobby" (Quick Match presence + offers) and "chess:<CODE>" (one game room).
 * Every broadcast payload is a plain object { t: <type>, sid: <sender playerId>, ... } and is checked
 * with parseMessage() before use, so malformed or hostile payloads are dropped.
 */

export const LOBBY_CHANNEL = 'chess:lobby';
export const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O/1/I/L look-alikes
export const CODE_LENGTH = 5;

const ID_RE = /^[a-z0-9]{8,32}$/;
const SQUARE_RE = /^[a-h][1-8]$/;
const PROMOTIONS = new Set(['q', 'r', 'b', 'n']);
const COLORS = new Set(['w', 'b']);
const MAX_PLIES = 1000;

/** Channel name for a game room. Throws on an invalid code. */
export function roomChannel(code) {
  if (!isValidCode(code)) throw new Error(`Invalid room code: ${code}`);
  return `chess:${code}`;
}

/** Random player id (lowercase base-36, 16 chars). */
export function newId(randomValues = defaultRandomValues) {
  return Array.from(randomValues(16), (n) => (n % 36).toString(36)).join('');
}

/** Random, easy-to-read room code. */
export function newCode(randomValues = defaultRandomValues) {
  return Array.from(randomValues(CODE_LENGTH), (n) => CODE_CHARS[n % CODE_CHARS.length]).join('');
}

/** Upper-cases and strips anything that is not a code character ("ab c-12" -> "ABC12"). */
export function normalizeCode(input) {
  return String(input ?? '')
    .toUpperCase()
    .split('')
    .filter((ch) => CODE_CHARS.includes(ch))
    .join('')
    .slice(0, CODE_LENGTH);
}

export function isValidCode(code) {
  return typeof code === 'string' && code.length === CODE_LENGTH && [...code].every((ch) => CODE_CHARS.includes(ch));
}

export function isValidId(id) {
  return typeof id === 'string' && ID_RE.test(id);
}

/**
 * Ids of players waiting in the lobby, sorted, from a Supabase presenceState() object
 * ({ [key]: [{ status, ... }] }).
 */
export function waitingPlayers(presenceState) {
  return Object.entries(presenceState || {})
    .filter(([id, metas]) => isValidId(id) && Array.isArray(metas) && metas.some((m) => m && m.status === 'waiting'))
    .map(([id]) => id)
    .sort();
}

/**
 * Deterministic pairing: sort waiting ids and pair neighbours (0-1, 2-3, ...).
 * The lower id of a pair is the host (it creates the room and picks colors).
 * Returns { partner, iAmHost } or null when this player has no partner yet.
 */
export function findPartner(sortedIds, myId) {
  const i = sortedIds.indexOf(myId);
  if (i < 0) return null;
  const partner = sortedIds[i % 2 === 0 ? i + 1 : i - 1];
  if (!partner) return null;
  return { partner, iAmHost: myId < partner };
}

/** Picks who plays white. Returns { w: id, b: id }. */
export function pickColors(idA, idB, random = Math.random) {
  return random() < 0.5 ? { w: idA, b: idB } : { w: idB, b: idA };
}

/** Color ('w' | 'b') of a player given a { w, b } assignment, or null. */
export function colorOf(colors, id) {
  if (!colors) return null;
  if (colors.w === id) return 'w';
  if (colors.b === id) return 'b';
  return null;
}

function isMove(m) {
  return (
    m &&
    SQUARE_RE.test(m.from) &&
    SQUARE_RE.test(m.to) &&
    (m.promotion === undefined || m.promotion === null || PROMOTIONS.has(m.promotion))
  );
}

/** Normalises a move to { from, to, promotion|null }. Assumes isMove(m). */
export function cleanMove(m) {
  return { from: m.from, to: m.to, promotion: m.promotion || null };
}

const isRound = (n) => Number.isInteger(n) && n >= 0 && n < 10000;
const isPly = (n) => Number.isInteger(n) && n >= 0 && n < MAX_PLIES;

const VALIDATORS = {
  offer: (m) => isValidId(m.to) && isValidCode(m.code) && isValidId(m.white),
  accept: (m) => isValidId(m.to) && isValidCode(m.code),
  hello: () => true,
  start: (m) =>
    isValidId(m.to) &&
    isValidId(m.w) &&
    isValidId(m.b) &&
    m.w !== m.b &&
    isRound(m.round) &&
    Array.isArray(m.moves) &&
    m.moves.length < MAX_PLIES &&
    m.moves.every(isMove),
  full: (m) => isValidId(m.to),
  move: (m) => isRound(m.round) && isPly(m.ply) && isMove(m),
  resign: (m) => isRound(m.round),
  rematch: (m) => isRound(m.round),
  bye: () => true,
};

/** Returns the message if it is well-formed, otherwise null. */
export function parseMessage(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const check = VALIDATORS[raw.t];
  if (!check || !isValidId(raw.sid)) return null;
  return check(raw) ? raw : null;
}

/**
 * Checks a move against the rules engine (a chess.js Chess instance) without changing it.
 * @param {object} game     chess.js instance holding the current position
 * @param {number} plyCount moves already played this round
 * @param {object} move     { ply, from, to, promotion }
 * @param {string} color    color of the player who sent the move
 * @returns {{ok: true} | {ok: false, reason: string}}
 */
export function checkMove(game, plyCount, move, color) {
  if (!COLORS.has(color)) return { ok: false, reason: 'not a player' };
  if (!isMove(move)) return { ok: false, reason: 'malformed move' };
  if (game.isGameOver()) return { ok: false, reason: 'game over' };
  if (move.ply !== plyCount) return { ok: false, reason: 'wrong ply' };
  if (game.turn() !== color) return { ok: false, reason: 'out of turn' };
  const want = cleanMove(move);
  const legal = game
    .moves({ verbose: true })
    .some((m) => m.from === want.from && m.to === want.to && (m.promotion || null) === want.promotion);
  return legal ? { ok: true } : { ok: false, reason: 'illegal move' };
}

/** Why a finished game ended, from the engine's point of view: { winner: 'w'|'b'|'draw', reason }. */
export function gameResult(game) {
  if (game.isCheckmate()) return { winner: game.turn() === 'w' ? 'b' : 'w', reason: 'checkmate' };
  if (game.isStalemate()) return { winner: 'draw', reason: 'stalemate' };
  if (game.isInsufficientMaterial()) return { winner: 'draw', reason: 'insufficient material' };
  if (game.isThreefoldRepetition()) return { winner: 'draw', reason: 'threefold repetition' };
  if (game.isDraw()) return { winner: 'draw', reason: '50-move rule' };
  return null;
}

function defaultRandomValues(n) {
  return globalThis.crypto.getRandomValues(new Uint32Array(n));
}
