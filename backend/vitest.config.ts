import { defineConfig } from 'vitest/config';

// The excluded files use node:test against PostgreSQL; run them with `npm run test:integration`.
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    exclude: ['src/extract.test.ts', 'src/product.test.ts', 'src/auth.test.ts', 'src/annotations.test.ts', 'src/similarityCache.test.ts', 'src/exportRenderer.test.ts', 'node_modules/**'],
  },
});
