import { phone } from './phone';
import { createTvStore, useStore } from './tv';

export const tvStore = createTvStore(phone);
export const useTv = () => useStore(tvStore);
