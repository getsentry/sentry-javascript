import { encodeUTF8 } from './envelope';

/**
 * 32-bit FNV-1a over the UTF-8 bytes of `input`. Keep this algorithm stable: tunnel paths must match across SDK
 * versions and other SDKs.
 */
export function fnv1a32(input: string): string {
  let hash = 0x811c9dc5;
  for (const byte of encodeUTF8(input)) {
    // eslint-disable-next-line no-bitwise
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193);
  }

  // eslint-disable-next-line no-bitwise
  return (hash >>> 0).toString(36);
}
