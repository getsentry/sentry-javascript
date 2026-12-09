import { NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  // Nothing handles this rejection, so it reaches the runtime's `unhandledrejection` listeners while the request is
  // still in flight.
  void Promise.reject(new Error('node-unhandled-rejection'));

  await new Promise(resolve => setTimeout(resolve, 100));

  return NextResponse.json({ ok: true });
}
