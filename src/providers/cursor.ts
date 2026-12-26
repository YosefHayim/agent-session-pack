import { join } from 'node:path';
import type { ProviderAdapter } from './types.js';

export const cursorProvider: ProviderAdapter = {
  id: 'cursor',
  label: 'Cursor',
  mode: 'backup-only',
  defaultRoots(home) {
    return [join(home, 'Library', 'Application Support', 'Cursor')];
  },
  async discover() {
    return [];
  },
};
