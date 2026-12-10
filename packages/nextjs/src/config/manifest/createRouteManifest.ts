import * as fs from 'fs';
import * as path from 'path';
import { getBuildLogger } from '../buildLogger';
import type { RouteInfo, RouteManifest } from './types';

/**
 * Param names that are treated as an optional i18n prefix, so that unprefixed paths of the default
 * locale (e.g. next-intl's `localePrefix: 'as-needed'`) still match their localized route pattern.
 */
export const DEFAULT_LOCALE_PARAM_NAMES = ['locale', 'lang', 'language', 'lng'];

export type CreateRouteManifestOptions = {
  // For starters we only support app router
  appDirPath?: string;
  /**
   * Whether to include route groups (e.g., (auth-layout)) in the final route paths.
   * By default, route groups are stripped from paths following Next.js convention.
   */
  includeRouteGroups?: boolean;
  /**
   * Base path for the application, if any. This will be prefixed to all routes.
   */
  basePath?: string;
  /**
   * Param names to treat as an optional i18n prefix. Replaces (does not extend) the defaults.
   * Pass an empty array to disable optional prefix matching entirely.
   */
  localeParamNames?: string[];
  /**
   * Suppresses the SDK's own build-time logs.
   */
  silent?: boolean;
};

let manifestCache: RouteManifest | null = null;
let lastAppDirPath: string | null = null;
let lastIncludeRouteGroups: boolean | undefined = undefined;
let lastLocaleParamNames: string[] | undefined = undefined;

function isPageFile(filename: string): boolean {
  return filename === 'page.tsx' || filename === 'page.jsx' || filename === 'page.ts' || filename === 'page.js';
}

function isRouteHandlerFile(filename: string): boolean {
  return filename === 'route.ts' || filename === 'route.js' || filename === 'route.tsx' || filename === 'route.jsx';
}

function isRouteGroup(name: string): boolean {
  return name.startsWith('(') && name.endsWith(')');
}

function normalizeRouteGroupPath(routePath: string): string {
  // Remove route group segments from the path
  // Using positive lookahead with (?=[^)\/]*\)) to avoid polynomial matching
  return routePath.replace(/\/\((?=[^)/]*\))[^)/]+\)/g, '');
}

function getDynamicRouteSegment(name: string): string {
  if (name.startsWith('[[...') && name.endsWith(']]')) {
    // Optional catchall: [[...param]]
    const paramName = name.slice(5, -2); // Remove [[... and ]]
    return `:${paramName}*?`; // Mark with ? as optional
  } else if (name.startsWith('[...') && name.endsWith(']')) {
    // Required catchall: [...param]
    const paramName = name.slice(4, -1); // Remove [... and ]
    return `:${paramName}*`;
  }
  // Regular dynamic: [param]
  return `:${name.slice(1, -1)}`;
}

