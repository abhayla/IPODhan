// Copied into web/ of the version under test by test.yml (requirement 14.8). The same file runs both versions, so
// their two lists can be compared: built app, no retries, three workers, both browser-test sizes.
import base from './playwright.config';

export default {
  ...base,
  timeout: 30000,
  retries: 0,
  workers: 3,
  maxFailures: 0,
  webServer: { command: 'npx next start -p 3000', url: 'http://localhost:3000', reuseExistingServer: false, timeout: 120000 },
};
