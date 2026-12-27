import { defineConfig } from 'vite'

// Bundles the tests so Node's built-in runner can execute them (no test framework needed)
export default defineConfig({
  publicDir: false,
  logLevel: 'warn',
  ssr: { noExternal: true },
  build: {
    ssr: 'tests/lib.test.ts',
    outDir: 'node_modules/.tmp/tests',
    rolldownOptions: { output: { entryFileNames: '[name].mjs' } },
  },
})
