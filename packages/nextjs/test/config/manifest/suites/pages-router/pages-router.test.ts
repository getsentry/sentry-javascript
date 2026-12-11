import path from 'path';
import { GLOBAL_OBJ } from '@sentry/core';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { maybeParameterizeRoute } from '../../../../../src/common/utils/parameterization';
import { createRouteManifest, getClientRouteManifest } from '../../../../../src/config/manifest/createRouteManifest';
import type { RouteManifest } from '../../../../../src/config/manifest/types';

const globalWithInjectedManifest = GLOBAL_OBJ as typeof GLOBAL_OBJ & { _sentryRouteManifest?: string };

function sortByPath(manifest: RouteManifest): RouteManifest {
  return {
    staticRoutes: [...manifest.staticRoutes].sort((a, b) => a.path.localeCompare(b.path)),
    dynamicRoutes: [...manifest.dynamicRoutes].sort((a, b) => a.path.localeCompare(b.path)),
  };
}

describe('pages-router', () => {
  const manifest = createRouteManifest({
    appDirPath: path.join(__dirname, 'app'),
    pagesDirPath: path.join(__dirname, 'pages'),
  });

  afterEach(() => {
    globalWithInjectedManifest._sentryRouteManifest = undefined;
    vi.restoreAllMocks();
  });

  test('adds the routes of the Pages Router to the manifest', () => {
    expect(sortByPath(manifest)).toEqual({
      staticRoutes: [
        { path: '/' },
        { path: '/about', isPagesRoute: true },
        { path: '/api/hello', isPagesRoute: true },
        { path: '/blog', isPagesRoute: true },
      ],
      dynamicRoutes: [
        { path: '/:username', regex: '^/([^/]+)$', paramNames: ['username'], hasOptionalPrefix: false },
        {
          path: '/blog/:slug*',
          regex: '^/blog/(.+)$',
          paramNames: ['slug'],
          hasOptionalPrefix: false,
          isPagesRoute: true,
        },
        {
          path: '/posts/:id',
          regex: '^/posts/([^/]+)$',
          paramNames: ['id'],
          hasOptionalPrefix: false,
          isPagesRoute: true,
        },
      ],
    });
  });

  test('leaves the routes of the Pages Router out of the client manifest', () => {
    expect(getClientRouteManifest(manifest)).toEqual({
      staticRoutes: [{ path: '/' }],
      dynamicRoutes: [{ path: '/:username', regex: '^/([^/]+)$', paramNames: ['username'], hasOptionalPrefix: false }],
    });
  });

  test.each([
    ['/about', '/about'],
    ['/api/hello', '/api/hello'],
    ['/blog', '/blog'],
    ['/blog/2026/hello', '/blog/:slug*'],
    ['/posts/1', '/posts/:id'],
    ['/jane', '/:username'],
  ])('resolves "%s" to "%s" with the server manifest', (pathname, expected) => {
    globalWithInjectedManifest._sentryRouteManifest = JSON.stringify(manifest);

    expect(maybeParameterizeRoute(pathname)).toBe(expected);
  });

  test('prefixes the routes of the Pages Router with the base path', () => {
    const manifestWithBasePath = createRouteManifest({
      pagesDirPath: path.join(__dirname, 'pages'),
      basePath: '/docs',
    });

    expect(manifestWithBasePath.staticRoutes.map(route => route.path).sort()).toEqual([
      '/docs/about',
      '/docs/api/hello',
      '/docs/blog',
    ]);
  });

  test('uses the longest matching page extension', () => {
    const customManifest = createRouteManifest({
      pagesDirPath: path.join(__dirname, 'custom-extension-pages'),
      pageExtensions: ['tsx', 'page.tsx'],
    });

    expect(customManifest.staticRoutes.map(route => route.path).sort()).toEqual(['/about', '/utils']);
  });

  test('finds the app and pages directories in the project root', () => {
    vi.spyOn(process, 'cwd').mockReturnValue(__dirname);

    expect(sortByPath(createRouteManifest())).toEqual(sortByPath(manifest));
  });

  test('looks up the app and pages directories on their own', () => {
    vi.spyOn(process, 'cwd').mockReturnValue(path.join(__dirname, 'mixed-dir-project'));

    expect(sortByPath(createRouteManifest())).toEqual({
      staticRoutes: [{ path: '/' }, { path: '/about', isPagesRoute: true }],
      dynamicRoutes: [{ path: '/:username', regex: '^/([^/]+)$', paramNames: ['username'], hasOptionalPrefix: false }],
    });
  });

  test('finds the app and pages directories in `src` when the project root has neither', () => {
    vi.spyOn(process, 'cwd').mockReturnValue(path.join(__dirname, 'src-dir-project'));

    expect(sortByPath(createRouteManifest())).toEqual({
      staticRoutes: [{ path: '/' }, { path: '/about', isPagesRoute: true }, { path: '/api/hello', isPagesRoute: true }],
      dynamicRoutes: [{ path: '/:username', regex: '^/([^/]+)$', paramNames: ['username'], hasOptionalPrefix: false }],
    });
  });
});
