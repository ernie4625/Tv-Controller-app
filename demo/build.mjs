// Builds the practice remote, a page that works from any folder: dist/demo.
import { execFileSync } from 'child_process';
import { cpSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs';

const out = 'dist/demo';
rmSync(out, { recursive: true, force: true });
execFileSync('npx', ['expo', 'export', '--platform', 'web', '--output-dir', out], {
  stdio: 'inherit',
  env: { ...process.env, COUCHPILOT_DEMO: '1' },
});

const scripts = `${out}/_expo/static/js/web`;
const [script] = readdirSync(scripts).filter((f) => f.endsWith('.js'));
// Pictures and fonts move next to the page, under short names.
const code = readFileSync(`${scripts}/${script}`, 'utf8').replace(
  /"\/(assets\/[^"]+\/([^/"]+)\.\w{32}(\.\w+))"/g,
  (_, from, name, type) => {
    cpSync(`${out}/${from}`, `${out}/${name}${type}`);
    return `"./${name}${type}"`;
  },
);
writeFileSync(`${out}/remote.js`, code);
rmSync(`${out}/assets`, { recursive: true });
rmSync(`${out}/_expo`, { recursive: true });
rmSync(`${out}/metadata.json`);
cpSync('assets/images/icon.png', `${out}/icon.png`);
const html = readFileSync(`${out}/index.html`, 'utf8')
  .replace(/src="\/_expo[^"]+"/, 'src="./remote.js"')
  .replace(/ *<link rel="manifest"[^>]*>\n/, '')
  .replace('href="/icon.png"', 'href="./icon.png"')
  .replace(
    /<title>.*<\/title>/,
    `<title>CouchPilot practice remote</title>
    <meta name="claude:search" content="A practice TV remote for a phone: a 3D brushed-metal remote with an arrow ring, volume, playback and app buttons. It is connected to a pretend TV, so every button can be tried without controlling anything. App buttons can be added, renamed and moved, and the remote color changed.">`,
  );
writeFileSync(`${out}/index.html`, html);
