import { defineConfig } from '@playwright/test'

/** The built page over the pathway project, with runs of its own that every test shares and none can count on being first to. */
export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  retries: 0,
  use: { baseURL: 'http://localhost:8765', actionTimeout: 10_000 },
  webServer: {
    command: 'sh e2e/serve.sh',
    url: 'http://localhost:8765/api/project',
    timeout: 60_000,
  },
})