function buildRegexForDynamicRoute(
  routePath: string,
  localeParamNames: string[],
): {
  regex: string;
  paramNames: string[];
  hasOptionalPrefix: boolean;
} {
  const segments = routePath.split('/').filter(Boolean);
  const regexSegments: string[] = [];
  const paramNames: string[] = [];
  let hasOptionalCatchall = false;

  for (const segment of segments) {
    if (segment.startsWith(':')) {
      const paramName = segment.substring(1);

      if (paramName.endsWith('*?')) {
        // Optional catchall: matches zero or more segments
        const cleanParamName = paramName.slice(0, -2);
        paramNames.push(cleanParamName);
        // Handling this special case in pattern construction below
        hasOptionalCatchall = true;
      } else if (paramName.endsWith('*')) {
        // Required catchall: matches one or more segments
        const cleanParamName = paramName.slice(0, -1);
        paramNames.push(cleanParamName);
        regexSegments.push('(.+)');
      } else {
        // Regular dynamic segment
        paramNames.push(paramName);
        regexSegments.push('([^/]+)');
      }
    } else {
      // Static segment - escape regex special characters including route group parentheses
      regexSegments.push(segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    }
  }

  let pattern: string;
  if (hasOptionalCatchall) {
    if (regexSegments.length === 0) {
      // If the optional catchall happens at the root, accept any path starting
      // with a slash. Need capturing group for parameter extraction.
      pattern = '^/(.*)$';
    } else {
      // For optional catchall, make the trailing slash and segments optional
      // This allows matching both /catchall and /catchall/anything
      const staticParts = regexSegments.join('/');
      pattern = `^/${staticParts}(?:/(.*))?$`;
    }
  } else {
    pattern = `^/${regexSegments.join('/')}$`;
  }

  return { regex: pattern, paramNames, hasOptionalPrefix: hasOptionalPrefix(paramNames, localeParamNames) };
}

/**
 * Detect if the first parameter is an i18n prefix segment
 */
function hasOptionalPrefix(paramNames: string[], localeParamNames: string[]): boolean {
  const firstParam = paramNames[0];
  if (firstParam === undefined) {
    return false;
  }

  return localeParamNames.includes(firstParam);
}

function scanAppDirectory(
  dir: string,
  basePath: string = '',
  includeRouteGroups: boolean = false,
  localeParamNames: string[] = DEFAULT_LOCALE_PARAM_NAMES,
  silent?: boolean,
): RouteManifest {
  const dynamicRoutes: RouteInfo[] = [];
  const staticRoutes: RouteInfo[] = [];

  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const pageFile = entries.find(entry => isPageFile(entry.name));
    // Next.js does not allow a page and a route handler for the same path.
    const routeHandlerFile = !pageFile && entries.find(entry => isRouteHandlerFile(entry.name));

    if (pageFile || routeHandlerFile) {
      // Conditionally normalize the path based on includeRouteGroups option
      const routePath = includeRouteGroups ? basePath || '/' : normalizeRouteGroupPath(basePath || '/');
      const isDynamic = routePath.includes(':');

      if (isDynamic) {
        const { regex, paramNames, hasOptionalPrefix } = buildRegexForDynamicRoute(routePath, localeParamNames);
        dynamicRoutes.push({
          path: routePath,
          regex,
          paramNames,
          hasOptionalPrefix,
          ...(routeHandlerFile ? { isRouteHandler: true } : {}),
        });
      } else {
        staticRoutes.push({
          path: routePath,
          ...(routeHandlerFile ? { isRouteHandler: true } : {}),
        });
      }
    }

    for (const entry of entries) {
      if (entry.isDirectory()) {
        const fullPath = path.join(dir, entry.name);
        let routeSegment: string;

        const isDynamic = entry.name.startsWith('[') && entry.name.endsWith(']');
        const isRouteGroupDir = isRouteGroup(entry.name);

        if (isRouteGroupDir) {
          if (includeRouteGroups) {
            routeSegment = entry.name;
          } else {
            routeSegment = '';
          }
        } else if (isDynamic) {
          routeSegment = getDynamicRouteSegment(entry.name);
        } else {
          routeSegment = entry.name;
        }

        const newBasePath = routeSegment ? `${basePath}/${routeSegment}` : basePath;
        const subRoutes = scanAppDirectory(fullPath, newBasePath, includeRouteGroups, localeParamNames, silent);

        dynamicRoutes.push(...subRoutes.dynamicRoutes);
        staticRoutes.push(...subRoutes.staticRoutes);
      }
    }
  } catch (error) {
    getBuildLogger(silent).warn('[@sentry/nextjs] Error building route manifest:', error);
  }

  return { dynamicRoutes, staticRoutes };
}

/**
 * Returns a route manifest for the given app directory
 */
export function createRouteManifest(options?: CreateRouteManifestOptions): RouteManifest {
  let targetDir: string | undefined;

  if (options?.appDirPath) {
    targetDir = options.appDirPath;
  } else {
    const projectDir = process.cwd();
    const maybeAppDirPath = path.join(projectDir, 'app');
    const maybeSrcAppDirPath = path.join(projectDir, 'src', 'app');

    if (fs.existsSync(maybeAppDirPath) && fs.lstatSync(maybeAppDirPath).isDirectory()) {
      targetDir = maybeAppDirPath;
    } else if (fs.existsSync(maybeSrcAppDirPath) && fs.lstatSync(maybeSrcAppDirPath).isDirectory()) {
      targetDir = maybeSrcAppDirPath;
    }
  }

  if (!targetDir) {
    return {
      dynamicRoutes: [],
      staticRoutes: [],
    };
  }

  const localeParamNames = options?.localeParamNames ?? DEFAULT_LOCALE_PARAM_NAMES;

  // Check if we can use cached version
  if (
    manifestCache &&
    lastAppDirPath === targetDir &&
    lastIncludeRouteGroups === options?.includeRouteGroups &&
    lastLocaleParamNames?.join(',') === localeParamNames.join(',')
  ) {
    return manifestCache;
  }

  const { dynamicRoutes, staticRoutes } = scanAppDirectory(
    targetDir,
    options?.basePath,
    options?.includeRouteGroups,
    localeParamNames,
    options?.silent,
  );

  const manifest: RouteManifest = {
    dynamicRoutes,
    staticRoutes,
  };

  // set cache
  manifestCache = manifest;
  lastAppDirPath = targetDir;
  lastIncludeRouteGroups = options?.includeRouteGroups;
  lastLocaleParamNames = localeParamNames;

  return manifest;
}

/**
 * Returns the manifest without route handlers. The client only names navigations, which never land on a route handler,
 * and the client bundle would publish the paths of the app's API.
 */
export function getClientRouteManifest(manifest: RouteManifest): RouteManifest {
  return {
    dynamicRoutes: manifest.dynamicRoutes.filter(route => !route.isRouteHandler),
    staticRoutes: manifest.staticRoutes.filter(route => !route.isRouteHandler),
  };
}
