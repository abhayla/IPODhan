/**
 * Sentry — browser/client initialization.
 *
 * Next.js 15 + Sentry SDK v10 load this file automatically on the client; it
 * replaces the legacy `sentry.client.config.ts` (which the stale
 * scripts/validate-sentry-setup.ts still looks for — see
 * docs/monitoring/webpack-session5-root-cause.md).
 *
 * DSN-gated: unset NEXT_PUBLIC_SENTRY_DSN means no init and no network calls.
 */
import { resolveClientDsn, resolveTracesSampleRate } from './lib/monitoring/sentry-env';

type SentrySdk = typeof import('@sentry/nextjs');

// The browser needs the NEXT_PUBLIC_-prefixed variable specifically — a bare
// SENTRY_DSN is not inlined into the client bundle.
const dsn = resolveClientDsn();

// The SDK is about 120 KB gzipped. It is imported only when a DSN exists, so a
// build or environment without one ships none of it (measured on production and
// staging 14 Dec 2026: no DSN in any chunk, yet the SDK was in every page's JS).
const sentryReady: Promise<SentrySdk> | null = dsn
  ? import('@sentry/nextjs').then((Sentry) => {
      Sentry.init({
        dsn,
        environment: process.env.NODE_ENV,
        tracesSampleRate: resolveTracesSampleRate(),
        debug: false,
      });
      return Sentry;
    })
  : null;

// Instruments App Router client-side navigations for tracing.
export function onRouterTransitionStart(...args: Parameters<SentrySdk['captureRouterTransitionStart']>) {
  void sentryReady?.then((Sentry) => Sentry.captureRouterTransitionStart(...args));
}
