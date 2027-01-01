import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { resolve, relative, isAbsolute } from 'node:path';
import { get } from 'node:http';
import { manifest, outcome } from './schema.mjs';
export { manifest } from './schema.mjs';
export const LIMIT = 8 * 1024 * 1024;
export const sha256 = (b) => createHash('sha256').update(b).digest('hex');
export function loopback(value) {
  let u;
  try {
    u = new URL(value);
  } catch {
    throw Error('INVALID_ORIGIN');
  }
  if (
    u.protocol !== 'http:' ||
    u.hostname !== '127.0.0.1' ||
    u.username ||
    u.password ||
    u.search ||
    u.hash ||
    u.pathname !== '/' ||
    !/^http:\/\/127\.0\.0\.1(?::[0-9]+)?\/?$/.test(value)
  )
    throw Error('LOOPBACK_ORIGIN_REQUIRED');
  return u.origin;
}
async function fromDisk(root, key) {
  let target;
  try {
    target = await realpath(resolve(root, '.' + key));
  } catch (e) {
    throw Error(e.code === 'ENOENT' ? 'MISSING_FILE' : 'FILE_UNAVAILABLE');
  }
  const rel = relative(root, target);
  if (
    !rel ||
    rel === '..' ||
    rel.startsWith('../') ||
    rel.startsWith('..\\') ||
    isAbsolute(rel)
  )
    throw Error('OUTSIDE_ROOT');
  const h = await open(target, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const st = await h.stat();
    if (!st.isFile() || st.size > LIMIT) throw Error('NOT_SMALL_REGULAR_FILE');
    // Read at most LIMIT bytes plus a sentinel; do not trust a stale stat size.
    const chunks = [];
    let n = 0;
    while (n <= LIMIT) {
      const b = Buffer.allocUnsafe(Math.min(65536, LIMIT + 1 - n));
      const r = await h.read(b, 0, b.length);
      if (!r.bytesRead) break;
      chunks.push(b.subarray(0, r.bytesRead));
      n += r.bytesRead;
    }
    if (n > LIMIT) throw Error('TOO_LARGE');
    return Buffer.concat(chunks, n);
  } finally {
    await h.close();
  }
}
function fromHttp(origin, key) {
  return new Promise((ok, no) => {
    const req = get(
      origin + key,
      {
        agent: false,
        headers: { 'accept-encoding': 'identity', 'cache-control': 'no-cache' },
      },
      (res) => {
        if (
          res.statusCode !== 200 ||
          !['identity', undefined].includes(res.headers['content-encoding'])
        ) {
          no(Error('HTTP_' + res.statusCode + '_OR_ENCODING'));
          res.destroy();
          return;
        }
        let n = 0;
        const chunks = [];
        res.on('data', (b) => {
          n += b.length;
          if (n > LIMIT) {
            no(Error('TOO_LARGE'));
            res.destroy();
          } else chunks.push(b);
        });
        res.on('end', () => ok(Buffer.concat(chunks)));
        res.on('error', () => no(Error('BODY_UNAVAILABLE')));
        res.on('aborted', () => no(Error('BODY_UNAVAILABLE')));
      },
    );
    const timer = setTimeout(() => req.destroy(Error('DEADLINE')), 2500);
    req.on('close', () => clearTimeout(timer));
    req.on('error', (e) =>
      no(Error(e.message === 'DEADLINE' ? 'DEADLINE' : 'NETWORK_UNAVAILABLE')),
    );
  });
}
export async function verify(input, options = {}) {
  const m = manifest(input);
  const { dir, origin } = options;
  if ((typeof dir === 'string') === (typeof origin === 'string'))
    throw Error('SELECT_ONE_TARGET');
  const root = dir === undefined ? null : await realpath(dir);
  const base = origin === undefined ? null : loopback(origin);
  const checks = [];
  const errors = [];
  for (const a of m.assets) {
    try {
      const hash = sha256(
        await (root ? fromDisk(root, a.path) : fromHttp(base, a.path)),
      );
      const match = hash === a.sha256;
      checks.push({
        path: a.path,
        expected: a.sha256,
        actual: hash,
        ok: match,
      });
      if (!match) errors.push('DIGEST_MISMATCH ' + a.path);
    } catch (e) {
      const reason = /^(?:[A-Z_0-9]+)$/.test(e.message)
        ? e.message
        : 'READ_ERROR';
      checks.push({ path: a.path, ok: false, error: reason });
      errors.push(reason + ' ' + a.path);
    }
  }
  return outcome(root ? 'build-files' : 'loopback-origin', errors, {
    release: m.release,
    checks,
  });
}
