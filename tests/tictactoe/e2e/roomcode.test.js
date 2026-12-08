'use strict';
// Regression suite for the pre-existing room-code flow (ported from the earlier puppeteer e2e): it must be unchanged by Quick Match.
const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');

let server, base, browser;
test.before(async () => { ({ server, base } = await h.startStaticServer()); browser = await h.launch(); });
test.after(async () => { await browser.close(); server.close(); });

test('room codes: share link, game, rematch alternation, full room, rejoin resync, network drop, stale move rejection', async () => {
  const host = await h.newPlayer(browser, 'host', base);
  const guest = await h.newPlayer(browser, 'guest');
  const third = await h.newPlayer(browser, 'third');
  try {
    await host.page.click('#pon'); await host.page.click('#create');
    await host.page.waitForFunction(() => document.getElementById('codeOut').textContent.length === 5, null, { timeout: 20000 });
    const code = await h.text(host, '#codeOut');
    assert.ok((await host.page.inputValue('#linkOut')).endsWith('?room=' + code));
    await guest.page.goto(`${base}?room=${code}`);
    await h.waitStatus(host, /Your turn \(X\)/); await h.waitStatus(guest, /Waiting for opponent/);
    await h.playXWins({ x: host, o: guest });
    assert.equal(await h.board(host), await h.board(guest), 'game 1 boards match');
    await guest.page.click('#reset');
    await h.waitStatus(guest, /Your turn \(O\)/); await h.waitStatus(host, /Waiting for opponent/);

    await third.page.goto(`${base}?room=${code}`);
    await h.waitText(third, '#netStatus', /two players/);

    // mid-game move, then the guest reloads (new socket) and must resync
    await h.clickCell(guest, 4); await h.waitStatus(host, /Your turn/); await h.clickCell(host, 0); await h.sleep(800);
    const before = await h.board(host);
    await guest.page.goto('about:blank');
    await h.waitStatus(host, /disconnected/i);
    await guest.page.goto(`${base}?room=${code}`);
    await h.waitStatus(guest, /Your turn \(O\)/);
    assert.equal(await h.board(guest), before, 'rejoin resyncs the board');

    // network drop and recovery
    await guest.context.setOffline(true); await h.sleep(4000); await guest.context.setOffline(false);
    await guest.page.evaluate(() => dispatchEvent(new Event('online')));
    await h.sleep(3000);
    await h.clickCell(guest, 8); await h.waitStatus(host, /Your turn/);
    assert.equal((await h.board(host))[8], 'O', 'move after network drop reached the host');

    // a stale / out-of-turn move is rejected by the authoritative host and the guest is resynced
    await h.waitStatus(host, /Your turn/);
    await guest.page.evaluate(() => { send({ t: 'move', i: 5, r: net.round, seq: net.seq - 1 }); board[5] = 'O'; render(); });
    await h.sleep(1500);
    assert.equal((await h.board(host))[5], '.');
    assert.equal(await h.board(guest), await h.board(host), 'guest resynced');
    await h.clickCell(host, 1); await h.waitStatus(guest, /Your turn/);
    assert.equal(await h.board(guest), await h.board(host), 'play continues in sync');
    [host, guest, third].forEach((p) => assert.deepEqual(p.errors, []));
  } finally { await h.closeAll([host, guest, third]); }
});
