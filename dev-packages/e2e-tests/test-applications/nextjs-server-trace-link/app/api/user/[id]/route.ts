import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { searchParams } = new URL(request.url);
  await new Promise(resolve => setTimeout(resolve, 50 + Math.round(Math.random() * 100)));
  return NextResponse.json({
    id,
    part: searchParams.get('part'),
    source: searchParams.get('source') ?? 'client',
    baggage: request.headers.get('baggage'),
  });
}
