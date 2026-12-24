import { useSyncExternalStore } from 'react';

import type { TvState, TvStore } from './tv';

export function useStore(store: TvStore): TvState {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}
