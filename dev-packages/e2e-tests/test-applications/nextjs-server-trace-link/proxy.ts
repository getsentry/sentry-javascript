import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

export async function proxy(request: NextRequest) {
  await new Promise(resolve => setTimeout(resolve, 20));
  const response = NextResponse.next();
  response.headers.set('x-proxied-path', request.nextUrl.pathname);
  return response;
}

export const config = {
  matcher: ['/users/:path*', '/api/user/:path*'],
};
