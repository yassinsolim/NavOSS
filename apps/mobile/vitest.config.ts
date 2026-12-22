import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

// The `paths` of tsconfig.json, which Metro reads and Vitest does not.
export default defineConfig({
  resolve: {
    alias: [
      { find: /^@\/assets\//, replacement: fileURLToPath(new URL('assets/', import.meta.url)) },
      { find: /^@\//, replacement: fileURLToPath(new URL('src/', import.meta.url)) },
    ],
  },
});
