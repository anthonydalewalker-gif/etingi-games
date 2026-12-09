'use strict';
// Captures iPhone 14 screenshots of the Quick Match flow into SHOTS_DIR (default /workspace/ttt-qm-shots).
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers');

const SHOTS_DIR = process.env.SHOTS_DIR || '/workspace/ttt-qm-shots';
let server, base, browser;
test.before(async () => { ({ server, base } = await h.startStaticServer()); browser = await h.launch(); fs.mkdirSync(SHOTS_DIR, { recursive: true }); });
test.after(async () => { await browser.close(); server.close(); });

const shot = (player, name) => player.page.screenshot({ path: path.join(SHOTS_DIR, name), fullPage: true });

test('screenshots: lobby, waiting, matched game, computer fallback', async () => {
  const lobby = h.uniqueLobby();
  const a = await h.newPlayer(browser, 'A', `${base}?lobby=${lobby}`);
  const b = await h.newPlayer(browser, 'B', `${base}?lobby=${lobby}`);
  const c = await h.newPlayer(browser, 'C', `${base}?lobby=${lobby}`);
  try {
    await a.page.click('#pon');
    await a.page.locator('#quick').waitFor({ state: 'visible' });
    await shot(a, '1-lobby-quick-match.png');

    await a.page.click('#quick');
    await h.waitText(a, '#searchText', /Waiting for a player/);
    await h.waitText(a, '#searchCount', /No one else is searching/);
    await shot(a, '2-waiting-for-a-player.png');

    // play-the-computer fallback (A leaves the lobby), then B and C quick-match each other
    await a.page.click('#searchCpu');
    await h.waitStatus(a, /X's turn/);
    await h.clickCell(a, 4);
    await h.waitStatus(a, /X's turn/);
    await shot(a, '4-play-the-computer-fallback.png');

    await h.startQuickMatch(b);
    await h.startQuickMatch(c);
    const sides = await h.waitMatched(b, c);
    await h.waitStatus(sides.x, /Your turn/);
    await h.clickCell(sides.x, 4);
    await h.waitStatus(sides.o, /Your turn/);
    await h.clickCell(sides.o, 0);
    await h.waitStatus(sides.x, /Your turn/);
    await h.clickCell(sides.x, 2);
    await h.waitStatus(sides.o, /Your turn/);
    await h.sleep(500);
    await shot(sides.x, '3-matched-game-in-progress.png');
  } finally { await h.closeAll([a, b, c]); }
});
