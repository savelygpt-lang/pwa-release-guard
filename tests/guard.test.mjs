import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { release } from '../example/fixture.mjs';
import { manifest, verify, loopback } from '../guard.mjs';
import { assess } from '../browser.mjs';
const a = release('A'),
  b = release('B');
const m = b.manifest;
async function root(t, x = b) {
  const base = await mkdtemp(join(tmpdir(), 'guard-test-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const dir = join(base, 'public');
  await mkdir(dir);
  for (const [p, data] of Object.entries(x.files))
    await writeFile(join(dir, p.slice(1)), data);
  return { dir, base };
}
function snap() {
  const digest = Object.fromEntries(
    m.assets.filter((a) => a.path !== m.worker).map((a) => [a.path, a.sha256]),
  );
  return {
    origin: 'http://127.0.0.1:8123',
    stableWorkers: true,
    online: false,
    document: 'B',
    documentIsEntry: true,
    expectedWorker: true,
    active: { release: 'B', state: 'activated' },
    controller: { release: 'B', state: 'activated' },
    installing: null,
    waiting: null,
    cachePresent: true,
    cacheKeysExact: true,
    probeDigests: digest,
    cacheDigests: digest,
  };
}
test('complete immutable local release', async (t) => {
  const { dir } = await root(t);
  assert.equal((await verify(m, { dir })).ok, true);
});
test('old pinned release and mixed script fail', async (t) => {
  const { dir } = await root(t, a);
  assert.equal((await verify(m, { dir })).errors.length, 4);
  await writeFile(join(dir, 'index.html'), b.files['/index.html']);
  assert.equal((await verify(m, { dir })).errors.length, 3);
});
test('absence is not success', async (t) => {
  const { dir } = await root(t);
  await rm(join(dir, 'app.js'));
  assert.deepEqual((await verify(m, { dir })).errors, ['MISSING_FILE /app.js']);
});
test('symlink outside release root fails', async (t) => {
  const { dir, base } = await root(t);
  await writeFile(join(base, 'other'), b.files['/app.js']);
  await rm(join(dir, 'app.js'));
  await symlink(join(base, 'other'), join(dir, 'app.js'));
  assert.deepEqual((await verify(m, { dir })).errors, ['OUTSIDE_ROOT /app.js']);
});
test('schema rejects ambiguous paths, wrong digests, duplicate entries and empty cohorts', () => {
  for (const bad of [
    '/../a',
    '/%2e%2e/a',
    '//cdn.test/a',
    '/foo//a',
    '/x?key=1',
    'https://outside.test',
    '/x#fragment',
    '/x\\foo',
    '/.',
  ]) {
    const c = structuredClone(m);
    c.assets[0].path = bad;
    assert.throws(() => manifest(c));
  }
  for (const patch of [
    { assets: [] },
    { release: null },
    { cache: 'bad/' },
    { worker: m.entry },
    { assets: [m.assets[0], m.assets[0]] },
    { worker: '/absent' },
    { entry: '/absent' },
  ])
    assert.throws(() => manifest({ ...m, ...patch }));
  const c = structuredClone(m);
  c.assets[0].sha256 = 'xx';
  assert.throws(() => manifest(c));
});
test('explicit loopback only', () => {
  assert.equal(loopback('http://127.0.0.1:8000/'), 'http://127.0.0.1:8000');
  for (const bad of [
    'https://x.test',
    'http://localhost',
    'http://127.0.0.1.test',
    'http://user:pw@127.0.0.1',
    'http://127.0.0.1:23/x',
    'http://127.0.0.1?x=y',
    'http://127.1',
    'http://2130706433',
    'http://[::1]',
  ])
    assert.throws(() => loopback(bad));
});
test('HTTP missing, redirect and 200 fallback do not pass; no redirect followed', async (t) => {
  let variant = 'ok',
    hits = 0;
  const srv = http.createServer((q, s) => {
    if (q.url === '/other') hits++;
    if (q.url === '/app.js') {
      if (variant === 'missing') return s.writeHead(404).end();
      if (variant === 'redirect')
        return s.writeHead(302, { Location: '/other' }).end();
      if (variant === 'fallback') return s.end(b.files['/index.html']);
    }
    s.end(b.files[q.url] || 'other');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => srv.close(r)));
  const origin = 'http://127.0.0.1:' + srv.address().port;
  assert.equal((await verify(m, { origin })).ok, true);
  for (variant of ['missing', 'redirect', 'fallback'])
    assert.equal((await verify(m, { origin })).ok, false);
  assert.equal(hits, 0);
});
test('stalled HTTP body bounded; no clean pass', async (t) => {
  const srv = http.createServer((q, s) => {
    if (q.url !== '/app.js') return s.end(b.files[q.url]);
    s.write('partial');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => srv.close(r)));
  const result = await verify(m, {
    origin: 'http://127.0.0.1:' + srv.address().port,
  });
  assert.equal(result.ok, false);
  assert.equal(result.errors.length, 1);
});
test('entry point: 0 complete, 1 incomplete, 2 invalid invocation', async (t) => {
  const { dir, base } = await root(t);
  const f = join(base, 'trusted.json');
  await writeFile(f, JSON.stringify(m));
  const call = (...args) =>
    spawnSync(
      process.execPath,
      [fileURLToPath(new URL('../cli.mjs', import.meta.url)), ...args],
      { encoding: 'utf8' },
    );
  assert.equal(call('verify', f, '--dir', dir).status, 0);
  await rm(join(dir, 'app.js'));
  assert.equal(call('verify', f, '--dir', dir).status, 1);
  assert.equal(call('--bad').status, 2);
  assert.equal(call('verify', f, '--origin', 'https://example.com').status, 2);
});
const canary = { onlineOK: true, offlineBlocked: true };
function trace() {
  const s = snap();
  return {
    captureComplete: true,
    offline: true,
    entryURL: s.origin + m.entry,
    errors: [],
    responses: m.assets
      .filter((a) => a.path !== m.worker)
      .map((a) => ({
        url: s.origin + a.path,
        resourceType: a.resourceType,
        method: 'GET',
        status: 200,
        fromServiceWorker: true,
        redirected: false,
        failed: false,
        sha256: a.sha256,
      })),
  };
}
test('offline verdict requires all observations; online/missing/pending/superseded fail', () => {
  assert.equal(assess(m, snap()).ok, false);
  assert.equal(assess(m, snap(), canary).ok, false);
  assert.equal(assess(m, snap(), canary, trace()).ok, true);
  assert.equal(assess(m, null).ok, false);
  for (const p of [
    { stableWorkers: false },
    { online: true },
    { cachePresent: false },
    { expectedWorker: false },
    { controller: null },
    { active: { state: 'installed', release: 'B' } },
    { installing: { release: 'B' } },
    { waiting: { release: 'B' } },
    { cacheKeysExact: false },
    { document: 'A' },
    { cacheDigests: {} },
    { probeDigests: {} },
    { documentIsEntry: false },
  ])
    assert.equal(assess(m, { ...snap(), ...p }, canary, trace()).ok, false);
});

test('actual response evidence absent or incomplete is not a pass', () => {
  for (const patch of [
    { captureComplete: false },
    { offline: false },
    { entryURL: 'http://127.0.0.1:8123/not-entry' },
    { errors: ['TIMEOUT'] },
    { responses: [] },
    { responses: null },
  ])
    assert.equal(assess(m, snap(), canary, { ...trace(), ...patch }).ok, false);
});
test('actual script differs even when cache and ordinary fetch probes match', () => {
  const t = trace();
  t.responses.find((r) => r.resourceType === 'script').sha256 =
    a.manifest.assets.find((a) => a.resourceType === 'script').sha256;
  assert.deepEqual(assess(m, snap(), canary, t).errors, [
    'ACTUAL_BYTES_MISMATCH /app.js',
  ]);
});
test('inaccurate or unavailable script response metadata never passes', () => {
  for (const patch of [
    { sha256: null },
    { resourceType: 'fetch' },
    { method: 'POST' },
    { status: 304 },
    { failed: true },
    { redirected: true },
    { fromServiceWorker: false },
    { fromServiceWorker: null },
  ]) {
    const t = trace();
    Object.assign(
      t.responses.find((r) => r.resourceType === 'script'),
      patch,
    );
    assert.equal(assess(m, snap(), canary, t).ok, false);
  }
});
test('unknown declaration, missing or duplicate resource evidence never passes', () => {
  for (const resourceType of [undefined, 'fetch', 'document']) {
    const bad = structuredClone(m);
    bad.assets.find((a) => a.path === '/app.js').resourceType = resourceType;
    assert.equal(assess(bad, snap(), canary, trace()).ok, false);
  }
  const t = trace();
  t.responses = t.responses.filter((r) => r.resourceType !== 'script');
  assert.deepEqual(assess(m, snap(), canary, t).errors, [
    'ACTUAL_RESOURCE_MISSING_OR_AMBIGUOUS /app.js',
  ]);
  const duplicate = trace();
  duplicate.responses.push(
    duplicate.responses.find((r) => r.resourceType === 'script'),
  );
  assert.equal(assess(m, snap(), canary, duplicate).ok, false);
  const extra = trace();
  extra.responses.push({ url: 'UNDECLARED', resourceType: 'script' });
  assert.equal(assess(m, snap(), canary, extra).ok, false);
});
