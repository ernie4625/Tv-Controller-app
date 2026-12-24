import { execFileSync } from 'child_process';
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
  return hostname();
}

async function main() {
  const disk = createDisk(process.env.COUCHPILOT_DATA ?? join(__dirname, 'data'));
  const store = createTvStore(disk, undefined, 'Mac');
  const server = createRemoteServer({
    store,
    secret: disk.secret,
    web: join(__dirname, 'web'),
    name: networkName(),
  });
  await server.listen(PORT);
  console.log(`CouchPilot is running on port ${PORT}`);
  await store.resume();
}

main().catch((e: Error) => {
  console.error(`CouchPilot could not start: ${e.message}`);
  process.exit(1);
});
