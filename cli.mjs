#!/usr/bin/env node
import { readFile, stat } from 'node:fs/promises';
import { verify } from './guard.mjs';
const a = process.argv.slice(2);
if (a[0] === '--help' && a.length === 1) {
  console.log(
    'pwa-release-guard verify TRUSTED-MANIFEST.json (--dir DIST | --origin http://127.0.0.1:PORT)',
  );
  process.exitCode = 0;
} else
  try {
    if (
      a.length !== 4 ||
      a[0] !== 'verify' ||
      !['--dir', '--origin'].includes(a[2])
    )
      throw Error('USAGE: run --help');
    if (!(await stat(a[1])).isFile() || (await stat(a[1])).size > 65536)
      throw Error('INVALID_MANIFEST_FILE');
    const m = JSON.parse(await readFile(a[1], 'utf8'));
    const result = await verify(m, { [a[2].slice(2)]: a[3] });
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.ok ? 0 : 1;
  } catch (e) {
    console.error(
      JSON.stringify({
        ok: false,
        scope: 'input',
        error: /^[A-Z_0-9: -]+$/.test(e.message) ? e.message : 'INVALID_INPUT',
      }),
    );
    process.exitCode = 2;
  }
