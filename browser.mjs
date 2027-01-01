import { manifest, outcome } from './schema.mjs';
// Worker identity is an opt-in diagnostic contract, not attestation.
async function identify(sw) {
  if (!sw) return null;
  const ch = new MessageChannel();
  try {
    return await new Promise((resolve) => {
      const t = setTimeout(
        () => resolve({ release: null, state: sw.state }),
        900,
      );
      ch.port1.onmessage = (e) => {
        clearTimeout(t);
        resolve({
          release: typeof e.data?.release === 'string' ? e.data.release : null,
          state: sw.state,
        });
      };
      try {
        sw.postMessage({ type: 'PWA_GUARD_IDENTIFY' }, [ch.port2]);
      } catch {
        clearTimeout(t);
        resolve(null);
      }
    });
  } finally {
    ch.port1.close();
    ch.port2.close();
  }
}
async function digest(response) {
  if (
    !response ||
    response.status !== 200 ||
    response.redirected ||
    response.type === 'opaque' ||
    !response.body
  )
    return null;
  const reader = response.body.getReader(),
    chunks = [];
  let n = 0,
    t;
  try {
    const read = async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        n += value.length;
        if (n > 8 * 1024 * 1024) return null;
        chunks.push(value);
      }
      const b = new Uint8Array(n);
      let p = 0;
      for (const c of chunks) {
        b.set(c, p);
        p += c.length;
      }
      return Array.from(
        new Uint8Array(await crypto.subtle.digest('SHA-256', b)),
        (x) => x.toString(16).padStart(2, '0'),
      ).join('');
    };
    return await Promise.race([
      read(),
      new Promise((r) => {
        t = setTimeout(() => r(null), 2500);
      }),
    ]);
  } finally {
    clearTimeout(t);
    reader.cancel().catch(() => {});
  }
}
export async function inspect(m) {
  manifest(m);
  if (location.protocol !== 'http:' || location.hostname !== '127.0.0.1')
    throw Error('LOOPBACK_REQUIRED');
  const sw = navigator.serviceWorker,
    reg = await sw.getRegistration(location.href);
  const before = [reg?.installing, reg?.waiting, reg?.active, sw.controller];
  const states = await Promise.all(before.map(identify));
  const exists = await caches.has(m.cache),
    cache = exists ? await caches.open(m.cache) : null;
  const assets = m.assets.filter((a) => a.path !== m.worker);
  const expected = new Set(assets.map((a) => location.origin + a.path));
  const keys = cache ? await cache.keys() : [];
  const exact =
    keys.length === expected.size &&
    keys.every((k) => k.method === 'GET' && expected.has(k.url));
  const cacheDigests = {},
    probeDigests = {};
  for (const a of assets) {
    try {
      cacheDigests[a.path] = await digest(
        await cache?.match(location.origin + a.path),
      );
    } catch {
      cacheDigests[a.path] = null;
    }
    try {
      probeDigests[a.path] = await digest(
        await fetch(a.path, {
          credentials: 'omit',
          cache: 'no-store',
          redirect: 'error',
          signal: AbortSignal.timeout(2500),
        }),
      );
    } catch {
      probeDigests[a.path] = null;
    }
  }
  const after = await sw.getRegistration(location.href);
  const refs = [
    after?.installing,
    after?.waiting,
    after?.active,
    sw.controller,
  ];
  return {
    stableWorkers: before.every(
      (w, i) =>
        w === refs[i] && (w?.state ?? null) === (states[i]?.state ?? null),
    ),
    online: navigator.onLine,
    document:
      document.querySelector('meta[name="pwa-release"]')?.content ?? null,
    installing: states[0],
    waiting: states[1],
    active: states[2],
    controller: states[3],
    expectedWorker:
      reg?.active?.scriptURL === location.origin + m.worker &&
      sw.controller?.scriptURL === location.origin + m.worker,
    cachePresent: exists,
    cacheKeysExact: exact,
    cacheDigests,
    probeDigests,
    origin: location.origin,
    documentIsEntry: location.href === location.origin + m.entry,
  };
}
export function assess(m, s, canary = {}, trace = null) {
  manifest(m);
  const e = [];
  if (s?.stableWorkers !== true) e.push('WORKERS_CHANGED_OR_UNOBSERVED');
  if (canary.onlineOK !== true || canary.offlineBlocked !== true)
    e.push('MISSING_NETWORK_CONTROL');
  if (!s || s.online !== false) e.push('OFFLINE_NOT_OBSERVED');
  if (s?.document !== m.release || s?.documentIsEntry !== true)
    e.push('DOCUMENT_NOT_EXPECTED');
  if (s?.expectedWorker !== true) e.push('WORKER_URL_MISMATCH');
  for (const k of ['active', 'controller'])
    if (s?.[k]?.release !== m.release || s?.[k]?.state !== 'activated')
      e.push(k.toUpperCase() + '_NOT_EXPECTED');
  if (s?.waiting !== null || s?.installing !== null)
    e.push('TRANSITION_NOT_SETTLED');
  if (s?.cachePresent !== true || s?.cacheKeysExact !== true)
    e.push('CACHE_COHORT_MISMATCH');
  for (const a of m.assets.filter((a) => a.path !== m.worker)) {
    if (s?.cacheDigests?.[a.path] !== a.sha256)
      e.push('CACHED_BYTES_MISMATCH ' + a.path);
    if (s?.probeDigests?.[a.path] !== a.sha256)
      e.push('PROBE_BYTES_MISMATCH ' + a.path);
  }
  // The repeated fetch above cannot establish what an HTML navigation or a script tag received.
  // Require independently collected page response bytes from the same offline navigation.
  if (
    !trace ||
    trace.captureComplete !== true ||
    trace.offline !== true ||
    s?.origin === undefined ||
    trace.entryURL !== s.origin + m.entry ||
    !Array.isArray(trace.responses) ||
    !Array.isArray(trace.errors)
  ) {
    e.push('ACTUAL_NAVIGATION_UNOBSERVED');
  } else {
    if (trace.errors.length) e.push('ACTUAL_NAVIGATION_INCOMPLETE');
    for (const a of m.assets.filter((a) => a.path !== m.worker)) {
      if (
        !['document', 'script', 'stylesheet'].includes(a.resourceType) ||
        (a.path === m.entry) !== (a.resourceType === 'document')
      ) {
        e.push('RESOURCE_TYPE_UNDECLARED_OR_UNSUPPORTED ' + a.path);
        continue;
      }
      const hits = trace.responses.filter((r) => r?.url === s.origin + a.path);
      if (hits.length !== 1) {
        e.push('ACTUAL_RESOURCE_MISSING_OR_AMBIGUOUS ' + a.path);
        continue;
      }
      const [hit] = hits;
      if (
        hit.resourceType !== a.resourceType ||
        hit.method !== 'GET' ||
        hit.status !== 200 ||
        hit.fromServiceWorker !== true ||
        hit.redirected !== false ||
        hit.failed !== false
      ) {
        e.push('ACTUAL_RESOURCE_UNVERIFIED ' + a.path);
      }
      if (hit.sha256 !== a.sha256) e.push('ACTUAL_BYTES_MISMATCH ' + a.path);
    }
    const declared = new Set(
      m.assets.filter((a) => a.path !== m.worker).map((a) => s.origin + a.path),
    );
    if (trace.responses.some((r) => !declared.has(r?.url)))
      e.push('ACTUAL_RESOURCE_UNDECLARED');
  }
  return outcome('controlled-offline-shell-responses', e, { release: m.release });
}
