# Tic-Tac-Toe Quick Match: tests and notes

Dev-only folder; nothing here is needed by the live site.

## What Quick Match does
`tictactoe/matchmaking.js` pairs two strangers using only Supabase Realtime on the channel `ttt-lobby`
(presence + broadcast; no tables, no auth, no RLS). Protocol and state machine are documented at the top of that file.
After a match both players leave the lobby and use the existing `ttt:<CODE>` room flow (host = X).

`?lobby=<name>` (letters/digits, max 24) in the page URL switches to an isolated `ttt-lobby-<name>` channel.
The e2e tests use it so they never pair with real players.

## Run
```
cd tests/tictactoe
npm install
npm run lint        # ESLint on matchmaking.js, the inline script in index.html, and the tests
npm run test:unit   # node:test: pairing logic, randomised race simulation, controller with a fake Realtime client
npm run test:e2e    # Playwright (system Chrome, iPhone 14 profile) against a local static server + real Supabase Realtime
node --test e2e/screenshots.test.js   # writes iPhone screenshots to $SHOTS_DIR (default /workspace/ttt-qm-shots)
```
Set `CHROME_PATH` if Chrome is not at `/usr/bin/google-chrome`. The e2e tests need internet access (Supabase + jsDelivr).
