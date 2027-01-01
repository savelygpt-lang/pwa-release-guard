// Intentionally conservative: portable ASCII paths, no URL encoding or ambiguous segments.
export const safePath = (p) =>
  typeof p === 'string' &&
  p.length <= 240 &&
  /^\/(?:[A-Za-z0-9._~-]+\/)*[A-Za-z0-9._~-]+$/.test(p) &&
  p
    .split('/')
    .slice(1)
    .every((s) => s !== '.' && s !== '..');
export const id = (s) =>
  typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(s);
export function manifest(m) {
  if (
    !m ||
    m.schema !== 1 ||
    !id(m.release) ||
    !id(m.cache) ||
    !safePath(m.worker) ||
    !Array.isArray(m.assets) ||
    m.assets.length < 2 ||
    m.assets.length > 100
  )
    throw Error('INVALID_MANIFEST');
  const seen = new Set();
  for (const a of m.assets) {
    if (
      !a ||
      !safePath(a.path) ||
      !/^[0-9a-f]{64}$/.test(typeof a.sha256 === 'string' ? a.sha256 : '') ||
      seen.has(a.path)
    )
      throw Error('INVALID_ASSET');
    seen.add(a.path);
  }
  if (
    !seen.has(m.worker) ||
    !safePath(m.entry) ||
    !seen.has(m.entry) ||
    m.entry === m.worker
  )
    throw Error('INVALID_ENTRY_OR_WORKER');
  return m;
}
export function outcome(scope, errors, extra = {}) {
  return { scope, ok: errors.length === 0, errors, ...extra };
}
