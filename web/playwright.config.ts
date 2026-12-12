import { defineConfig, devices } from '@playwright/test';

/**
 * Story 8.1: Comprehensive Testing Suite
 * E2E Testing Configuration with Cross-Browser and Mobile Support
 *
 * See https://playwright.dev/docs/test-configuration.
 */
export default defineConfig({
  testDir: './tests/e2e',
  /* Run tests in files in parallel */
  fullyParallel: true,
  /* Fail the build on CI if you accidentally left test.only in the source code. */
  forbidOnly: !!process.env.CI,
  /* Retry on CI only */
  retries: process.env.CI ? 2 : 0,
  /* Opt out of parallel tests on CI. */
  workers: process.env.CI ? 1 : 2, // Reduced from default to prevent DB pool exhaustion
  /* Stop early if cascading failures occur */
  maxFailures: 10,
  /* Increase timeout for slow routes (mainboard-ipos) */
  timeout: 45000, // 45 seconds (increased from default 30s)
  /* Reporter to use. See https://playwright.dev/docs/test-reporters */
  reporter: [
    ['html'],
    ['json', { outputFile: 'test-results/e2e-results.json' }],
    ['junit', { outputFile: 'test-results/e2e-results.xml' }],
  ],
  /* Shared settings for all the projects below. See https://playwright.dev/docs/api/class-testoptions. */
  use: {
    /* Base URL to use in actions like `await page.goto('/')`. */
    baseURL: 'http://localhost:3000',
    /* Collect trace when retrying the failed test. See https://playwright.dev/docs/trace-viewer */
    trace: 'on-first-retry',
    /* Screenshot on failure */
    screenshot: 'only-on-failure',
    /* Video on failure */
    video: 'retain-on-failure',
  },

  /* Configure projects for major browsers - Story 8.1 Requirement */
  projects: [
    // Desktop Browsers
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'firefox',
      use: { ...devices['Desktop Firefox'] },
    },
    {
      name: 'webkit',
      use: { ...devices['Desktop Safari'] },
    },
    // Microsoft Edge (Story 8.1 Requirement)
    {
      name: 'edge',
      use: {
        ...devices['Desktop Edge'],
        channel: 'msedge',
      },
    },

    // Mobile Viewports (Story 8.1 Requirement)
    {
      name: 'mobile-chrome',
      use: { ...devices['Pixel 5'] },
    },
    {
      name: 'mobile-safari',
      use: { ...devices['iPhone 12'] },
    },
    {
      name: 'tablet-ipad',
      use: { ...devices['iPad Pro'] },
    },
    // 360x800 phone gate (mobile-first rule). Runs only its own spec; the spec
    // skips itself under every other project.
    {
      name: 'phone-360',
      testMatch: /mobile-layout-360\.spec\.ts/,
      use: { ...devices['Pixel 5'], viewport: { width: 360, height: 800 } },
    },
  ],

  /* Run a local dev server before the tests — EXCEPT for prod-verify, which
     targets the live site (PROD_BASE_URL) with absolute URLs and must not boot a
     local server (that caused a 120s webServer timeout — #101). */
  webServer: process.env.PROD_BASE_URL
    ? undefined
    : {
        command: 'npm run dev',
        url: 'http://localhost:3000',
        reuseExistingServer: !process.env.CI,
        timeout: 120000,
      },
});
