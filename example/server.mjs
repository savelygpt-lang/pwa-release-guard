import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { release } from './fixture.mjs';
const mode = process.argv[2] || 'good';
if (
  ![
    'good',
    'pin',
    'mixed',
    'cache-hole',
    'install-fail',
    'destination-split',
    'not-requested',
  ].includes(mode)
)
  throw Error('INVALID_SCENARIO');
const a = release('A'),
  b = release('B', mode);
let rev = a;
const code = {};
for (const p of ['schema', 'browser'])
  code['/' + p + '.mjs'] = await readFile(
    new URL('../' + p + '.mjs', import.meta.url),
  );
const server = http.createServer((req, res) => {
  if (
    req.method !== 'GET' ||
    req.headers.host !== '127.0.0.1:' + server.address().port
  ) {
    res.writeHead(400).end();
    return;
  }
  const p = req.url;
  let body =
    code[p] || (Object.hasOwn(rev.files, p) ? rev.files[p] : undefined);
  if (p === '/sw.js' && rev === b && mode === 'pin') body = a.files[p];
  if (p === '/app.js' && rev === b && mode === 'install-fail') body = undefined;
  if (body === undefined) {
    res.writeHead(404, { 'Cache-Control': 'no-store' }).end();
    return;
  }
  res
    .writeHead(200, {
      'Content-Type': p.endsWith('.html')
        ? 'text/html'
        : p.endsWith('.css')
          ? 'text/css'
          : 'text/javascript',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    })
    .end(body);
});
server.listen(0, '127.0.0.1', () =>
  console.log(
    JSON.stringify({
      origin: 'http://127.0.0.1:' + server.address().port,
      a: a.manifest,
      b: b.manifest,
    }),
  ),
);
const input = createInterface({ input: process.stdin });
input.on('line', (l) => {
  if (l === 'B') {
    rev = b;
    console.log('B');
  }
});
input.on('close', () => server.close());
