# PWA Release Guard

**Did release B reach the browser that was already running A?** A 200 response from the server does not answer that question. A service worker can install B while the open tab still runs A, and the active B worker can still serve A's JavaScript.

This open-source prototype separates three checks: build bytes, bytes served directly from a loopback origin, and the actual HTML/script/stylesheet response bytes delivered to the main page during one controlled offline reload after an upgrade. **Version 0.1.1** additionally requires a trace of that reload: a fresh diagnostic fetch is not evidence of what a script tag received. It has no production dependencies, accounts or telemetry.

## Try it (Node 22 or later)

From this directory (clone or download the repository), without installing anything:

```sh
node cli.mjs verify example/B.manifest.json --dir example/build
node example/rehearse.mjs
node --test tests/*.test.mjs
```

The first command verifies the included build. The second runs the **actual CLI** against three disposable builds. Expected results:

| Disk contents (expected: B) | CLI exit | Why |
| --- | --- | --- |
| A | 1 | Old HTML, JS, CSS and worker |
| Entire B | 0 | All four match |
| B with A's app.js | 1 | DIGEST_MISMATCH /app.js |

To check what a local server actually returns, start one in a separate terminal:

```sh
python3 -m http.server 8123 --bind 127.0.0.1 --directory example/build
# In another terminal, at the project root:
node cli.mjs verify example/B.manifest.json --origin http://127.0.0.1:8123
```

Stop the server with Ctrl+C. Exit 0 means the assets matched **at the reported scope only**; 1 means missing/mismatched/unreadable content; 2 means invalid input or setup. Machine-readable output is JSON. Do not equate an origin pass with an offline/browser pass.

## Bring an app

1. Produce a **trusted manifest from CI for the intended build**, independently of the files/server being checked. If both the manifest and assets come from an old deployment the guard cannot know they are old. Use an immutable build directory and include *all* critical shell assets; undeclared files are not validated.
2. Follow [the real B manifest](example/B.manifest.json). Required: schema number 1, release ID, dedicated release cache name, entry path, worker path, and one lowercase 64-character SHA-256 per declared path (computed over the generated, uncompressed bytes). Every path is unique. This first version treats all listed assets except the worker as the exact contents of a single precache.
3. For the browser probe only: each shell asset must also declare a `resourceType`: `document` for the one entry, and `script` or `stylesheet` for subresources. The worker does not need this field. Old manifests without these declarations remain valid for the CLI but cannot pass the browser verdict. Put `<meta name="pwa-release" content="YOUR_RELEASE">` in the shell. Let the active, waiting and controlling worker identify its compiled-in release in response to `PWA_GUARD_IDENTIFY`. See [the fixture](example/fixture.mjs). No requirement to force activation; the example lets the old tab close naturally.
4. In a fresh test browser profile install A, keep a controlled tab open, switch your local test origin to B and call `registration.update()`. Observe B waiting while A still controls the old tab. Use your normal activation policy. Reload the exact entry route offline. Check a network-only canary that returned HTTP 200 online now fails **at the network level** (an HTTP error response is not evidence that the network is off).

```js
// Node, in a CI job:
import { readFile } from 'node:fs/promises';
import { verify } from './guard.mjs';
const m = JSON.parse(await readFile('example/B.manifest.json', 'utf8'));
const report = await verify(m, {dir: 'example/build'});
if (!report.ok) throw Error(report.errors.join('; '));
```

```js
// Browser, from your own loopback test harness; trusted, stationary fixture only.
// m is the trusted manifest pinned outside the deployment. Supply independent
// canary observations, not guessed constants. See tests/browser_run.py.
import {inspect, assess} from './browser.mjs';
const observations = await inspect(m);
// The harness must capture the actual reload's requests, before inspect() starts.
const verdict = assess(m, observations, {onlineOK, offlineBlocked}, pageTrace);
```

`inspect()` observes registration/worker states, the actual controller, the current document's release marker and URL, the presence/keys/bytes of the exact cache, and ordinary diagnostic fetches (not the same as actual page requests) of the expected shell paths. `assess()` fails closed when evidence is missing, a transition is pending or the evidence disagrees. It also checks that the worker references/states stayed stable across the sample. It does not activate a worker, wipe a cache or change an app.

### Actual response provenance (required since 0.1.1)

