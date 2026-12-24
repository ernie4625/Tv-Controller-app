import { phone } from './phone';
import { createTvStore } from './tv';
import { useStore } from './use-store';

export const tvStore = createTvStore(phone);
export const useTv = () => useStore(tvStore);
export type { TvState } from './tv';
