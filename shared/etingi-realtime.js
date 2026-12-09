/**
 * Etingi Realtime helper (ES module) for guest-only online play.
 *
 * - getRealtimeClient(): one shared anon-key Supabase client per page. supabase-js is loaded from a
 *   local copy first, then from jsdelivr. Only the public anon key is used; no sessions, no tables.
 * - openChannel(): a small wrapper around a Realtime channel using one "msg" broadcast event plus
 *   presence, with automatic re-subscribe after drops (phones suspend background tabs).
 *
 * Usage:
 *   const client = await getRealtimeClient({ url, anonKey, localSrc: 'vendor/supabase.js' });
 *   const ch = openChannel(client, 'chess:lobby', { key: myId, onMessage, onSync, onStatus });
 *   await ch.ready; await ch.track({ status: 'waiting' }); await ch.send({ t: 'hello', from: myId });
 */

const CDN_SRC = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.min.js';
const RETRY_MS = 2000;
let clientPromise = null;

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => {
      s.remove();
      reject(new Error(`Could not load ${src}`));
    };
    document.head.appendChild(s);
  });
}

async function ensureSupabaseLib(localSrc) {
  for (const src of [localSrc, CDN_SRC].filter(Boolean)) {
    if (window.supabase?.createClient) return;
    try {
      await loadScript(src);
    } catch (e) {
      console.warn('[realtime]', e.message);
    }
  }
  if (!window.supabase?.createClient) throw new Error('Could not load the online library. Check your connection.');
}

/** Returns (and caches) a Supabase client for Realtime with the public anon key. */
export function getRealtimeClient({ url, anonKey, localSrc } = {}) {
  if (!url || !anonKey) return Promise.reject(new Error('Online play is not configured.'));
  if (!clientPromise) {
    clientPromise = ensureSupabaseLib(localSrc)
      .then(() =>
        window.supabase.createClient(url, anonKey, {
          auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
          realtime: { params: { eventsPerSecond: 20 } },
        }),
      )
      .catch((e) => {
        clientPromise = null;
        throw e;
      });
  }
  return clientPromise;
}

/**
 * Opens a broadcast + presence channel and keeps it subscribed until close().
 * @param {object} client  Supabase client
 * @param {string} name    channel name, e.g. "chess:ABCDE"
 * @param {object} opts    { key: presence key, meta: presence payload to (re)track on join,
 *                           onMessage(payload), onSync(presenceState), onStatus(status) }
 * @returns {{ready: Promise<void>, send(payload): Promise, track(meta): Promise, presence(): object,
 *            isJoined(): boolean, reconnect(): void, close(): Promise}}
 */
export function openChannel(client, name, { key, meta = null, onMessage, onSync, onStatus } = {}) {
  if (!client || !name || !key) throw new Error('openChannel needs a client, a name and a presence key');
  let ch = null;
  let closed = false;
  let retryTimer = null;
  let currentMeta = meta;
  let markReady;
  const ready = new Promise((resolve) => (markReady = resolve));

  async function subscribe() {
    const old = ch;
    ch = null;
    // supabase-js reuses a channel with the same topic, so the old one must be fully removed first.
    if (old) await client.removeChannel(old).catch(() => {});
    if (closed || ch) return;
    const mine = client.channel(name, { config: { broadcast: { self: false, ack: false }, presence: { key } } });
    ch = mine;
    mine.on('broadcast', { event: 'msg' }, ({ payload }) => ch === mine && onMessage?.(payload));
    mine.on('presence', { event: 'sync' }, () => ch === mine && onSync?.(mine.presenceState()));
    mine.subscribe(async (status) => {
      if (ch !== mine || closed) return;
      if (status === 'SUBSCRIBED') {
        if (currentMeta) await mine.track(currentMeta).catch(() => {});
        markReady();
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        clearTimeout(retryTimer);
        retryTimer = setTimeout(() => !closed && ch === mine && subscribe(), RETRY_MS);
      }
      onStatus?.(status);
    });
  }
  subscribe();

  return {
    ready,
    isJoined: () => !!ch && ch.state === 'joined',
    presence: () => (ch ? ch.presenceState() : {}),
    send(payload) {
      if (!ch || ch.state !== 'joined') return Promise.resolve('not-joined');
      return ch.send({ type: 'broadcast', event: 'msg', payload }).catch(() => 'error');
    },
    track(newMeta) {
      currentMeta = newMeta;
      return ch && ch.state === 'joined' ? ch.track(newMeta).catch(() => {}) : Promise.resolve();
    },
    /** Re-subscribe if the socket dropped (call when a phone tab becomes visible again). */
    reconnect() {
      if (!closed && (!ch || ch.state !== 'joined' || !client.realtime.isConnected())) subscribe();
    },
    close() {
      closed = true;
      clearTimeout(retryTimer);
      const old = ch;
      ch = null;
      return old ? client.removeChannel(old).catch(() => {}) : Promise.resolve();
    },
  };
}
