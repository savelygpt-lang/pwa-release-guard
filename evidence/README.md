# Test artifacts

Node TAP: automated behavioral tests. CLI demo JSONL: output of the public verifier invoked by the rehearsal script. Browser JSONL: one structured record per fresh browser context with a real installation, update attempt and offline navigation. An expected `verdict.ok:false` is a *successful negative test*, not a passing release.

Test environment: Node 24.24.0, Python Playwright 1.62.0, isolated headless Chromium 158.0.8127.0 on Linux. No browser binary, dependency cache, package registry data, host credentials or production metadata are included in this archive.

Version 0.1.1 adds actual captured response records; URLs are reduced to fixture paths after assessment. Compare cache_digests/probe_digests to navigation.responses for destination-split and not-requested. The destination-split rendered app A despite B worker, B normal fetch and B cache. The guard rejected exactly the real script hash. The not-requested fixture correctly failed for missing page response evidence. No navigation body contents are included.
