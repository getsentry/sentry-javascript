import type { StackFrame } from '@sentry/core';
import * as SentryReact from '@sentry/react';
import { JSDOM } from 'jsdom';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { nextjsClientStackFrameNormalizationIntegration } from '../src/client/clientNormalizationIntegration';

const dom = new JSDOM(undefined, { url: 'https://example.com/' });
const originalWindow = (global as { window?: unknown }).window;
Object.defineProperty(global, 'window', { value: dom.window, writable: true, configurable: true });

afterAll(() => {
  Object.defineProperty(global, 'window', { value: originalWindow, writable: true, configurable: true });
});

type Iteratee = (frame: StackFrame) => StackFrame;

function captureIteratee(options: Parameters<typeof nextjsClientStackFrameNormalizationIntegration>[0]): Iteratee {
  let iteratee: Iteratee | undefined;
  const spy = vi.spyOn(SentryReact, 'rewriteFramesIntegration').mockImplementation(rewriteFramesOptions => {
    iteratee = rewriteFramesOptions?.iteratee as Iteratee;
    return { name: 'RewriteFrames', processEvent: e => e };
  });

  nextjsClientStackFrameNormalizationIntegration(options);
  spy.mockRestore();

  if (!iteratee) {
    throw new Error('rewriteFramesIntegration was not called with an iteratee');
  }
  return iteratee;
}

describe('nextjsClientStackFrameNormalizationIntegration', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('marks Next.js internal chunks as not in_app', () => {
    const iteratee = () =>
      captureIteratee({
        rewriteFramesAssetPrefixPath: '',
        experimentalThirdPartyOriginStackFrames: false,
      });

    it.each([
      'app:///_next/static/chunks/webpack-e0a29dd514f2abf8.js',
      'app:///_next/static/chunks/webpack-e0a29dd514f2abf8.js:1',
      'app:///_next/static/chunks/webpack-e0a29dd514f2abf8.js:1:234',
      'app:///_next/static/chunks/main-app-abc123.js:10:5',
      'app:///_next/static/chunks/framework.deadbeef.js:2',
      'app:///_next/static/chunks/4bd1b696-cf72ae8a39fa05aa.js:1:2',
      'app:///_next/static/chunks/7c2b9e1f.0123456789abcdef.js:1:2',
      // The hash format of Turbopack depends on the Next.js version
      'app:///_next/static/chunks/turbopack-2ab753d394d93ebc.js',
      'app:///_next/static/chunks/turbopack-0.c0~p_64p2r..js',
      'app:///_next/static/chunks/turbopack-18_5df4vs6w4n.js:2:6628',
      'app:///_next/static/chunks/turbopack-3--52-a91yv1z.js',
      'app:///_next/static/chunks/turbopack-worker-3u9zil6-2a08n.js',
      // Set with `supportsImmutableAssets`, which is on by default on Vercel
      'app:///_next/static/immutable/chunks/turbopack-42jbqs5mov9pj.js',
      // Set when the app has a `deploymentId`, for example with Vercel's skew protection
      'app:///_next/static/chunks/turbopack-18_5df4vs6w4n.js?dpl=dpl_8Kq2',
      'app:///_next/static/chunks/webpack-e0a29dd514f2abf8.js?dpl=dpl_8Kq2:1:234',
    ])('sets in_app=false for %s', filename => {
      const frame = iteratee()({ filename });
      expect(frame.in_app).toBe(false);
    });

    it.each([
      'app:///_next/static/chunks/pages/index-deadbeef.js:1:2',
      'app:///_next/static/chunks/app/page-deadbeef.js:1:2',
      'app:///_next/static/chunks/1255-cf72ae8a39fa05aa.js:1:2',
      'app:///_next/static/chunks/8173.cf72ae8a39fa05aa.js:1:2',
      'app:///_next/static/chunks/2g3vy6uv04ma7.js',
      'app:///_next/static/chunks/18zlq-wxgoaqs.js?dpl=dpl_8Kq2',
      'app:///_next/static/immutable/chunks/0l9y9u0w0nptr.js',
      'app:///_next/static/chunks/app/turbopack-demo/page-deadbeef.js',
    ])('leaves app chunks as in_app for %s', filename => {
      const frame = iteratee()({ filename });
      expect(frame.in_app).toBeUndefined();
    });
  });

  describe('experimentalThirdPartyOriginStackFrames', () => {
    const iteratee = () =>
      captureIteratee({
        rewriteFramesAssetPrefixPath: '',
        experimentalThirdPartyOriginStackFrames: true,
        assetPrefix: 'https://cdn.example.com',
      });

    it.each([
      'https://cdn.example.com/_next/static/chunks/webpack-e0a29dd514f2abf8.js',
      'https://cdn.example.com/_next/static/chunks/webpack-e0a29dd514f2abf8.js:1',
      'https://cdn.example.com/_next/static/chunks/webpack-e0a29dd514f2abf8.js:1:234',
    ])('sets in_app=false for %s', filename => {
      const frame = iteratee()({ filename });
      expect(frame.in_app).toBe(false);
    });
  });
});
