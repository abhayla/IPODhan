import { retiredRoute } from '@/lib/http/retired-route';

// Retired by OD-172 (SEBI PR No. 76/2026).
export function GET() {
  return retiredRoute();
}
