import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  workers: process.env.CI ? 2 : 3,
  fullyParallel: true,
  use: { baseURL: 'http://localhost:4187/', viewport: { width: 390, height: 844 } },
  webServer: {
    // CI has built it already.
    command: process.env.CI ? 'pnpm preview --port 4187 --strictPort' : 'pnpm build && pnpm preview --port 4187 --strictPort',
    url: 'http://localhost:4187/',
    reuseExistingServer: !process.env.CI,
  },
})
