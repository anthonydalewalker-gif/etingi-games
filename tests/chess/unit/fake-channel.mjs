/**
 * In-memory stand-in for shared/etingi-realtime.js openChannel(): a "bus" holds channels by name,
 * delivers broadcasts to every other member and keeps presence. Lets the lobby/room logic be tested
 * without the network.
 */
export function createBus() {
  const rooms = new Map(); // name -> Set(member)
  const members = (name) => rooms.get(name) || rooms.set(name, new Set()).get(name);
  const presenceOf = (name) =>
    Object.fromEntries([...members(name)].filter((m) => m.meta).map((m) => [m.key, [m.meta]]));
  const syncAll = (name) => members(name).forEach((m) => m.opts.onSync?.(presenceOf(name)));

  function openChannel(_client, name, opts) {
    const me = { key: opts.key, meta: opts.meta, opts, closed: false };
    members(name).add(me);
    queueMicrotask(() => {
      opts.onStatus?.('SUBSCRIBED');
      syncAll(name);
    });
    return {
      ready: Promise.resolve(),
      isJoined: () => !me.closed,
      presence: () => presenceOf(name),
      async send(payload) {
        if (me.closed) return 'closed';
        const copy = JSON.parse(JSON.stringify(payload));
        members(name).forEach((m) => m !== me && queueMicrotask(() => m.opts.onMessage?.(copy)));
        return 'ok';
      },
      async track(meta) {
        me.meta = meta;
        syncAll(name);
      },
      reconnect() {},
      async close() {
        me.closed = true;
        members(name).delete(me);
        syncAll(name);
      },
    };
  }
  return { openChannel, presenceOf };
}

export const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
