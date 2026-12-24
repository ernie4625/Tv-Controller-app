// Builds the folder that gets installed on the Mac: dist/CouchPilot and dist/CouchPilot-Mac.zip.
import { execFileSync } from 'child_process';
import { build } from 'esbuild';
import { cpSync, mkdirSync, rmSync } from 'fs';

const out = 'dist/CouchPilot';
rmSync('dist', { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const run = (...a) => execFileSync(a[0], a.slice(1), { stdio: 'inherit' });
run('npx', 'expo', 'export', '--platform', 'web', '--output-dir', `${out}/web`);
await build({
  entryPoints: ['mac/main.ts'],
  outfile: `${out}/couchpilot.js`,
  bundle: true,
  platform: 'node',
  target: 'node22',
  // Optional speed-ups for `ws` that aren't installed.
  external: ['bufferutil', 'utf-8-validate'],
});
cpSync('assets/images/icon.png', `${out}/web/icon.png`);
cpSync('mac/install.sh', `${out}/install.sh`);
execFileSync('zip', ['-qr', 'CouchPilot-Mac.zip', 'CouchPilot'], { cwd: 'dist', stdio: 'inherit' });
