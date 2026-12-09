# Chess Legends: casual guest online play

Play Online in `chess/index.html` opens guest-only casual play. There are no accounts, no ratings,
no clocks, and no database tables. Everything runs over Supabase Realtime **broadcast + presence**
with the public anon key from `chess/config.js`.

| File | Role |
| --- | --- |
| `../../shared/etingi-realtime.js` | Loads supabase-js (local `vendor/supabase.js`, then jsdelivr), shares one anon client, and wraps a channel (`openChannel`) with auto re-subscribe. |
| `protocol.js` | Pure helpers: room codes, ids, lobby pairing, message validation (`parseMessage`), move checks (`checkMove`) and results. |
| `quick-match.js` | `QuickMatch`: the `chess:lobby` presence lobby. |
| `game-room.js` | `GameRoom`: one game in `chess:<CODE>`. Handles start/resync, moves, resign, rematch, and opponent away/left. |

## How it works
- **Quick Match:** each waiting guest tracks `{status:'waiting'}` in `chess:lobby`. Sorted ids are paired 0-1, 2-3, and so on.
  The lower id hosts. It sends `offer {code, white}` (colors are random), the partner replies `accept`, and both move to `chess:<CODE>`.
  An unanswered offer expires after 4 s. After 35 s with nobody, the UI offers "Play the computer instead".
- **Play a Friend:** the host creates a 5-character code (no 0/O/1/I/L) and shares it or the link `/chess/?room=CODE`.
  The guest sends `hello` until the host answers `start {w, b, round, moves}`. The same message resyncs a guest that reconnects.
- **Moves:** both phones run chess.js. A move is accepted only if it comes from the opponent, is for the current round and ply,
  is that player's turn, and is legal. Anything else is ignored. A third player gets `full`.
- **Leaving:** Menu or closing sends `bye`, so the other player sees "Opponent left" right away. If the connection just drops,
  the other player sees "Opponent left" after presence shows them gone for 10 s.
- Channel names: `chess:lobby`, `chess:<CODE>`. Tic-Tac-Toe uses `ttt-lobby` / `ttt:<CODE>`, so they don't collide.

## Tests (dev only, under `tests/chess/`, excluded from deploys by `/.assetsignore`)
```
cd tests/chess && npm install
npm run lint            # ESLint on chess/online, shared/etingi-realtime.js and the tests
npm test                # unit tests (in-memory fake channel)
npm run test:realtime   # live two-client test against Supabase Realtime
python3 -m http.server 8765 --directory ../..  &   # then:
npm run test:browser    # Playwright, iPhone 14 emulation, saves screenshots (SHOTS_DIR)
```
