// Self-contained CLI demonstration; no changes to any real site.
import { mkdtemp, writeFile, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { release } from './fixture.mjs';
const dir = await mkdtemp(join(tmpdir(), 'release-guard-'));
try {
  const path = join(dir, 'trusted.json'),
    dist = join(dir, 'dist');
  await mkdir(dist);
  const a = release('A'),
    b = release('B');
  await writeFile(path, JSON.stringify(b.manifest));
  async function deploy(files) {
    for (const [name, body] of Object.entries(files))
      await writeFile(join(dist, name.slice(1)), body);
  }
  async function check(label, want) {
    const r = spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL('../cli.mjs', import.meta.url)),
        'verify',
        path,
        '--dir',
        dist,
      ],
      { encoding: 'utf8' },
    );
    const report = JSON.parse(r.stdout);
    console.log(
      JSON.stringify({
        scenario: label,
        exit: r.status,
        scope: report.scope,
        errors: report.errors,
      }),
    );
    if (r.status !== want) throw Error('UNEXPECTED_EXIT');
  }
  await deploy(a.files);
  await check('A on disk, B expected', 1);
  await deploy(b.files);
  await check('B complete', 0);
  await writeFile(join(dist, 'app.js'), a.files['/app.js']);
  await check('B with A JavaScript', 1);
} finally {
  await rm(dir, { recursive: true, force: true });
}
