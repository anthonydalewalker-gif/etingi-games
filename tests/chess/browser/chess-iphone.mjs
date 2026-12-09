/**
 * Browser check on iPhone 14 emulation (Chromium + Playwright): two guests pair with Quick Match,
 * play moves both ways, one leaves; then a friend joins a room through an invite link.
 * Saves screenshots to SHOTS_DIR. Needs the repo served locally:
 *   python3 -m http.server 8765 --directory <repo>   then   npm run test:browser
 * Env: BASE_URL (default http://localhost:8765), SHOTS_DIR, CHROME (default /usr/bin/google-chrome)
 */
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { chromium, devices } from 'playwright-core';

const BASE = process.env.BASE_URL || 'http://localhost:8765';
const SHOTS = process.env.SHOTS_DIR || '/workspace/etingi-hub/screens/chess-quick-match';
const FAST_PREFS = JSON.stringify({ cine: 'off', quality: 'low', sound: false });
mkdirSync(SHOTS, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const errors = [];
const phones = [];
const log = (...a) => console.log('·', ...a);

// Each phone gets its own browser process: two WebGL pages on software rendering starve one GPU process.
const browsers = [];
const launch = () =>
  chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
async function newPhone(tag, path = '/chess/') {
  const browser = await launch();
  browsers.push(browser);
  const ctx = await browser.newContext({ ...devices['iPhone 14'] });
  await ctx.addInitScript((prefs) => localStorage.setItem('chessLegends', prefs), FAST_PREFS);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${tag}: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && errors.push(`${tag} console: ${m.text().slice(0, 160)}`));
  await page.goto(BASE + path, { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 30000 });
  await sleep(800);
  const phone = { ctx, page, tag };
  phones.push(phone);
  return phone;
}
const shot = (p, name) => p.page.screenshot({ path: `${SHOTS}/${name}.png`, timeout: 120000 }).then(() => log('screenshot', name));
const status = (p) => p.page.$eval('#status', (e) => e.textContent);
const openOnline = async (p) => {
  await p.page.click('[data-a="online"]');
  await p.page.waitForSelector('#goQuick');
};
async function waitInGame(p) {
  await p.page.waitForFunction(() => /Your move|Opponent is thinking/.test(document.getElementById('status').textContent), null, { timeout: 30000 });
}
// The 2D board re-renders its squares on every update, so tap with a pointerdown event (what the board listens for).
const tap = (p, sq) =>
  p.page.evaluate((s) => document.querySelector(`#b2d .sq[data-sq="${s}"]`).dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })), sq);
async function move(p, from, to) {
  await tap(p, from);
  await sleep(150);
  await tap(p, to);
}
const piece = (p, sq) => p.page.$eval(`#b2d .sq[data-sq="${sq}"]`, (e) => e.textContent.replace(/[a-h1-8]/g, '').replace(/\uFE0E/g, '').trim());

try {
  // 1-3: Play Online menu, waiting screen, no-one-waiting fallback
  const a = await newPhone('A');
  for (const k of ['Created by AD Walker Builds', 'All Games']) {
    assert.ok(await a.page.evaluate((t) => document.body.innerText.includes(t), k), `menu shows "${k}"`);
  }
  log('menu shows the "Created by AD Walker Builds" footer and the All Games pill');
  await openOnline(a);
  await shot(a, '01-play-online-menu');
  await a.page.click('#goQuick');
  await a.page.waitForSelector('#goCancel');
  await sleep(3000);
  await shot(a, '02-quick-match-waiting');
  await a.page.waitForSelector('#goFallback:not(.hidden)', { timeout: 45000 });
  await shot(a, '03-nobody-waiting-fallback');

  // 4: second guest taps Quick Match: both are paired
  const b = await newPhone('B');
  await openOnline(b);
  await b.page.click('#goQuick');
  await Promise.all([waitInGame(a), waitInGame(b)]);
  const [w, bl] = /Your move/.test(await status(a)) ? [a, b] : [b, a];
  log(`paired: ${w.tag} is white, ${bl.tag} is black`);
  for (const p of [a, b]) await p.page.click('#tView'); // 2D board: exact square taps
  const plan = [[w, 'e2', 'e4'], [bl, 'e7', 'e5'], [w, 'g1', 'f3'], [bl, 'b8', 'c6']];
  for (const [p, from, to] of plan) {
    await move(p, from, to);
    const other = p === w ? bl : w;
    await other.page.waitForFunction((sq) => document.querySelector(`#b2d .sq[data-sq="${sq}"] .pc`), to, { timeout: 15000 });
    await sleep(400);
  }
  for (const p of [a, b]) {
    assert.equal(await piece(p, 'f3'), '♞', `${p.tag} sees the white knight on f3`);
    assert.equal(await piece(p, 'c6'), '♞', `${p.tag} sees the black knight on c6`);
  }
  // out-of-turn tap is ignored: black tries to move while it is white's turn
  await move(bl, 'd7', 'd5');
  await sleep(1200);
  assert.equal(await piece(w, 'd5'), '', 'out-of-turn move did not reach white');
  for (const p of [a, b]) await p.page.click('#tView'); // back to 3D for the screenshots
  await sleep(2500);
  await shot(w, '05-live-game-white-view');
  await shot(bl, '06-live-game-black-view');

  // 7: black closes the app; white sees "Opponent left" (presence drop + grace period)
  await bl.ctx.close();
  await w.page.waitForFunction(() => /Opponent left/.test(document.getElementById('overBox').textContent), null, { timeout: 40000 });
  await sleep(500);
  await shot(w, '07-opponent-left');
  await w.page.click('#oMenu');

  // 8: play a friend: create a room, share the code, friend joins with the invite link
  await openOnline(w);
  await w.page.click('#goCreate');
  await w.page.waitForSelector('#goCodeOut');
  await sleep(1500);
  await shot(w, '04-room-code-created');
  const code = await w.page.$eval('#goCodeOut', (e) => e.textContent.trim());
  const c = await newPhone('C', `/chess/?room=${code}`);
  assert.equal(await c.page.$eval('#goCode', (e) => e.value), code, 'invite link pre-fills the code');
  await c.page.click('#goJoin button[type="submit"]');
  await Promise.all([waitInGame(w), waitInGame(c)]);
  const [fw, fb] = /Your move/.test(await status(w)) ? [w, c] : [c, w];
  for (const p of [fw, fb]) await p.page.click('#tView');
  await move(fw, 'd2', 'd4');
  await fb.page.waitForFunction(() => document.querySelector('#b2d .sq[data-sq="d4"] .pc'), null, { timeout: 15000 });
  await move(fb, 'g8', 'f6');
  await fw.page.waitForFunction(() => document.querySelector('#b2d .sq[data-sq="f6"] .pc'), null, { timeout: 15000 });
  log('friend room: moves synced both ways');

  // resign -> both see the result
  await fb.page.click('#tResign');
  await fb.page.click('#olRY');
  await fw.page.waitForFunction(() => /Victory/.test(document.getElementById('overBox').textContent), null, { timeout: 15000 });
  await sleep(900);
  await shot(fw, '08-friend-game-opponent-resigned');
  const fatal = errors.filter((e) => !/favicon|404/.test(e));
  assert.deepEqual(fatal, [], 'no page errors');
  console.log('\nBROWSER CHECK PASSED');
} catch (e) {
  console.error('FAIL', e.message, '\nerrors:', errors);
  for (const p of phones) await p.page.screenshot({ path: `/tmp/chess-fail-${p.tag}.png` }).catch(() => {});
  process.exitCode = 1;
} finally {
  await Promise.all(browsers.map((b) => b.close()));
}
