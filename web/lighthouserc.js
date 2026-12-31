/**
 * Lighthouse CI settings, read by the Lighthouse step of .github/workflows/ci.yml.
 *
 * Each page has its own limits: what it measured on the CI runner plus a small margin, so a page that gets
 * slower fails the run. They are NOT the targets (performance 0.9, LCP 2500 ms, CLS 0.1, TBT 300 ms).
 * Tighten a page's limits when it is made faster; never loosen one to get a run green without saying why.
 */

const BASE = 'http://localhost:3000';

// [path, min performance score, max LCP ms, max CLS, max total blocking ms]
const PAGES = [
  ['/', 0.72, 3000, 0.05, 300],
  ['/mainboard-ipos', 0.55, 3600, 0.05, 550],
  ['/dashboard', 0.5, 5400, 0.05, 550],
  ['/tools/lot-calculator', 0.65, 3400, 0.05, 450],
  ['/tools/compare', 0.42, 3400, 0.25, 700],
];

const exactly = (url) => `^${url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`;

module.exports = {
  ci: {
    collect: {
      numberOfRuns: 3,
      url: PAGES.map(([path]) => BASE + path),
      startServerCommand: 'npm run start',
      startServerReadyPattern: 'Ready',
      startServerReadyTimeout: 30000,
      settings: {
        throttling: {
          rttMs: 150,
          throughputKbps: 1638.4,
          cpuSlowdownMultiplier: 4,
        },
        formFactor: 'desktop',
        screenEmulation: {
          mobile: false,
          width: 1350,
          height: 940,
          deviceScaleFactor: 1,
        },
      },
    },

    assert: {
      // A page without its own row would be measured but never judged, so the rows are built from PAGES.
      assertMatrix: PAGES.map(([path, score, lcp, cls, tbt]) => ({
        matchingUrlPattern: exactly(BASE + path),
        aggregationMethod: 'median',
        assertions: {
          'categories:performance': ['error', { minScore: score }],
          'largest-contentful-paint': ['error', { maxNumericValue: lcp }],
          'cumulative-layout-shift': ['error', { maxNumericValue: cls }],
          'total-blocking-time': ['error', { maxNumericValue: tbt }],
          'categories:accessibility': ['warn', { minScore: 0.9 }],
          'categories:best-practices': ['warn', { minScore: 0.9 }],
          'categories:seo': ['warn', { minScore: 0.9 }],
        },
      })),
    },

    upload: {
      target: 'filesystem',
      outputDir: '.lighthouseci/reports',
    },
  },
};
