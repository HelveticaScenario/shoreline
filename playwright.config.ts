/**
 * Playwright E2E test configuration for the Shoreline Electron app.
 *
 * Usage:
 *   pnpm test:e2e           — run all E2E tests
 *
 * Prerequisites:
 *   The Vite main/preload bundles must exist in .vite/build/ (run `pnpm start`
 *   once to create them). The webServer config below serves the renderer on
 *   the port those bundles load it from (or reuses your existing `pnpm start`
 *   dev server if it's already running).
 */

import { defineConfig } from '@playwright/test';
import { rendererPort } from './e2e/devBuild';

const port = rendererPort();

export default defineConfig({
    testDir: './e2e',
    globalSetup: './e2e/devBuild.ts',
    timeout: 60_000,
    retries: 0,
    workers: 1, // Electron tests must run serially (one app instance at a time)
    reporter: [['list'], ['html', { open: 'never' }]],
    use: {
        trace: 'retain-on-failure',
        screenshot: 'only-on-failure',
    },

    /**
     * Serve the renderer with a Vite dev server. In dev mode (`pnpm start`)
     * forge runs this server itself; `reuseExistingServer: true` picks it up
     * when present. Without a dev build there is no port to serve on, and
     * the global setup ends the run; the config itself still loads, as tools
     * that only read it need it to.
     */
    webServer:
        port === null
            ? undefined
            : {
                  command: `pnpm exec vite --config vite.renderer.config.mts --port ${port} --strictPort`,
                  port,
                  reuseExistingServer: true,
                  timeout: 30_000,
              },
});