The [Python Playwright adapter](tests/navigation_capture.py) collects page-level request/response events from **before** the offline reload until the load event, with no routing or second fetch. It reads browser-recorded bodies via the finished request's response object, checks SHA-256, main-frame attribution, actual resource type, GET, HTTP 200, no redirects and `from_service_worker`. Diagnostic fetches are run only **after** the capture is closed. Every declared HTML/script/CSS asset must have one matching observed request. Any missing, failed, unobservable, duplicated, mismatched, unsupported or undeclared HTML/script/CSS request fails the verdict. The caller should keep the trace and observations tied to the same new document; the guard trusts its test harness, not a hostile application's assertions.

In v0.1.0, a fixture could return old JavaScript from a fetch handler only for `request.destination === 'script'`, while its ordinary diagnostic fetch and cache were both correct. That was a false positive, found by independent review. The live `destination-split` fixture now demonstrates the old program actually executing, with the old JS hash on the traced script request. v0.1.1 fails it specifically for `ACTUAL_BYTES_MISMATCH /app.js`. The `not-requested` fixture proves a correctly cached script that was never requested does not count as a pass. Browser success is deliberately reported as `controlled-offline-shell-responses`, not a guarantee of application functionality.

## Real browser rehearsal

Only local synthetic fixtures. Use Python 3, Playwright and a Chromium executable already installed in your test environment. Use the override if a system “chromium” wrapper is not functional:

```sh
PWA_TEST_CHROMIUM=/path/to/chromium python3 tests/browser_run.py
# Or with an installed system Chromium, or a Playwright-managed browser:
python3 tests/browser_run.py
```

The harness opens a temporary profile, serves a loopback-only app on a random port, observes the old controlled tab, switches the fixture over stdin, checks direct origin bytes through the CLI, records the worker lifecycle and probes the real offline-reloaded page. The good case also checks that its JavaScript actually rendered `app B` and the B stylesheet was applied. Those are fixture-specific behavior assertions, not a generic app acceptance test. It exits nonzero on any unexpected verdict. JSONL captured in [evidence/browser-run.jsonl](evidence/browser-run.jsonl).

| Browser scenario | Origin B | Offline B | What changed |
| --- | --- | --- | --- |
| Good A → B | Pass | Pass | B waited behind A; after closing A, B controlled a working offline shell |
| Pinned worker | Fail | Fail | Origin kept A's worker; A remained in control |
| Mixed cache | **Pass** | **Fail** | Expected script at the origin, different JavaScript in the installed cache |
| Cache hole | **Pass** | **Fail** | B installed without its required JavaScript |
| Failed install | Fail | Fail | Missing JS caused B to become redundant; A stayed active |
| Destination split | **Pass** | **Fail** | Correct cache and normal fetch; actual script response executes A |
| Script not requested | **Pass** | **Fail** | Correct cache and normal fetch; the HTML never requested the declared JS |

## Boundaries

- Only explicit `http://127.0.0.1[:port]` origins, exact same-origin ASCII asset paths, HTTP 200, identity encoding. No arbitrary hosts, credentials, query strings, redirects, cookies, crawling, or telemetry in verifier requests. HTTP body limit: 8 MiB per asset; up to 100 declared assets; 2.5 seconds per HTTP request. The fixture never contacts a real service.
- Trusted, stationary local build trees; not a sandbox for hostile, concurrently changing files. A manifest is a declaration, not a signature. Worker identity is cooperative, not proof of the installed binary's hash. Use the origin verifier alongside the browser probe.
- Only a single deterministic shell with one main-frame navigation and its declared HTML/script/CSS requests completed by the load event, in a dedicated release cache. Late/lazy requests, streams, fonts, media, frames, worker-origin requests and other resource types are not covered. The browser verdict rejects unsupported declarations. Bodies over 8 MiB are not accepted; Playwright may allocate the browser-recorded body before its decoded size is checked, so use only trusted small test apps. A browser incapable of retrieving the actual body cannot pass. This does not discover lazy chunks automatically, verify API/authentication, test every HTTP method, attest executed bytecode, or guarantee every user upgraded. A correct script response might still fail to execute for runtime, MIME or policy reasons; add app-specific behavioral assertions, as in the fixture. The guard does not validate JS execution in an arbitrary app. A waiting worker is normal while an old tab is open. An old cache that the current worker no longer uses is not by itself a failure.
- Browser evidence is from isolated desktop Chromium. Physical iPhone, installed Safari PWA, WKWebView, Firefox, an external production site and third-party adoption have **not** been verified.

[Project status and next decisions](PROJECT_STATUS.md). Licensed under the [MIT License](LICENSE). The repository is ready to clone and evaluate; npm publishing is intentionally disabled.

Maintainer: Savely Popov. Feedback and reproducible issue reports are welcome.
