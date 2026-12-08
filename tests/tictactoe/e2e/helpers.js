'use strict';
// Shared helpers for the Playwright end-to-end tests: static server, iPhone-emulated players, game helpers.
// Uses the system Chrome (override with CHROME_PATH) with the iPhone 14 device profile (viewport, DPR, touch, UA).
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, devices } = require('playwright');

const REPO_ROOT = path.resolve(__dirname, '../../..');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };

function startStaticServer() {
  const server = http.createServer((req, res) => {
    const urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    let file = path.join(REPO_ROOT, urlPath);
    if (!file.startsWith(REPO_ROOT)) { res.writeHead(403).end(); return; }
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    if (!fs.existsSync(file)) { res.writeHead(404).end('not found'); return; }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    server, base: `http://127.0.0.1:${server.address().port}/tictactoe/`
  })));
}

async function launch() {
  return chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const uniqueLobby = () => 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

/** A player = isolated browser context (own storage + own Realtime socket) emulating an iPhone. */
async function newPlayer(browser, label, url) {
  const { defaultBrowserType, ...iphone } = devices['iPhone 14']; // eslint-disable-line no-unused-vars
  const context = await browser.newContext(iphone);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
  if (url) await page.goto(url);
  return { label, context, page, errors };
}

const text = (player, selector) => player.page.locator(selector).innerText();
const status = (player) => text(player, '#status');
const waitStatus = (player, pattern, timeout = 25000) =>
  player.page.waitForFunction((src) => new RegExp(src).test(document.getElementById('status').textContent), pattern.source, { timeout });
const waitText = (player, selector, pattern, timeout = 25000) =>
  player.page.waitForFunction(([sel, src]) => new RegExp(src).test(document.querySelector(sel).textContent), [selector, pattern.source], { timeout });
const board = (player) => player.page.$$eval('.cell', (cells) => cells.map((c) => c.textContent || '.').join(''));
const clickCell = (player, i) => player.page.locator('.cell').nth(i).click();

async function startQuickMatch(player) {
  await player.page.click('#pon');
  await player.page.click('#quick');
}

/** Wait until both players are in a connected game and return {x, o} by their marks. */
async function waitMatched(a, b, timeout = 40000) {
  await Promise.all([waitStatus(a, /Your turn|Waiting for opponent/, timeout), waitStatus(b, /Your turn|Waiting for opponent/, timeout)]);
  const marks = await Promise.all([a, b].map((p) => p.page.evaluate(() => net.me)));
  return marks[0] === 'X' ? { x: a, o: b } : { x: b, o: a };
}

/** X plays the top row, O plays the middle row: X wins. */
async function playXWins({ x, o }) {
  for (const [player, cell] of [[x, 0], [o, 3], [x, 1], [o, 4], [x, 2]]) {
    await waitStatus(player, /Your turn/);
    await clickCell(player, cell);
  }
  await waitStatus(x, /You win/);
  await waitStatus(o, /Opponent wins/);
}

async function closeAll(players) { await Promise.all(players.map((p) => p.context.close().catch(() => {}))); }

module.exports = { startStaticServer, launch, newPlayer, uniqueLobby, sleep, status, text, waitStatus, waitText, board, clickCell,
  startQuickMatch, waitMatched, playXWins, closeAll };
