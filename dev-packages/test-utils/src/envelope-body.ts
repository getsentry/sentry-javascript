import * as zlib from 'zlib';

// Node.js has zstd from 22.15 and 23.8 on, the versions the SDK sends it from.
const zstdDecompressSync = (zlib as { zstdDecompressSync?: (body: Buffer) => Buffer }).zstdDecompressSync;

/**
 * Decompresses an envelope body by its `Content-Encoding`, which the SDK sets to `gzip` or `zstd`.
 */
export function decompressEnvelopeBody(body: Buffer, contentEncoding: string | string[] | undefined): Buffer {
  if (contentEncoding === 'gzip') {
    return zlib.gunzipSync(body);
  }

  if (contentEncoding === 'zstd' && zstdDecompressSync) {
    return zstdDecompressSync(body);
  }

  return body;
}
