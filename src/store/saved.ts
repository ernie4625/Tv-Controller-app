import type { RemoteSetup, SavedTv } from './tv';

function parse<T>(raw: string | null, good: (value: T) => boolean): T | null {
  try {
    const value = JSON.parse(raw ?? 'null') as T | null;
    return value && good(value) ? value : null;
  } catch {
    return null;
  }
}

/** The saved TV, or null when what was saved is missing or damaged. */
export const readTv = (raw: string | null) =>
  parse<SavedTv>(
    raw,
    (tv) =>
      typeof tv.ip === 'string' &&
      typeof tv.serial === 'string' &&
      typeof tv.network === 'string' &&
      Array.isArray(tv.apps),
  );

/** The saved buttons and finish, or null when what was saved is missing or damaged. */
export const readRemote = (raw: string | null) =>
  parse<RemoteSetup>(
    raw,
    (setup) =>
      typeof setup.finish === 'string' &&
      Array.isArray(setup.apps) &&
      setup.apps.every((a) => typeof a?.id === 'string' && typeof a.name === 'string'),
  );
