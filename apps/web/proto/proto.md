# Proto (Tao Code)

Proto runs the **real web app from source** (`index.html` → `src/bootstrap.ts`, the same routes, components and styles) on Vite with HMR, against an in-memory **World** instead of a T3 server. A feedback bar under the app sends the operator's notes straight into your T3 thread. It is modelled on MyRemotely `web-app/aux/proto`.

It lives in `apps/web/proto/` because it is the web app's dev tool: it reuses `apps/web/vite.config.ts` and the test fake environment (`apps/web/test/fakeEnvironment.ts`), so tests and proto share one fake server.

## Start

```sh
PROTO_THREAD="$T3CODE_THREAD_ID" pnpm proto:up   # detached; pid + log in .scratch/proto/
pnpm proto:down                                  # stop it
pnpm proto                                       # foreground, for debugging the proto itself
```

Open `http://remo-dev.airplane-searobin.ts.net:3300/` (tailnet; any path of the app works). `?proto=bare` opens the app without the bar.

| Env                 | Default                             | Meaning                                                          |
| ------------------- | ----------------------------------- | ---------------------------------------------------------------- |
| `PROTO_THREAD`      | `T3CODE_THREAD_ID`                  | Thread that receives notes. Empty: notes go to the log only.     |
| `PROTO_PORT`        | `3300`                              | Port; the server listens on `0.0.0.0` (ufw blocks it on `eth0`). |
| `PROTO_PUBLIC_HOST` | `remo-dev.airplane-searobin.ts.net` | Host in the printed URL.                                         |
| `PROTO_PRESET`      | `normal`                            | World preset at start.                                           |
| `PROTO_T3_BIN`      | `t3` on PATH, else `~/.t3/bin/t3`   | The CLI that delivers notes.                                     |

## How it works

| Part                      | Role                                                                                                                                                                     |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `serve.ts`                | Starts Vite with `vite.proto.config.ts` (the web config + the proto plugin) and prints the URL.                                                                          |
| `backend.ts`              | Vite plugin: swaps `packages/client-runtime/src/connection/driver.ts` for `fakeDriver`, boots `client/entry.ts` instead of `src/bootstrap.ts`, and answers `/__proto/*`. |
| `client/entry.ts`         | Top window: the host page. Frame: installs the World, then imports `src/bootstrap.ts`.                                                                                   |
| `client/host.ts`          | The host page: app frame and feedback bar.                                                                                                                               |
| `world/seed.ts`           | World data: projects, the CosmOS console (`ServerConfig.cosmosConsole`), threads.                                                                                        |
| `world/presets.ts`        | `normal`, `empty`, `dense`, `error`.                                                                                                                                     |
| `world/apply.ts`          | Applies dispatched commands (send, create, rename, settle, stop, archive, delete) to the World.                                                                          |
| `test/fakeEnvironment.ts` | The shared fake environment: HTTP API, shell/thread/config subscriptions, command dispatch. Proto only adds optional fields and options to it; never copy it.            |

The World lives in the app frame's memory. Commands change it until a preset switch, **Reset**, or a reload, which restore the preset's seed. The server keeps only the active preset.

## The bar

| Key                       | Action                                                  |
| ------------------------- | ------------------------------------------------------- |
| `Q` `W` `E` (`Й` `Ц` `У`) | Frame size 390 × 844, 820 × 1180, full                  |
| `C` (`С`)                 | Pick an element in the frame, then type a note          |
| `Enter`                   | Send the note (on the picked element or the whole page) |
| `Esc`                     | Clear the note and the pick                             |

The bar shows `✓ у тред` when `t3 thread send` accepted the note, `✗ не доставлено · retry` when it failed (click to retry), and `✓ лише лог` when no thread is bound. Every note is logged to `.scratch/proto/comments.toml`. The preset select and **Reset** change the World in every open tab.

## Endpoints

| Endpoint                                | Body                                     | Effect                                                      |
| --------------------------------------- | ---------------------------------------- | ----------------------------------------------------------- |
| `GET /__proto/world`                    |                                          | `{ preset, thread }`                                        |
| `POST /__proto/world/preset`            | `{"preset":"dense"}`                     | Switch every open tab to that preset's seed.                |
| `POST /__proto/world/reset`             | `{"preset"?}`                            | Restore the seed.                                           |
| `POST /__proto/comment`                 | `{text,url,mode,viewport,theme,target?}` | Log the note and send it to the thread.                     |
| `POST /__proto/comment/retry`           | `{"id":"c…"}`                            | Send a logged note again.                                   |
| `POST /__proto/todo`                    | text lines                               | Your todo list on the bar.                                  |
| `POST /__proto/notice[?reload=1\|host]` | text                                     | A toast; `reload=1` reloads the app frame, `host` the page. |

`?state=normal|empty|dense|error` on the app URL picks a preset for that tab only.

## Rules for agents

1. **Edit the real components.** Change `apps/web/src/**` (and `packages/client-runtime`, `packages/contracts` when the wire changes). Proto shows the real app; there is nothing proto-only to style.
2. **No variant hacks.** Never add `?variant=`, `if (proto)` or World checks to app code. To compare directions, use separate commits or worktrees.
3. **New data = optional contract field + World data.** When the UI needs a field the server does not send yet, add it as optional in `packages/contracts`, fill it in `proto/world/seed.ts` (or a new `FakeThread`/option field in `test/fakeEnvironment.ts`), and read it in the component. The server work follows on the same branch.
4. **Keep one fake server.** Extend `test/fakeEnvironment.ts` with optional fields and options so existing tests stay unchanged; never fork it into `proto/`.
5. **On each note:** answer in the thread in one line; post the todo list first, edit, then mark it done and post a notice:
   ```sh
   printf '> tighten the CosmOS header\n- group badge tone' | curl -s --data-binary @- localhost:3300/__proto/todo
   curl -s -d 'CosmOS header updated' localhost:3300/__proto/notice
   ```
   Use `?reload=1` only after World or seed edits, `?reload=host` after `proto/client/*` edits, and restart (`proto:down`, `proto:up`) after `backend.ts` or the Vite config.
6. **Do not break HMR.** Watch `.scratch/proto/proto.log` for transform errors after a save. Skip checks per micro-edit.
7. **Commit settled slices** on the ticket branch, then run `vp run check <paths>` and the touched unit tests before you push.
