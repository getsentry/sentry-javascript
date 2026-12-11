import path from 'path';
import { GLOBAL_OBJ } from '@sentry/core';
import { afterEach, describe, expect, test } from 'vitest';
import { maybeParameterizeRoute } from '../../../../../src/common/utils/parameterization';
import { createRouteManifest, getClientRouteManifest } from '../../../../../src/config/manifest/createRouteManifest';

const globalWithInjectedManifest = GLOBAL_OBJ as typeof GLOBAL_OBJ & { _sentryRouteManifest?: string };

describe('route-handlers', () => {
  const manifest = createRouteManifest({ appDirPath: path.join(__dirname, 'app') });

  afterEach(() => {
    globalWithInjectedManifest._sentryRouteManifest = undefined;
  });

  test('marks route handlers in the manifest', () => {
    expect(manifest).toEqual({
      staticRoutes: [{ path: '/' }, { path: '/api/health', isRouteHandler: true }],
      dynamicRoutes: [
        {
          path: '/:slug*',
          regex: '^/(.+)$',
          paramNames: ['slug'],
          hasOptionalPrefix: false,
        },
        {
          path: '/api/users/:id',
          regex: '^/api/users/([^/]+)$',
          paramNames: ['id'],
          hasOptionalPrefix: false,
          isRouteHandler: true,
        },
      ],
    });
  });

  test('leaves route handlers out of the client manifest', () => {
    expect(getClientRouteManifest(manifest)).toEqual({
      staticRoutes: [{ path: '/' }],
      dynamicRoutes: [
        {
          path: '/:slug*',
          regex: '^/(.+)$',
          paramNames: ['slug'],
          hasOptionalPrefix: false,
        },
      ],
    });
  });

  test('matches a route handler rather than a catch-all page', () => {
    globalWithInjectedManifest._sentryRouteManifest = JSON.stringify(manifest);

    expect(maybeParameterizeRoute('/api/health')).toBe('/api/health');
    expect(maybeParameterizeRoute('/api/users/123')).toBe('/api/users/:id');
    expect(maybeParameterizeRoute('/docs/getting-started')).toBe('/:slug*');
  });
});
