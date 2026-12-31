# Optimus desk (prototype)

Tao's own page on the tailnet: the cards that wait for him, the talk with Optimus, and a call to him. T3 supplies the queue. The browser keeps recent cards, drafts and offline edits. T3 syncs linked cards through Cosmohub.

- `src/server`: HTTP, sign-in, live events. The only process that listens on the network, on `100.111.0.1:4470` and `127.0.0.1:4470`. Tailscale Serve puts it at `https://macmax.airplane-searobin.ts.net:4471`.
- `src/bridge`: two T3 servers over their own WebSocket API, with one bearer token each.
- `src/web`: the page.
- `voice/`: the call (TypeScript + Effect + Bun), over a unix socket, with the ElevenLabs key. For a clean checkout run `cd voice && bun install --frozen-lockfile` (`node build.mjs` runs this automatically).
- State, tokens and sign-in secrets: `~/.local/state/optimus-desk/` (0700, files 0600).

Every other host on the tailnet is a stranger here. Two locks, and both must open: the request comes from one of Tao's own devices (`peers` in config.json), and it carries the cookie of a sign-in. TLS ends on this Mac, at Tailscale Serve, so no other machine ever sees that cookie.

## Routes

All but /healthz, /login, /api/login and the static files of the sign-in page need the session cookie. Every POST needs the page's own Origin and `Content-Type: application/json` (except `POST /api/transcribe`, which takes an allowlisted `audio/*` body).

```
GET  /healthz                 200 "ok", any Host, says nothing else
GET  /login                   sign-in page; a one-time link carries its code in the fragment
POST /api/login               { code } → 204 + cookie
POST /api/logout              204
GET  /api/events              SSE of DeskEvent; `state` and `chat` first
GET  /api/chat?before=        ChatState with older entries
GET  /card/:env/:page         the card's HTML, for a sandboxed frame only
POST /api/cards/answer        AnswerInput → ActionResult
POST /api/cards/done          { key } → ActionResult, T3's "mark done"
POST /api/cards/seen          { key } → ActionResult, mark a card read without closing it
POST /api/cards/state         { key, action: "seen" | "aside" | "unaside" | "reopened" } or { key, tierOverride: "client" | "product" | "internal" | "personal" | null } → ActionResult
POST /api/chat/send           SendInput → ActionResult
POST /api/transcribe          audio/* → { text, language, duration } via MacBook fv-stt
*    /api/voice/*             to voice/server.ts (Bun + Effect) over its unix socket, path minus /api/voice
```
