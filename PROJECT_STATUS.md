# Project status: 0.1.1, open-source prototype

**Purpose:** detect inconsistent PWA releases with independently pinned evidence rather than treating a successful deployment or a cache name as proof.

## Implemented and checked

- Standalone CLI; zero runtime dependencies, filesystem and explicitly local HTTP modes.
- Browser ES module with cooperative release identity, exact cache membership, byte digests, controller/document observations, worker stability check and independent offline network controls. A separate Playwright capture adapter now requires actual recorded main-page HTML/script/CSS response digests and SW provenance from the offline reload.
- Runnable demonstration with full trusted B manifest. Real old-profile upgrade reproducer and six negative controls. Original synthetic fixtures; no customer code or data.
- CLI tests: local files, stale/mixed/missing files, external symlink, ambiguous manifest paths, loopback restrictions, HTTP redirects/errors/fallback/timeouts, CLI exits, incomplete/pending browser observations. 14/14 Node checks; seven Chromium scenarios gave their expected verdict. Actual logs in `evidence/`.

## Interpreting evidence

1. Correct origin byte hashes do **not** prove upgrade of an installed app. Mixed and incomplete caches passed origin inspection but failed the offline browser check. A review of v0.1.0 found a real false positive when a service worker returned B to a diagnostic fetch but A to a script tag. v0.1.1 reproduces the stale execution and rejects the actual script body; missing page requests also fail. v0.1.0 is superseded and must not be used as evidence of page response consistency.
2. The browser observed an installed B waiting behind active/controller A. After the last old client closed, B became active/controller; offline reload showed B's document and verified shell bytes. Negative deployment with an unavailable script became redundant, and A continued serving.
3. Additional real-world compatibility remains unverified. A positive verdict is scoped to the real responses of one offline reload, not the complete runtime behavior of an arbitrary application; the fixture separately tests JS and CSS execution. A slow test host can time out conservatively. Do not run uncontrolled experiments against a live app or a signed-in tab.

## Release status and decisions pending

- First GitHub release candidate. No npm package publication. No third-party adoption or production compatibility claimed.
- Licensed under MIT; see [LICENSE](LICENSE). The package manifest deliberately retains `private: true` to prevent npm publication.
- Next: Independent re-review of v0.1.1 passed; next, one consenting *unrelated* PWA fixture integration to measure setup friction; evaluate multi-cache/Workbox and a WebKit adapter only against actual evidence. Later: one physical iOS installed-PWA run. Do not claim eligibility for any external program from these tests.
