/// <reference types="vitest/config" />
import { execFileSync } from 'node:child_process';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/** The commit being built: `GITHUB_SHA` in CI, else the checkout's HEAD; "unknown" outside a git checkout. */
function buildSha(): string {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA;
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return 'unknown';
  }
}

export default defineConfig({
  plugins: [react()],
  // The public path the site is served from. GitHub Pages serves this repo under /five-nines/; locally it's /.
  base: process.env.BASE_PATH ?? '/',
  define: {
    // Attached to every analytics event (src/analytics.ts).
    __BUILD_SHA__: JSON.stringify(buildSha()),
  },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            // posthog-js is imported dynamically, and only with a key (src/analytics.ts): its own chunk, so a keyless
            // build never fetches it. Checked before the vendor group.
            { name: 'posthog', test: /[\\/]node_modules[\\/]posthog-js[\\/]/, priority: 1 },
            // Third-party code changes rarely; keep it in its own long-cacheable chunk.
            { name: 'vendor', test: /node_modules/ },
          ],
        },
      },
    },
  },
  worker: {
    // The engine worker imports the sim package, which is ES modules throughout.
    format: 'es',
  },
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    // Tests never run analytics, even with a key in .env.local.
    env: { VITE_POSTHOG_KEY: '', VITE_POSTHOG_HOST: '' },
  },
});
