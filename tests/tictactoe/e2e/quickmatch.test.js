'use strict';
// End-to-end Quick Match tests: real Supabase Realtime, real pages, iPhone emulation, isolated lobby per test (?lobby=...).
const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');

let server, base, browser;
test.before(async () => { ({ server, base } = await h.startStaticServer()); browser = await h.launch(); });
test.after(async () => { await browser.close(); server.close(); });

const lobbyUrl = (lobby) => `${base}?lobby=${lobby}`;
const noPageErrors = (...players) => players.forEach((p) => assert.deepEqual(p.errors, []));

test('lobby shows a prominent Quick Match button next to Create room and Join with code, without horizontal scroll', async () => {
  const p = await h.newPlayer(browser, 'solo', lobbyUrl(h.uniqueLobby()));
  try {
    await p.page.click('#pon');
    const quick = p.page.locator('#quick'), create = p.page.locator('#create'), join = p.page.locator('#joinForm button');
    await Promise.all([quick, create, join].map((l) => l.waitFor({ state: 'visible' })));
    const [q, c] = await Promise.all([quick.boundingBox(), create.boundingBox()]);
    assert.ok(q.height >= 44 && q.width > c.width, 'Quick Match is at least as big as the other buttons and touch sized');
    assert.match(await create.innerText(), /Create room/);
    assert.match(await join.innerText(), /Join with code/);
    const overflow = await p.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 0, 'no horizontal overflow on iPhone width, got ' + overflow);
    noPageErrors(p);
  } finally { await h.closeAll([p]); }
});

test('2 players quick-match, get X and O, and finish a game; rematch works', async () => {
  const lobby = h.uniqueLobby();
  const a = await h.newPlayer(browser, 'A', lobbyUrl(lobby)), b = await h.newPlayer(browser, 'B', lobbyUrl(lobby));
  try {
    await h.startQuickMatch(a);
    await h.waitText(a, '#searchText', /Waiting for a player/);
    await h.startQuickMatch(b);
    const sides = await h.waitMatched(a, b);
    assert.notEqual(sides.x, sides.o);
    assert.equal(await sides.x.page.evaluate(() => net.role), 'host');
    assert.equal(await sides.o.page.evaluate(() => net.role), 'guest');
    assert.equal(await sides.x.page.evaluate(() => net.code), await sides.o.page.evaluate(() => net.code), 'same room code');
    assert.equal(await sides.x.page.locator('#share').isVisible(), false, 'quick-match host does not show the share panel');
    await h.playXWins(sides);
    assert.equal(await h.board(a), await h.board(b), 'boards match');
    await sides.o.page.click('#reset'); // rematch, O starts
    await h.waitStatus(sides.o, /Your turn \(O\)/);
    noPageErrors(a, b);
  } finally { await h.closeAll([a, b]); }
});

test('3 players: two pair up, the third keeps waiting, and pairs with a 4th who arrives later', async () => {
  const lobby = h.uniqueLobby();
  const [a, b, c, d] = await Promise.all(['A', 'B', 'C', 'D'].map((l) => h.newPlayer(browser, l, lobbyUrl(lobby))));
  try {
    for (const p of [a, b, c]) { await h.startQuickMatch(p); await h.sleep(300); }
    // Seniority follows when each page's matchmaker started (CDN load order), not click order, so find who is left over.
    await h.sleep(8000);
    const rooms = await Promise.all([a, b, c].map((p) => p.page.evaluate(() => net.code)));
    const waiting = [a, b, c].filter((_, i) => rooms[i] === null);
    const paired = [a, b, c].filter((_, i) => rooms[i] !== null);
    assert.equal(waiting.length, 1, 'exactly one player is left waiting: ' + rooms);
    assert.equal(paired.length, 2);
    assert.equal(rooms.filter(Boolean)[0], rooms.filter(Boolean)[1], 'the pair shares one room');
    await h.waitMatched(paired[0], paired[1]);
    const [third] = waiting;
    assert.match(await h.text(third, '#searchText'), /Waiting for a player/, 'third player is still waiting');
    await h.sleep(3000);
    assert.equal(await third.page.evaluate(() => net.role), null, 'third player has not joined any room');
    await h.startQuickMatch(d);
    await h.waitMatched(third, d);
    noPageErrors(a, b, c, d);
  } finally { await h.closeAll([a, b, c, d]); }
});

test('simultaneous joins: 4 players clicking Quick Match at once end up in two separate games', async () => {
  const lobby = h.uniqueLobby();
  const ps = await Promise.all(['A', 'B', 'C', 'D'].map((l) => h.newPlayer(browser, l, lobbyUrl(lobby))));
  try {
    await Promise.all(ps.map((p) => h.startQuickMatch(p)));
    await Promise.all(ps.map((p) => h.waitStatus(p, /Your turn|Waiting for opponent/, 45000)));
    const rooms = await Promise.all(ps.map((p) => p.page.evaluate(() => net.code)));
    const counts = rooms.reduce((m, c) => m.set(c, (m.get(c) || 0) + 1), new Map());
    assert.equal(counts.size, 2, 'two rooms: ' + rooms);
    counts.forEach((n) => assert.equal(n, 2, 'two players per room'));
    noPageErrors(...ps);
  } finally { await h.closeAll(ps); }
});

