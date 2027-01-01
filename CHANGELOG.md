# Changelog

## 0.1.1 — first open-source candidate

- Never infer a script tag's response bytes from a second fetch for the same URL.
- Require main-page navigation response provenance, expected type and actual digest from the independently captured offline reload; missing evidence is non-PASS.
- Preserve the origin and explicit cache/probe checks as distinct evidence types.
- Add an adversarial-to-the-verifier but synthetic destination-split fixture and a correctly cached but unrequested resource fixture. Test an actual B stylesheet and B JavaScript behavior in the clean case.
- Restrict the claimed passing scope to observed response bytes for a single deterministic HTML/script/CSS shell. No arbitrary app runtime guarantee.

## 0.1.0 — unreleased initial prototype

Independent review reproduced a false positive in the browser gate: the old implementation compared another fetch, not the actual resource response. Superseded before public release.
