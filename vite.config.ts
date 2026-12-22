import { defineConfig } from 'vitest/config';

export default defineConfig(({ mode }) => {
  const single = mode === 'single';
  return {
    // Relative paths, so the build works from any folder of any host.
    base: './',
    build: {
      target: 'es2022',
      chunkSizeWarningLimit: 900,
      // `npm run build:single` packs fonts and code into one HTML file.
      ...(single
        ? {
            outDir: 'dist-single',
            assetsInlineLimit: 1_000_000,
            rolldownOptions: { output: { codeSplitting: false } },
          }
        : {}),
    },
    test: { include: ['tests/**/*.test.ts'] },
  };
});