test('a waiting player who closes the tab is skipped: the next two players still pair', async () => {
  const lobby = h.uniqueLobby();
  const a = await h.newPlayer(browser, 'A', lobbyUrl(lobby));
  const [b, c] = [await h.newPlayer(browser, 'B', lobbyUrl(lobby)), await h.newPlayer(browser, 'C', lobbyUrl(lobby))];
  try {
    await h.startQuickMatch(a); await h.waitText(a, '#searchText', /Waiting for a player/);
    await a.context.close(); // vanishes without cancelling
    await h.sleep(500);
    await h.startQuickMatch(b); await h.sleep(300);
    await h.startQuickMatch(c);
    await h.waitMatched(b, c, 60000);
    noPageErrors(b, c);
  } finally { await h.closeAll([a, b, c]); }
});

test('cancel returns to the lobby, and the cancelled player is never paired afterwards', async () => {
  const lobby = h.uniqueLobby();
  const [a, b] = await Promise.all(['A', 'B'].map((l) => h.newPlayer(browser, l, lobbyUrl(lobby))));
  try {
    await h.startQuickMatch(a);
    await h.waitText(a, '#searchText', /Waiting for a player/);
    assert.equal(await a.page.locator('#searching').isVisible(), true);
    await a.page.click('#cancelSearch');
    await a.page.locator('#quick').waitFor({ state: 'visible' });
    assert.equal(await a.page.locator('#searching').isVisible(), false);
    assert.equal(await h.text(a, '#netStatus'), 'Offline');
    await h.sleep(1000);
    await h.startQuickMatch(b);
    await h.waitText(b, '#searchText', /Waiting for a player/);
    await h.waitText(b, '#searchCount', /No one else is searching/);
    await h.sleep(4000);
    assert.match(await h.text(b, '#searchText'), /Waiting for a player/, 'B is not paired with the cancelled player');
    assert.equal(await a.page.evaluate(() => net.role), null);
    noPageErrors(a, b);
  } finally { await h.closeAll([a, b]); }
});

test('Play the computer instead: leaves the lobby and starts a vs-computer game', async () => {
  const lobby = h.uniqueLobby();
  const a = await h.newPlayer(browser, 'A', lobbyUrl(lobby)), b = await h.newPlayer(browser, 'B', lobbyUrl(lobby));
  try {
    await h.startQuickMatch(a);
    await h.waitText(a, '#searchText', /Waiting for a player/);
    await a.page.click('#searchCpu');
    assert.equal(await a.page.evaluate(() => mode), 'cpu');
    assert.match(await a.page.locator('#pvc').getAttribute('class'), /active/);
    await h.waitStatus(a, /X's turn/);
    await h.clickCell(a, 4);
    await h.waitStatus(a, /X's turn/); // computer answered
    assert.equal((await h.board(a)).replace(/\./g, '').length, 2, 'X and O both played');
    // B now searching must not be paired with A, who left the lobby
    await h.startQuickMatch(b);
    await h.sleep(4000);
    assert.match(await h.text(b, '#searchText'), /Waiting for a player/);
    noPageErrors(a, b);
  } finally { await h.closeAll([a, b]); }
});

test('existing room codes still work: create room, join by typed code, play, rematch, third player is told the room is full', async () => {
  const host = await h.newPlayer(browser, 'host', lobbyUrl(h.uniqueLobby()));
  const guest = await h.newPlayer(browser, 'guest', base), third = await h.newPlayer(browser, 'third', base);
  try {
    await host.page.click('#pon'); await host.page.click('#create');
    await host.page.waitForFunction(() => document.getElementById('codeOut').textContent.length === 5, null, { timeout: 20000 });
    const code = await h.text(host, '#codeOut');
    assert.ok((await host.page.inputValue('#linkOut')).endsWith('?room=' + code), 'share link carries the code');
    assert.equal(await host.page.locator('#share').isVisible(), true, 'create-room host still sees the share panel');
    await guest.page.click('#pon');
    await guest.page.fill('#codeIn', code.toLowerCase());
    await guest.page.click('#joinForm button');
    await h.waitStatus(host, /Your turn \(X\)/); await h.waitStatus(guest, /Waiting for opponent/);
    await h.playXWins({ x: host, o: guest });
    await guest.page.click('#reset');
    await h.waitStatus(guest, /Your turn \(O\)/);
    await third.page.goto(`${base}?room=${code}`);
    await h.waitText(third, '#netStatus', /two players/);
    noPageErrors(host, guest, third);
  } finally { await h.closeAll([host, guest, third]); }
});
