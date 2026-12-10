import { GLOBAL_OBJ } from '@sentry/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { maybeParameterizeRoute, stripBasePath } from '../../src/common/utils/parameterization';
import type { RouteManifest } from '../../src/config/manifest/types';

const globalWithInjectedManifest = GLOBAL_OBJ as typeof GLOBAL_OBJ & {
  _sentryRouteManifest: string | undefined;
  _sentryBasePath?: string;
};

describe('maybeParameterizeRoute', () => {
  const originalManifest = globalWithInjectedManifest._sentryRouteManifest;

  afterEach(() => {
    globalWithInjectedManifest._sentryRouteManifest = originalManifest;
  });

  describe('when no manifest is available', () => {
    it('should return undefined', () => {
      globalWithInjectedManifest._sentryRouteManifest = undefined;

      expect(maybeParameterizeRoute('/users/123')).toBeUndefined();
      expect(maybeParameterizeRoute('/posts/456/comments')).toBeUndefined();
      expect(maybeParameterizeRoute('/')).toBeUndefined();
    });
  });

  it('evicts the oldest cached path once the cache holds 1000 paths', () => {
    const manifest: RouteManifest = {
      staticRoutes: [],
      dynamicRoutes: [{ path: '/cache/:id', regex: '^/cache/([^/]+)$', paramNames: ['id'] }],
    };
    globalWithInjectedManifest._sentryRouteManifest = JSON.stringify(manifest);

    for (let i = 0; i <= 1000; i++) {
      maybeParameterizeRoute(`/cache/${i}`);
    }

    const regexTestSpy = vi.spyOn(RegExp.prototype, 'test');
    try {
      expect(maybeParameterizeRoute('/cache/1')).toBe('/cache/:id');
      expect(regexTestSpy).not.toHaveBeenCalled();

      expect(maybeParameterizeRoute('/cache/0')).toBe('/cache/:id');
      expect(regexTestSpy).toHaveBeenCalled();
    } finally {
      regexTestSpy.mockRestore();
    }
  });

  describe('when manifest has static routes', () => {
    it('returns the route itself for static routes', () => {
      const manifest: RouteManifest = {
        staticRoutes: [{ path: '/' }, { path: '/some/nested' }, { path: '/user' }, { path: '/users' }],
        dynamicRoutes: [],
      };
      globalWithInjectedManifest._sentryRouteManifest = JSON.stringify(manifest);

      expect(maybeParameterizeRoute('/')).toBe('/');
      expect(maybeParameterizeRoute('/some/nested')).toBe('/some/nested');
      expect(maybeParameterizeRoute('/user')).toBe('/user');
      expect(maybeParameterizeRoute('/users')).toBe('/users');
    });
  });

  describe('when manifest has dynamic routes', () => {
    it('should return parameterized routes for matching dynamic routes', () => {
      const manifest: RouteManifest = {
        staticRoutes: [{ path: '/' }, { path: '/dynamic/static' }, { path: '/static/nested' }],
        dynamicRoutes: [
          {
            path: '/dynamic/:id',
            regex: '^/dynamic/([^/]+)$',
            paramNames: ['id'],
          },
          {
            path: '/users/:id',
            regex: '^/users/([^/]+)$',
            paramNames: ['id'],
          },
          {
            path: '/users/:id/posts/:postId',
            regex: '^/users/([^/]+)/posts/([^/]+)$',
            paramNames: ['id', 'postId'],
          },
          {
            path: '/users/:id/settings',
            regex: '^/users/([^/]+)/settings$',
            paramNames: ['id'],
          },
        ],
      };
      globalWithInjectedManifest._sentryRouteManifest = JSON.stringify(manifest);

      expect(maybeParameterizeRoute('/dynamic/123')).toBe('/dynamic/:id');
      expect(maybeParameterizeRoute('/dynamic/abc')).toBe('/dynamic/:id');
      expect(maybeParameterizeRoute('/users/123')).toBe('/users/:id');
      expect(maybeParameterizeRoute('/users/john-doe')).toBe('/users/:id');
      expect(maybeParameterizeRoute('/users/123/posts/456')).toBe('/users/:id/posts/:postId');
      expect(maybeParameterizeRoute('/users/john/posts/my-post')).toBe('/users/:id/posts/:postId');
      expect(maybeParameterizeRoute('/users/123/settings')).toBe('/users/:id/settings');
      expect(maybeParameterizeRoute('/users/john-doe/settings')).toBe('/users/:id/settings');
    });

    it('returns the route itself for static routes even when dynamic routes exist', () => {
      const manifest: RouteManifest = {
        staticRoutes: [{ path: '/' }, { path: '/dynamic/static' }, { path: '/static/nested' }],
        dynamicRoutes: [
          {
            path: '/dynamic/:id',
            regex: '^/dynamic/([^/]+)$',
            paramNames: ['id'],
          },
        ],
      };
      globalWithInjectedManifest._sentryRouteManifest = JSON.stringify(manifest);

      expect(maybeParameterizeRoute('/')).toBe('/');
      expect(maybeParameterizeRoute('/dynamic/static')).toBe('/dynamic/static');
      expect(maybeParameterizeRoute('/static/nested')).toBe('/static/nested');
    });

    it('should handle catchall routes', () => {
      const manifest: RouteManifest = {
        staticRoutes: [{ path: '/' }],
        dynamicRoutes: [
          {
            path: '/catchall/:path*?',
            regex: '^/catchall(?:/(.*))?$',
            paramNames: ['path'],
          },
        ],
      };
      globalWithInjectedManifest._sentryRouteManifest = JSON.stringify(manifest);

      expect(maybeParameterizeRoute('/catchall/123')).toBe('/catchall/:path*?');
      expect(maybeParameterizeRoute('/catchall/abc')).toBe('/catchall/:path*?');
      expect(maybeParameterizeRoute('/catchall/123/456')).toBe('/catchall/:path*?');
      expect(maybeParameterizeRoute('/catchall/123/abc/789')).toBe('/catchall/:path*?');
      expect(maybeParameterizeRoute('/catchall/')).toBe('/catchall/:path*?');
      expect(maybeParameterizeRoute('/catchall')).toBe('/catchall/:path*?');
    });

    it('should handle route groups when included', () => {
      const manifest: RouteManifest = {
        staticRoutes: [
          { path: '/' },
          { path: '/(auth)/login' },
          { path: '/(auth)/signup' },
          { path: '/(dashboard)/dashboard' },
          { path: '/(dashboard)/settings/profile' },
          { path: '/(marketing)/public/about' },
        ],
        dynamicRoutes: [
          {
            path: '/(dashboard)/dashboard/:id',
            regex: '^/\\(dashboard\\)/dashboard/([^/]+)$',
            paramNames: ['id'],
          },
        ],
      };
      globalWithInjectedManifest._sentryRouteManifest = JSON.stringify(manifest);

      expect(maybeParameterizeRoute('/(auth)/login')).toBe('/(auth)/login');
      expect(maybeParameterizeRoute('/(auth)/signup')).toBe('/(auth)/signup');
      expect(maybeParameterizeRoute('/(dashboard)/dashboard')).toBe('/(dashboard)/dashboard');
      expect(maybeParameterizeRoute('/(dashboard)/settings/profile')).toBe('/(dashboard)/settings/profile');
      expect(maybeParameterizeRoute('/(marketing)/public/about')).toBe('/(marketing)/public/about');
      expect(maybeParameterizeRoute('/(dashboard)/dashboard/123')).toBe('/(dashboard)/dashboard/:id');
    });

    it('should handle route groups when stripped (default behavior)', () => {
      const manifest: RouteManifest = {
        staticRoutes: [
          { path: '/' },
          { path: '/login' },
          { path: '/signup' },
          { path: '/dashboard' },
          { path: '/settings/profile' },
          { path: '/public/about' },
        ],
        dynamicRoutes: [
          {
            path: '/dashboard/:id',
            regex: '^/dashboard/([^/]+)$',
            paramNames: ['id'],
          },
        ],
      };
      globalWithInjectedManifest._sentryRouteManifest = JSON.stringify(manifest);

      expect(maybeParameterizeRoute('/login')).toBe('/login');
      expect(maybeParameterizeRoute('/signup')).toBe('/signup');
      expect(maybeParameterizeRoute('/dashboard')).toBe('/dashboard');
      expect(maybeParameterizeRoute('/settings/profile')).toBe('/settings/profile');
      expect(maybeParameterizeRoute('/public/about')).toBe('/public/about');
      expect(maybeParameterizeRoute('/dashboard/123')).toBe('/dashboard/:id');
    });

    it('should handle routes with special characters', () => {
      const manifest: RouteManifest = {
        staticRoutes: [],
        dynamicRoutes: [
          {
            path: '/users/:id/settings',
            regex: '^/users/([^/]+)/settings$',
            paramNames: ['id'],
          },
        ],
      };
      globalWithInjectedManifest._sentryRouteManifest = JSON.stringify(manifest);

      expect(maybeParameterizeRoute('/users/user-with-dashes/settings')).toBe('/users/:id/settings');
      expect(maybeParameterizeRoute('/users/user_with_underscores/settings')).toBe('/users/:id/settings');
      expect(maybeParameterizeRoute('/users/123/settings')).toBe('/users/:id/settings');
    });

    it('should return the first matching dynamic route', () => {
      const manifest: RouteManifest = {
        staticRoutes: [],
        dynamicRoutes: [
          {
            path: '/:slug',
            regex: '^/([^/]+)$',
            paramNames: ['slug'],
          },
          {
            path: '/users/:id',
            regex: '^/users/([^/]+)$',
            paramNames: ['id'],
          },
        ],
      };
      globalWithInjectedManifest._sentryRouteManifest = JSON.stringify(manifest);

      expect(maybeParameterizeRoute('/users/123')).toBe('/users/:id');
      expect(maybeParameterizeRoute('/about')).toBe('/:slug');
    });

    it('should return undefined for dynamic routes without regex', () => {
      const manifest: RouteManifest = {
        staticRoutes: [],
        dynamicRoutes: [
          {
            path: '/users/:id',
            paramNames: ['id'],
          },
        ],
      };
      globalWithInjectedManifest._sentryRouteManifest = JSON.stringify(manifest);

      expect(maybeParameterizeRoute('/users/123')).toBeUndefined();
    });

    it('should handle invalid regex patterns gracefully', () => {
      const manifest: RouteManifest = {
        staticRoutes: [],
        dynamicRoutes: [
          {
            path: '/users/:id',
            regex: '[invalid-regex',
            paramNames: ['id'],
          },
        ],
      };
      globalWithInjectedManifest._sentryRouteManifest = JSON.stringify(manifest);

      expect(maybeParameterizeRoute('/users/123')).toBeUndefined();
    });
  });

  describe('when route does not match any pattern', () => {
    it('should return undefined for unknown routes', () => {
      const manifest: RouteManifest = {
        staticRoutes: [{ path: '/about' }],
        dynamicRoutes: [
          {
            path: '/users/:id',
            regex: '^/users/([^/]+)$',
            paramNames: ['id'],
          },
        ],
      };
      globalWithInjectedManifest._sentryRouteManifest = JSON.stringify(manifest);

      expect(maybeParameterizeRoute('/unknown')).toBeUndefined();
      expect(maybeParameterizeRoute('/posts/123')).toBeUndefined();
      expect(maybeParameterizeRoute('/users/123/extra')).toBeUndefined();
    });
  });

  describe('edge cases', () => {
    it('should handle empty route', () => {
      const manifest: RouteManifest = {
        staticRoutes: [],
        dynamicRoutes: [],
      };
      globalWithInjectedManifest._sentryRouteManifest = JSON.stringify(manifest);

      expect(maybeParameterizeRoute('')).toBeUndefined();
    });

    it('should handle root route', () => {
      const manifest: RouteManifest = {
        staticRoutes: [{ path: '/' }],
        dynamicRoutes: [],
      };
      globalWithInjectedManifest._sentryRouteManifest = JSON.stringify(manifest);

      expect(maybeParameterizeRoute('/')).toBe('/');
    });

    it('should handle complex nested dynamic routes', () => {
      const manifest: RouteManifest = {
        staticRoutes: [],
        dynamicRoutes: [
          {
            path: '/api/v1/users/:id/posts/:postId/comments/:commentId',
            regex: '^/api/v1/users/([^/]+)/posts/([^/]+)/comments/([^/]+)$',
            paramNames: ['id', 'postId', 'commentId'],
          },
        ],
      };
      globalWithInjectedManifest._sentryRouteManifest = JSON.stringify(manifest);

      expect(maybeParameterizeRoute('/api/v1/users/123/posts/456/comments/789')).toBe(
        '/api/v1/users/:id/posts/:postId/comments/:commentId',
      );
    });
  });

  describe('realistic Next.js App Router patterns', () => {
    it.each([
      ['/', '/'],
      ['/some/nested', '/some/nested'],
      ['/user', '/user'],
      ['/users', '/users'],
      ['/dynamic/static', '/dynamic/static'],
      ['/static/nested', '/static/nested'],
      ['/login', '/login'],
      ['/signup', '/signup'],
      ['/dashboard', '/dashboard'],
      ['/settings/profile', '/settings/profile'],
      ['/public/about', '/public/about'],

      ['/dynamic/123', '/dynamic/:id'],
      ['/dynamic/abc', '/dynamic/:id'],
      ['/users/123', '/users/:id'],
      ['/users/john-doe', '/users/:id'],
      ['/users/123/posts/456', '/users/:id/posts/:postId'],
      ['/users/john/posts/my-post', '/users/:id/posts/:postId'],
      ['/users/123/settings', '/users/:id/settings'],
      ['/users/user-with-dashes/settings', '/users/:id/settings'],
      ['/dashboard/123', '/dashboard/:id'],

      ['/catchall/123', '/catchall/:path*?'],
      ['/catchall/abc', '/catchall/:path*?'],
      ['/catchall/123/456', '/catchall/:path*?'],
      ['/catchall/123/abc/789', '/catchall/:path*?'],
      ['/catchall/', '/catchall/:path*?'],
      ['/catchall', '/catchall/:path*?'],

      ['/unknown-route', undefined],
      ['/api/unknown', undefined],
      ['/posts/123', undefined],
    ])('should handle route "%s" and return %s', (inputRoute, expectedRoute) => {
      const manifest: RouteManifest = {
        staticRoutes: [
          { path: '/' },
          { path: '/some/nested' },
          { path: '/user' },
          { path: '/users' },
          { path: '/dynamic/static' },
          { path: '/static/nested' },
          { path: '/login' },
          { path: '/signup' },
          { path: '/dashboard' },
          { path: '/settings/profile' },
          { path: '/public/about' },
        ],
        dynamicRoutes: [
          {
            path: '/dynamic/:id',
            regex: '^/dynamic/([^/]+)$',
            paramNames: ['id'],
          },
          {
            path: '/users/:id',
            regex: '^/users/([^/]+)$',
            paramNames: ['id'],
          },
          {
            path: '/users/:id/posts/:postId',
            regex: '^/users/([^/]+)/posts/([^/]+)$',
            paramNames: ['id', 'postId'],
          },
          {
            path: '/users/:id/settings',
            regex: '^/users/([^/]+)/settings$',
            paramNames: ['id'],
          },
          {
            path: '/dashboard/:id',
            regex: '^/dashboard/([^/]+)$',
            paramNames: ['id'],
          },
          {
            path: '/catchall/:path*?',
            regex: '^/catchall(?:/(.*))?$',
            paramNames: ['path'],
          },
        ],
      };
      globalWithInjectedManifest._sentryRouteManifest = JSON.stringify(manifest);

      if (expectedRoute === undefined) {
        expect(maybeParameterizeRoute(inputRoute)).toBeUndefined();
      } else {
        expect(maybeParameterizeRoute(inputRoute)).toBe(expectedRoute);
      }
    });
  });

  describe('route specificity and precedence', () => {
    it('should prefer more specific routes over catch-all routes', () => {
      const manifest: RouteManifest = {
        staticRoutes: [],
        dynamicRoutes: [
          {
            path: '/:parameter',
            regex: '^/([^/]+)$',
            paramNames: ['parameter'],
          },
          {
            path: '/:parameters*',
            regex: '^/(.+)$',
            paramNames: ['parameters'],
          },
        ],
      };
      globalWithInjectedManifest._sentryRouteManifest = JSON.stringify(manifest);

      // Single segment should match the specific route, not the catch-all
      expect(maybeParameterizeRoute('/123')).toBe('/:parameter');
      expect(maybeParameterizeRoute('/abc')).toBe('/:parameter');
      expect(maybeParameterizeRoute('/user-id')).toBe('/:parameter');

      // Multiple segments should match the catch-all
      expect(maybeParameterizeRoute('/123/456')).toBe('/:parameters*');
      expect(maybeParameterizeRoute('/users/123/posts')).toBe('/:parameters*');
    });

    it('should prefer regular dynamic routes over optional catch-all routes', () => {
      const manifest: RouteManifest = {
        staticRoutes: [],
        dynamicRoutes: [
          {
            path: '/:parameter',
            regex: '^/([^/]+)$',
            paramNames: ['parameter'],
          },
          {
            path: '/:parameters*?',
            regex: '^(?:/(.*))?$',
            paramNames: ['parameters'],
          },
        ],
      };
      globalWithInjectedManifest._sentryRouteManifest = JSON.stringify(manifest);

      // Single segment should match the specific route, not the optional catch-all
      expect(maybeParameterizeRoute('/123')).toBe('/:parameter');
      expect(maybeParameterizeRoute('/test')).toBe('/:parameter');
    });

    it('should handle multiple levels of specificity correctly', () => {
      const manifest: RouteManifest = {
        staticRoutes: [{ path: '/static' }],
        dynamicRoutes: [
          {
            path: '/:param',
            regex: '^/([^/]+)$',
            paramNames: ['param'],
          },
          {
            path: '/:catch*',
            regex: '^/(.+)$',
            paramNames: ['catch'],
          },
          {
            path: '/:optional*?',
            regex: '^(?:/(.*))?$',
            paramNames: ['optional'],
          },
        ],
      };
      globalWithInjectedManifest._sentryRouteManifest = JSON.stringify(manifest);

      // Static route should take precedence over the catch-alls
      expect(maybeParameterizeRoute('/static')).toBe('/static');

      // Single segment should match regular dynamic route
      expect(maybeParameterizeRoute('/dynamic')).toBe('/:param');

      // Multiple segments should match required catch-all over optional catch-all
      expect(maybeParameterizeRoute('/path/to/resource')).toBe('/:catch*');
    });

    it('should handle real-world Next.js app directory structure', () => {
      const manifest: RouteManifest = {
        staticRoutes: [{ path: '/' }, { path: '/about' }, { path: '/contact' }],
        dynamicRoutes: [
          {
            path: '/blog/:slug',
            regex: '^/blog/([^/]+)$',
            paramNames: ['slug'],
          },
          {
            path: '/users/:id',
            regex: '^/users/([^/]+)$',
            paramNames: ['id'],
          },
          {
            path: '/users/:id/posts/:postId',
            regex: '^/users/([^/]+)/posts/([^/]+)$',
            paramNames: ['id', 'postId'],
          },
          {
            path: '/:segments*',
            regex: '^/(.+)$',
            paramNames: ['segments'],
          },
          {
            path: '/:catch*?',
            regex: '^(?:/(.*))?$',
            paramNames: ['catch'],
          },
        ],
      };
      globalWithInjectedManifest._sentryRouteManifest = JSON.stringify(manifest);

      // Static routes should resolve to themselves rather than falling through to a catch-all
      expect(maybeParameterizeRoute('/')).toBe('/');
      expect(maybeParameterizeRoute('/about')).toBe('/about');
      expect(maybeParameterizeRoute('/contact')).toBe('/contact');

      // Specific dynamic routes should take precedence over catch-all
      expect(maybeParameterizeRoute('/blog/my-post')).toBe('/blog/:slug');
      expect(maybeParameterizeRoute('/users/123')).toBe('/users/:id');
      expect(maybeParameterizeRoute('/users/john/posts/456')).toBe('/users/:id/posts/:postId');

      // Unmatched multi-segment paths should match required catch-all
      expect(maybeParameterizeRoute('/api/v1/data')).toBe('/:segments*');
      expect(maybeParameterizeRoute('/some/deep/nested/path')).toBe('/:segments*');
    });

    it('should prefer routes with more static segments', () => {
      const manifest: RouteManifest = {
        staticRoutes: [],
        dynamicRoutes: [
          {
            path: '/api/users/:id',
            regex: '^/api/users/([^/]+)$',
            paramNames: ['id'],
          },
          {
            path: '/api/:resource/:id',
            regex: '^/api/([^/]+)/([^/]+)$',
            paramNames: ['resource', 'id'],
          },
          {
            path: '/:segments*',
            regex: '^/(.+)$',
            paramNames: ['segments'],
          },
        ],
      };
      globalWithInjectedManifest._sentryRouteManifest = JSON.stringify(manifest);

      // More specific route with static segments should win
      expect(maybeParameterizeRoute('/api/users/123')).toBe('/api/users/:id');

      // Less specific but still targeted route should win over catch-all
      expect(maybeParameterizeRoute('/api/posts/456')).toBe('/api/:resource/:id');

      // Unmatched patterns should fall back to catch-all
      expect(maybeParameterizeRoute('/some/other/path')).toBe('/:segments*');
    });

    it('should handle complex nested catch-all scenarios', () => {
      const manifest: RouteManifest = {
        staticRoutes: [],
        dynamicRoutes: [
          {
            path: '/docs/:slug',
            regex: '^/docs/([^/]+)$',
            paramNames: ['slug'],
          },
          {
            path: '/docs/:sections*',
            regex: '^/docs/(.+)$',
            paramNames: ['sections'],
          },
          {
            path: '/files/:path*?',
            regex: '^/files(?:/(.*))?$',
            paramNames: ['path'],
          },
        ],
      };
      globalWithInjectedManifest._sentryRouteManifest = JSON.stringify(manifest);

      // Single segment should match specific route
      expect(maybeParameterizeRoute('/docs/introduction')).toBe('/docs/:slug');

      // Multiple segments should match catch-all
      expect(maybeParameterizeRoute('/docs/api/reference')).toBe('/docs/:sections*');
      expect(maybeParameterizeRoute('/docs/guide/getting-started/installation')).toBe('/docs/:sections*');

      // Optional catch-all should match both empty and filled cases
      expect(maybeParameterizeRoute('/files')).toBe('/files/:path*?');
      expect(maybeParameterizeRoute('/files/documents')).toBe('/files/:path*?');
      expect(maybeParameterizeRoute('/files/images/avatar.png')).toBe('/files/:path*?');
    });

    it('should correctly order routes by specificity score', () => {
      const manifest: RouteManifest = {
        staticRoutes: [],
        dynamicRoutes: [
          // These routes are intentionally in non-specificity order
          {
            path: '/:optional*?', // Specificity: 1000 (least specific)
            regex: '^(?:/(.*))?$',
            paramNames: ['optional'],
          },
          {
            path: '/:catchall*', // Specificity: 100
            regex: '^/(.+)$',
            paramNames: ['catchall'],
          },
          {
            path: '/api/:endpoint/:id', // Specificity: 20 (2 dynamic segments)
            regex: '^/api/([^/]+)/([^/]+)$',
            paramNames: ['endpoint', 'id'],
          },
          {
            path: '/users/:id', // Specificity: 10 (1 dynamic segment)
            regex: '^/users/([^/]+)$',
            paramNames: ['id'],
          },
          {
            path: '/api/users/:id', // Specificity: 10 (1 dynamic segment)
            regex: '^/api/users/([^/]+)$',
            paramNames: ['id'],
          },
        ],
      };
      globalWithInjectedManifest._sentryRouteManifest = JSON.stringify(manifest);

      // Most specific route should win despite order in manifest
      expect(maybeParameterizeRoute('/users/123')).toBe('/users/:id');
      expect(maybeParameterizeRoute('/api/users/456')).toBe('/api/users/:id');

      // More general dynamic route should win over catch-all
      expect(maybeParameterizeRoute('/api/posts/789')).toBe('/api/:endpoint/:id');

      // Catch-all should be used when no more specific routes match
      expect(maybeParameterizeRoute('/some/random/path')).toBe('/:catchall*');
    });

    it('should prefer a longer route over a shorter catch-all that also matches', () => {
      const manifest: RouteManifest = {
        staticRoutes: [],
        dynamicRoutes: [
          {
            path: '/:locale/:notFound*',
            regex: '^/([^/]+)/(.+)$',
            paramNames: ['locale', 'notFound'],
          },
          {
            path: '/:locale/guides/:category/:rest*',
            regex: '^/([^/]+)/guides/([^/]+)/(.+)$',
            paramNames: ['locale', 'category', 'rest'],
          },
        ],
      };
      globalWithInjectedManifest._sentryRouteManifest = JSON.stringify(manifest);

      expect(maybeParameterizeRoute('/fr/guides/renting/foo')).toBe('/:locale/guides/:category/:rest*');

      // The catch-all still wins where nothing narrower matches
      expect(maybeParameterizeRoute('/fr/anything/else')).toBe('/:locale/:notFound*');
    });

    it('should prefer a route that ends over one that continues into a catch-all', () => {
      const manifest: RouteManifest = {
        staticRoutes: [],
        dynamicRoutes: [
          {
            path: '/:locale/:notFound*',
            regex: '^/([^/]+)/(.+)$',
            paramNames: ['locale', 'notFound'],
            hasOptionalPrefix: true,
          },
          {
            path: '/:locale',
            regex: '^/([^/]+)$',
            paramNames: ['locale'],
            hasOptionalPrefix: true,
          },
        ],
      };
      globalWithInjectedManifest._sentryRouteManifest = JSON.stringify(manifest);

      // '/fr' matches '/:locale' directly, and '/:locale/:notFound*' only via the optional prefix
      expect(maybeParameterizeRoute('/fr')).toBe('/:locale');
      expect(maybeParameterizeRoute('/')).toBe('/:locale');
    });
  });

  describe('i18n routing with optional prefix', () => {
    it('should match routes with optional locale prefix for default locale paths', () => {
      const manifest: RouteManifest = {
        staticRoutes: [{ path: '/' }],
        dynamicRoutes: [
          {
            path: '/:locale',
            regex: '^/([^/]+)$',
            paramNames: ['locale'],
            hasOptionalPrefix: true,
          },
          {
            path: '/:locale/foo',
            regex: '^/([^/]+)/foo$',
            paramNames: ['locale'],
            hasOptionalPrefix: true,
          },
          {
            path: '/:locale/bar',
            regex: '^/([^/]+)/bar$',
            paramNames: ['locale'],
            hasOptionalPrefix: true,
          },
          {
            path: '/:locale/products',
            regex: '^/([^/]+)/products$',
            paramNames: ['locale'],
            hasOptionalPrefix: true,
          },
        ],
      };
      globalWithInjectedManifest._sentryRouteManifest = JSON.stringify(manifest);

      // Default locale paths (without prefix) should match parameterized routes
      expect(maybeParameterizeRoute('/foo')).toBe('/:locale/foo');
      expect(maybeParameterizeRoute('/bar')).toBe('/:locale/bar');
      expect(maybeParameterizeRoute('/products')).toBe('/:locale/products');

      // Non-default locale paths (with prefix) should also match
      expect(maybeParameterizeRoute('/ar/foo')).toBe('/:locale/foo');
      expect(maybeParameterizeRoute('/ar/bar')).toBe('/:locale/bar');
      expect(maybeParameterizeRoute('/ar/products')).toBe('/:locale/products');
      expect(maybeParameterizeRoute('/en/foo')).toBe('/:locale/foo');
      expect(maybeParameterizeRoute('/fr/products')).toBe('/:locale/products');
    });

    it('should handle nested routes with optional locale prefix', () => {
      const manifest: RouteManifest = {
        staticRoutes: [],
        dynamicRoutes: [
          {
            path: '/:locale/foo/:id',
            regex: '^/([^/]+)/foo/([^/]+)$',
            paramNames: ['locale', 'id'],
            hasOptionalPrefix: true,
          },
          {
            path: '/:locale/products/:productId',
            regex: '^/([^/]+)/products/([^/]+)$',
            paramNames: ['locale', 'productId'],
            hasOptionalPrefix: true,
          },
        ],
      };
      globalWithInjectedManifest._sentryRouteManifest = JSON.stringify(manifest);

      // Default locale (no prefix)
      expect(maybeParameterizeRoute('/foo/123')).toBe('/:locale/foo/:id');
      expect(maybeParameterizeRoute('/products/abc')).toBe('/:locale/products/:productId');

      // Non-default locale (with prefix)
      expect(maybeParameterizeRoute('/ar/foo/123')).toBe('/:locale/foo/:id');
      expect(maybeParameterizeRoute('/ar/products/abc')).toBe('/:locale/products/:productId');
      expect(maybeParameterizeRoute('/en/foo/456')).toBe('/:locale/foo/:id');
    });

    it('should prioritize direct matches over optional prefix matches', () => {
      const manifest: RouteManifest = {
        staticRoutes: [],
        dynamicRoutes: [
          {
            path: '/foo/:id',
            regex: '^/foo/([^/]+)$',
            paramNames: ['id'],
          },
          {
            path: '/:locale/foo',
            regex: '^/([^/]+)/foo$',
            paramNames: ['locale'],
            hasOptionalPrefix: true,
          },
        ],
      };
      globalWithInjectedManifest._sentryRouteManifest = JSON.stringify(manifest);

      // Direct match should win
      expect(maybeParameterizeRoute('/foo/123')).toBe('/foo/:id');

      // Optional prefix match when direct match isn't available
      expect(maybeParameterizeRoute('/foo')).toBe('/:locale/foo');
      expect(maybeParameterizeRoute('/ar/foo')).toBe('/:locale/foo');
    });

    it('should handle lang and language parameters as optional prefixes', () => {
      const manifestWithLang: RouteManifest = {
        staticRoutes: [],
        dynamicRoutes: [
          {
            path: '/:lang/page',
            regex: '^/([^/]+)/page$',
            paramNames: ['lang'],
            hasOptionalPrefix: true,
          },
        ],
      };
      globalWithInjectedManifest._sentryRouteManifest = JSON.stringify(manifestWithLang);
      expect(maybeParameterizeRoute('/page')).toBe('/:lang/page');
      expect(maybeParameterizeRoute('/en/page')).toBe('/:lang/page');

      const manifestWithLanguage: RouteManifest = {
        staticRoutes: [],
        dynamicRoutes: [
          {
            path: '/:language/page',
            regex: '^/([^/]+)/page$',
            paramNames: ['language'],
            hasOptionalPrefix: true,
          },
        ],
      };
      globalWithInjectedManifest._sentryRouteManifest = JSON.stringify(manifestWithLanguage);
      expect(maybeParameterizeRoute('/page')).toBe('/:language/page');
      expect(maybeParameterizeRoute('/en/page')).toBe('/:language/page');
    });

    it('should not apply optional prefix logic to non-i18n dynamic segments', () => {
      const manifest: RouteManifest = {
        staticRoutes: [],
        dynamicRoutes: [
          {
            path: '/:userId/profile',
            regex: '^/([^/]+)/profile$',
            paramNames: ['userId'],
            hasOptionalPrefix: false,
          },
        ],
      };
      globalWithInjectedManifest._sentryRouteManifest = JSON.stringify(manifest);

      // Should not match without the userId segment
      expect(maybeParameterizeRoute('/profile')).toBeUndefined();

      // Should match with the userId segment
      expect(maybeParameterizeRoute('/123/profile')).toBe('/:userId/profile');
    });

    it('should handle real-world next-intl scenario', () => {
      const manifest: RouteManifest = {
        staticRoutes: [{ path: '/' }],
        dynamicRoutes: [
          {
            path: '/:locale',
            regex: '^/([^/]+)$',
            paramNames: ['locale'],
            hasOptionalPrefix: true,
          },
          {
            path: '/:locale/hola',
            regex: '^/([^/]+)/hola$',
            paramNames: ['locale'],
            hasOptionalPrefix: true,
          },
          {
            path: '/:locale/products',
            regex: '^/([^/]+)/products$',
            paramNames: ['locale'],
            hasOptionalPrefix: true,
          },
        ],
      };
      globalWithInjectedManifest._sentryRouteManifest = JSON.stringify(manifest);

      // Root is a static route, so it wins over the locale-prefixed patterns
      expect(maybeParameterizeRoute('/')).toBe('/');

      // Default locale (English, no prefix) - this was the bug
      expect(maybeParameterizeRoute('/hola')).toBe('/:locale/hola');
      expect(maybeParameterizeRoute('/products')).toBe('/:locale/products');

      // Non-default locale (Arabic, with prefix)
      expect(maybeParameterizeRoute('/ar')).toBe('/:locale');
      expect(maybeParameterizeRoute('/ar/hola')).toBe('/:locale/hola');
      expect(maybeParameterizeRoute('/ar/products')).toBe('/:locale/products');

      // Other locales
      expect(maybeParameterizeRoute('/en/hola')).toBe('/:locale/hola');
      expect(maybeParameterizeRoute('/fr/products')).toBe('/:locale/products');
    });

    it('should prefer more specific routes over optional prefix matches', () => {
      const manifest: RouteManifest = {
        staticRoutes: [],
        dynamicRoutes: [
          {
            path: '/:locale',
            regex: '^/([^/]+)$',
            paramNames: ['locale'],
            hasOptionalPrefix: true,
          },
          {
            path: '/:locale/foo/:id',
            regex: '^/([^/]+)/foo/([^/]+)$',
            paramNames: ['locale', 'id'],
            hasOptionalPrefix: true,
          },
          {
            path: '/:locale/foo',
            regex: '^/([^/]+)/foo$',
            paramNames: ['locale'],
            hasOptionalPrefix: true,
          },
        ],
      };
      globalWithInjectedManifest._sentryRouteManifest = JSON.stringify(manifest);

      // More specific route should win (specificity score)
      expect(maybeParameterizeRoute('/foo/123')).toBe('/:locale/foo/:id');
      expect(maybeParameterizeRoute('/foo')).toBe('/:locale/foo');
      expect(maybeParameterizeRoute('/about')).toBe('/:locale');
    });

    it('should handle deeply nested i18n routes', () => {
      const manifest: RouteManifest = {
        staticRoutes: [],
        dynamicRoutes: [
          {
            path: '/:locale/users/:userId/posts/:postId/comments/:commentId',
            regex: '^/([^/]+)/users/([^/]+)/posts/([^/]+)/comments/([^/]+)$',
            paramNames: ['locale', 'userId', 'postId', 'commentId'],
            hasOptionalPrefix: true,
          },
        ],
      };
      globalWithInjectedManifest._sentryRouteManifest = JSON.stringify(manifest);

      // Without locale prefix (default locale)
      expect(maybeParameterizeRoute('/users/123/posts/456/comments/789')).toBe(
        '/:locale/users/:userId/posts/:postId/comments/:commentId',
      );

      // With locale prefix
      expect(maybeParameterizeRoute('/ar/users/123/posts/456/comments/789')).toBe(
        '/:locale/users/:userId/posts/:postId/comments/:commentId',
      );
    });

    it('should handle root path with optional locale prefix', () => {
      const manifest: RouteManifest = {
        staticRoutes: [],
        dynamicRoutes: [
          {
            path: '/:locale',
            regex: '^/([^/]+)$',
            paramNames: ['locale'],
            hasOptionalPrefix: true,
          },
          {
            path: '/:locale/about',
            regex: '^/([^/]+)/about$',
            paramNames: ['locale'],
            hasOptionalPrefix: true,
          },
        ],
      };
      globalWithInjectedManifest._sentryRouteManifest = JSON.stringify(manifest);

      // Root path without locale prefix (default locale)
      expect(maybeParameterizeRoute('/')).toBe('/:locale');

      // Root path with locale prefix
      expect(maybeParameterizeRoute('/en')).toBe('/:locale');
      expect(maybeParameterizeRoute('/ar')).toBe('/:locale');

      // Nested routes still work
      expect(maybeParameterizeRoute('/about')).toBe('/:locale/about');
      expect(maybeParameterizeRoute('/fr/about')).toBe('/:locale/about');
    });
  });

  describe('trailing slash normalization (trailingSlash: true)', () => {
    it('should match static routes when path has a trailing slash', () => {
      const manifest: RouteManifest = {
        staticRoutes: [{ path: '/' }, { path: '/about' }, { path: '/settings/profile' }],
        dynamicRoutes: [],
      };
      globalWithInjectedManifest._sentryRouteManifest = JSON.stringify(manifest);

      expect(maybeParameterizeRoute('/about/')).toBe('/about');
      expect(maybeParameterizeRoute('/settings/profile/')).toBe('/settings/profile');
      // Root path should still work
      expect(maybeParameterizeRoute('/')).toBe('/');
    });

    it('should match dynamic routes when path has a trailing slash', () => {
      const manifest: RouteManifest = {
        staticRoutes: [],
        dynamicRoutes: [
          {
            path: '/users/:id',
            regex: '^/users/([^/]+)$',
            paramNames: ['id'],
          },
          {
            path: '/users/:id/posts/:postId',
            regex: '^/users/([^/]+)/posts/([^/]+)$',
            paramNames: ['id', 'postId'],
          },
        ],
      };
      globalWithInjectedManifest._sentryRouteManifest = JSON.stringify(manifest);

      expect(maybeParameterizeRoute('/users/123/')).toBe('/users/:id');
      expect(maybeParameterizeRoute('/users/123/posts/456/')).toBe('/users/:id/posts/:postId');
    });

    it('should not incorrectly match catch-all routes when a more specific route exists and path has trailing slash', () => {
      const manifest: RouteManifest = {
        staticRoutes: [{ path: '/' }, { path: '/about' }, { path: '/contact' }],
        dynamicRoutes: [
          {
            path: '/blog/:slug',
            regex: '^/blog/([^/]+)$',
            paramNames: ['slug'],
          },
          {
            path: '/parameterized/:param',
            regex: '^/parameterized/([^/]+)$',
            paramNames: ['param'],
          },
          {
            path: '/:slug*',
            regex: '^/(.+)$',
            paramNames: ['slug'],
          },
        ],
      };
      globalWithInjectedManifest._sentryRouteManifest = JSON.stringify(manifest);

      // Static routes with trailing slash should NOT fall through to catch-all
      expect(maybeParameterizeRoute('/about/')).toBe('/about');
      expect(maybeParameterizeRoute('/contact/')).toBe('/contact');

      // Dynamic routes with trailing slash should match correctly, not catch-all
      expect(maybeParameterizeRoute('/blog/my-post/')).toBe('/blog/:slug');
      expect(maybeParameterizeRoute('/parameterized/some-value/')).toBe('/parameterized/:param');

      // Actual catch-all routes should still work
      expect(maybeParameterizeRoute('/unknown/path')).toBe('/:slug*');
      expect(maybeParameterizeRoute('/unknown/path/')).toBe('/:slug*');
    });

    it('should handle trailing slash with optional catch-all routes', () => {
      const manifest: RouteManifest = {
        staticRoutes: [{ path: '/' }, { path: '/static-page' }],
        dynamicRoutes: [
          {
            path: '/parameterized/:param',
            regex: '^/parameterized/([^/]+)$',
            paramNames: ['param'],
          },
          {
            path: '/:slug*?',
            regex: '^/(.*)$',
            paramNames: ['slug'],
          },
        ],
      };
      globalWithInjectedManifest._sentryRouteManifest = JSON.stringify(manifest);

      // Static route with trailing slash should not match the optional catch-all
      expect(maybeParameterizeRoute('/static-page/')).toBe('/static-page');

      // Dynamic route with trailing slash should not match the optional catch-all
      expect(maybeParameterizeRoute('/parameterized/value/')).toBe('/parameterized/:param');

      // Root with trailing slash is just '/' - should match static
      expect(maybeParameterizeRoute('/')).toBe('/');
    });

    it('should produce the same result for paths with and without trailing slashes', () => {
      const manifest: RouteManifest = {
        staticRoutes: [{ path: '/' }, { path: '/about' }],
        dynamicRoutes: [
          {
            path: '/users/:id',
            regex: '^/users/([^/]+)$',
            paramNames: ['id'],
          },
          {
            path: '/:slug*',
            regex: '^/(.+)$',
            paramNames: ['slug'],
          },
        ],
      };
      globalWithInjectedManifest._sentryRouteManifest = JSON.stringify(manifest);

      // Static routes
      expect(maybeParameterizeRoute('/about')).toBe(maybeParameterizeRoute('/about/'));

      // Dynamic routes
      expect(maybeParameterizeRoute('/users/123')).toBe(maybeParameterizeRoute('/users/123/'));

      // Root
      expect(maybeParameterizeRoute('/')).toBe(maybeParameterizeRoute('/'));
    });
  });
});

describe('stripBasePath', () => {
  afterEach(() => {
    delete globalWithInjectedManifest._sentryBasePath;
  });

  it('strips the base path from paths under it', () => {
    globalWithInjectedManifest._sentryBasePath = '/docs';

    expect(stripBasePath('/docs/posts/hello')).toBe('/posts/hello');
    expect(stripBasePath('/docs')).toBe('/');
  });

  it('leaves paths that only share a prefix with the base path alone', () => {
    globalWithInjectedManifest._sentryBasePath = '/docs';

    expect(stripBasePath('/documentation')).toBe('/documentation');
  });

  it('leaves paths alone without a base path', () => {
    expect(stripBasePath('/docs/posts/hello')).toBe('/docs/posts/hello');
  });
});
