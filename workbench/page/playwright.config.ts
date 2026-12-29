import { defineConfig } from '@playwright/test'

/**
 * The built page over the pathway project, with runs of its own that every test shares and none can count on being first to,
 * and over a year of hours, which `year.spec.ts` is about. `model.spec.ts` changes the model of a copy of its own.
 *
 * A busy machine takes seconds to answer, so an expectation waits for longer than it has to where nothing else is running.
 * It is New York here and in the browser, because in UTC a time that is read in the wrong zone looks right.
 */
process.env.TZ = 'America/New_York'
export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  retries: 0,
  expect: { timeout: 15_000 },
  use: { baseURL: 'http://localhost:8765', actionTimeout: 10_000, timezoneId: process.env.TZ },
  webServer: [
    { command: 'sh e2e/serve.sh', url: 'http://localhost:8765/api/project', timeout: 120_000 },
    { command: 'sh e2e/serve-year.sh', url: 'http://localhost:8766/api/project', timeout: 120_000 },
    { command: 'sh e2e/serve-model.sh', url: 'http://localhost:8767/api/project', timeout: 120_000 },
  ],
})
