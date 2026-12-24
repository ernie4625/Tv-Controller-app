import { execFileSync, spawn } from 'child_process';
import { hostname } from 'os';
import { join } from 'path';

import { createTvStore } from '../src/store/tv';
import { createDisk } from './disk';
import { createRemoteServer } from './server';

const PORT = 8055;

/** The Mac's Bonjour name, which stays the same when the router hands out a new address. */
function networkName(): string {
  try {
    const name = execFileSync('/usr/sbin/scutil', ['--get', 'LocalHostName'], {
      encoding: 'utf8',
    }).trim();
    if (/^[\w-]+$/.test(name)) return `${name}.local`;
  } catch {
    // Not a Mac, or no name set.
  }
  return `${hostname().split('.')[0]}.local`;
}

async function main() {
  const disk = createDisk(process.env.COUCHPILOT_DATA ?? join(__dirname, 'data'));
  const store = createTvStore(disk, undefined, 'Mac');
  const server = createRemoteServer({
    store,
    secret: disk.secret,
    web: join(__dirname, 'web'),
    name: networkName,
  });
  await server.listen(PORT);
  if (process.platform === 'darwin') {
    // An idle Mac would fall asleep and stop answering the phones. Its display may still sleep.
    spawn('/usr/bin/caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' }).on(
      'error',
      (e) => console.error(`Could not keep the Mac awake: ${e.message}`),
    );
  }
  console.log(`CouchPilot is running on port ${PORT}`);
  await store.resume();
}

main().catch((e: Error) => {
  console.error(`CouchPilot could not start: ${e.message}`);
  process.exit(1);
});
