# Startup update errors and outbox stalls — plan

## Evidence

- The installed development build stores `update.state.error.code = invalid-release` and the exact message `The latest release has an untrusted page URL.`
- GitHub redirects the old `dcc123456/cogflo` API repository to canonical `chanx88/cogflo`. The live v0.6.25 release page and all three asset download URLs use the new owner. The updater accepts only the old owner.
- The copied real profile has a 7,199,154-character `fs-outbox`. Five consecutive `chrome.storage.local.get('fs-outbox')` reads in an isolated extension panel took 68.5–87.7 ms each, before any JSON use. `createFileArea.get` and `fallbackRead` parse this whole map for every content-key read; `replayOutbox` reads it before listing keys, again for sorting, before every entry, and during every deletion.
- Full baseline before edits: `pnpm typecheck` passed; `pnpm test` passed 575 files / 6565 tests.

## Decisions

### Update trust roots

Use `chanx88` for new API/feedback/release links, but accept both canonical `chanx88/cogflo` and legacy `dcc123456/cogflo` release-page and release-download URLs. The old prefix remains a fixed trust root because GitHub continues to redirect old links; arbitrary owners and lookalike hosts remain rejected. Parse latest-tag redirects with the same two fixed repository prefixes.

### Hidden panel tabs

The App keeps every tab mounted for state preservation, so hidden Workflows/Tasks/History tabs must not start their global polling. Pass the existing active-tab boolean into those views and `useRunningTasks`; inactive views skip initial loads and intervals, and activation performs the normal load. Chat remains always mounted and connected.

### Outbox replay

Do not add a second storage system or migrate the persisted format in this fix. Keep the single `fs-outbox` map and its existing budget/eviction rules. Optimize the existing replay algorithm:

1. Serialize the local drain against enqueues with the existing outbox key lock and read the snapshot once, including entry timestamps and values.
2. Keep the per-key file-freshness check because a direct file write can happen outside that lock.
3. Let the file write skip its automatic per-key outbox deletion during replay; otherwise it would re-enter the outbox lock and deadlock.
4. After all writes, read the map once and remove landed entries in one write. Entries replaced by another extension context during a file write survive because deletion still compares the exact `at` value. Failed entries remain parked.

This preserves deletion-after-success and stale-entry protection while removing O(keys²) whole-map reads and writes. Reads outside replay retain their current behavior; no cross-context cache is introduced.

## Acceptance

- Live canonical release payload parses and selects the canonical OCR asset.
- Legacy release URLs still parse; foreign URLs still fail.
- Redirect parsing accepts both trusted owners and rejects lookalikes.
- Replay writes each key once, preserves newer concurrent values, leaves failed entries parked, and does not regress newer files.
- Full extension gates and `pnpm build` pass. Reload the isolated unpacked build, run a forced update check through the real panel/worker, and verify it clears the persisted error.

## Follow-up: local Agent connection-refused errors

The real settings enable `ws://127.0.0.1:8765`, but no adapter listens there. CDP network capture confirmed that both failed WebSocket and HTTP requests emit browser network errors; JavaScript handlers cannot suppress them. The old client retried forever and `sync()` on every worker wake reset neither timers nor backoff.

Keep automatic reconnect for established connections and ordinary server disconnects. Count only transport errors before the first successful open; after three refused dials, pause automatic reconnects and persist that pause in `chrome.storage.session` so a cold worker does not immediately retry. An explicit enable/URL/token save or the new Settings action invokes `agent.reconnect`, clears the pause and dials immediately. Unrelated settings changes and worker wakes preserve it.

Chrome's developer-private error list distinguishes contexts: a minimal spike confirmed that a refused WebSocket in the service worker appears in `runtimeErrors`, while the identical connection in an offscreen document does not. Production therefore relays the byte stream through the existing offscreen page using a named port. The background keeps protocol handling, status and reconnect policy; the offscreen page owns only the actual WebSocket. Verified with no listener (paused, empty runtimeErrors) and the bundled adapter (connected plus plugin heartbeat).
