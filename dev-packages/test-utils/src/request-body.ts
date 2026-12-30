import type { Request } from '@playwright/test';
import { gunzipSync } from 'node:zlib';

/**
 * Returns the body of a browser request as text, decompressed if the browser SDK gzipped it.
 */
export function getRequestBodyText(request: Request): string {
  const body = request.postDataBuffer();
  if (!body) {
    return '';
  }

  return (request.headers()['content-encoding'] === 'gzip' ? gunzipSync(body) : body).toString();
}
