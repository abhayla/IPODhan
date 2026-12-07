import { NextResponse } from 'next/server';

// OD-172: a retired public data route answers 410 Gone, so clients and crawlers drop it
// instead of retrying, and the body names no retired figure.
export function retiredRoute(): NextResponse {
  return NextResponse.json(
    { success: false, error: { code: 'GONE', message: 'This data is no longer published.' } },
    { status: 410, headers: { 'Cache-Control': 'public, max-age=86400' } }
  );
}
