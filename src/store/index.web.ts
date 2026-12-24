import { useStore } from './use-store';
import { createWebStore, pageSecret } from './web';

/** In a browser there is no way to reach the TV, so the helper on the Mac does it for us. */
export const tvStore = createWebStore({
  secret: pageSecret(),
  open: () => new WebSocket(`${location.protocol.replace('http', 'ws')}//${location.host}/ws`),
});
export const useTv = () => useStore(tvStore);
export type { TvState } from './tv';
