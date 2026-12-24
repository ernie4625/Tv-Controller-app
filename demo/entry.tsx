import { registerRootComponent } from 'expo';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { Remote } from '@/ui/remote';

registerRootComponent(() => (
  <SafeAreaProvider>
    <Remote />
  </SafeAreaProvider>
));
