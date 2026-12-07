import {
  addImport,
  collectExportNames,
  isCommonJsModule,
  type RewriteRule,
  type RuleContext,
  type WrapExpression,
  wrapExports,
} from '@sentry/bundler-plugins/rewriter';
import { stringifyForCodeInjection, stringMatchesSomePattern } from '@sentry/core';
import * as path from 'path';
import type { VercelCronsConfig } from '../../common/types';

// NOTE: This file must not import anything from outside `src/config/loaders`. See `wrappingLoader.ts`.

export type WrappingLoaderOptions = {
  pagesDir: string | undefined;
  appDir: string | undefined;
  pageExtensionRegex: string;
  excludeServerRoutes: Array<RegExp | string>;
  wrappingTargetKind: 'page' | 'api-route' | 'middleware' | 'server-component' | 'route-handler';
  vercelCronsConfig?: VercelCronsConfig;
  nextjsRequestAsyncStorageModulePath?: string;
  silent?: boolean;
};

/** The exports to wrap in one module, and the code that the wrap expressions need. */
interface WrapPlan {
  wrappers: Map<string, WrapExpression>;
  /** Names of the SDK functions that the wrap expressions call. */
  handWrappers: string[];
  /** Function declarations that the wrap expressions call. */
  helpers?: string;
  usesAsyncStorage?: boolean;
}

const SDK = '__SENTRY_NEXTJS__';
const ASYNC_STORAGE_MODULE = '__SENTRY_ASYNC_STORAGE_MODULE__';
const ASYNC_STORAGE_SHIM = '@sentry/nextjs/async-storage-shim';

const ROUTE_HANDLER_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
const GENERATION_FUNCTIONS = ['generateMetadata', 'generateImageMetadata', 'generateViewport'];

const GET_INITIAL_PROPS_WRAPPERS: Record<string, string> = {
  '/_app': 'wrapAppGetInitialPropsWithSentry',
  '/_document': 'wrapDocumentGetInitialPropsWithSentry',
  '/_error': 'wrapErrorGetInitialPropsWithSentry',
};

const COMPONENT_TYPES: Record<string, string> = {
  page: 'Page',
  layout: 'Layout',
  head: 'Head',
  'not-found': 'Not-found',
  loading: 'Loading',
};

// Next.js marks a client component with this string. A client component is not wrapped.
// https://github.com/vercel/next.js/blob/295f9da393f7d5a49b0c2e15a2f46448dbdc3895/packages/next/build/analysis/get-page-static-info.ts#L37
const CLIENT_COMPONENT_MARKER = '__next_internal_client_entry_do_not_use__';

// Next.js does not make this module public, so it can change, and the SDK
// has a shim for when it is not there.
const ASYNC_STORAGE_HELPERS = `
function __SENTRY_REQUEST_ASYNC_STORAGE__() {
  var storageModule = { ...${ASYNC_STORAGE_MODULE} };
  return 'workUnitAsyncStorage' in storageModule
    ? storageModule.workUnitAsyncStorage
    : 'requestAsyncStorage' in storageModule
      ? storageModule.requestAsyncStorage
      : undefined;
}
function __SENTRY_REQUEST_HEADERS__() {
  try {
    var storage = __SENTRY_REQUEST_ASYNC_STORAGE__();
    var store = storage ? storage.getStore() : undefined;
    return store ? store.headers : undefined;
  } catch (e) {
    return undefined;
  }
}`;

// With `externalResolver`, Next.js does not warn in development that an API
// route ended without a response. The response is sent, but only after the
// SDK flushed its events.
const EXTERNAL_RESOLVER_CONFIG = '{ api: { externalResolver: true } }';

/**
 * The rule that wraps the exports of one kind of Next.js file with the
 * wrapper functions of the SDK. The module rule of webpack picks the
 * files, so the rule matches every module it gets.
 */
export function wrappingRule(options: WrappingLoaderOptions): RewriteRule {
  return {
    name: `nextjs-${options.wrappingTargetKind}`,
    include: {},
    apply: ctx => {
      const plan = planFor(options, ctx);
      if (!plan) return;

      const { ast, state } = ctx;
      const isCommonJs = isCommonJsModule(ast);

      const isApiRoute = options.wrappingTargetKind === 'api-route';
      const asyncStorageModule = stringifyForCodeInjection(
        options.nextjsRequestAsyncStorageModulePath ?? ASYNC_STORAGE_SHIM,
      );
      let wrapped: Set<string>;

      if (isCommonJs) {
        // All of this goes to the end of the module, before the block that
        // wraps the exports. Text at the start can come before a directive.
        state.append(`\nvar ${SDK} = require('@sentry/nextjs');`);
        if (plan.usesAsyncStorage) state.append(`\nvar ${ASYNC_STORAGE_MODULE} = require(${asyncStorageModule});`);
        if (isApiRoute) {
          state.append(
            '\nif (Object(module.exports) === module.exports && !("config" in module.exports)) ' +
              `module.exports.config = ${EXTERNAL_RESOLVER_CONFIG};`,
          );
        }
        wrapped = wrapExports(ctx, plan.wrappers);
        if (isApiRoute) {
          // Next.js reads the handler from the `default` property of the
          // module, also when the module is the handler.
          state.append(
            "\nif (typeof module.exports === 'function' && !('default' in module.exports)) " +
              'try { module.exports.default = module.exports; } catch (e) {}',
          );
        }
      } else {
        wrapped = wrapExports(ctx, plan.wrappers, { handWrappers: plan.handWrappers });
        if (isApiRoute) addApiConfig(ctx);
        if (!state.needsImport) return;

        addImport(state, ast, `import * as ${SDK} from '@sentry/nextjs';`);
        if (plan.usesAsyncStorage) {
          addImport(state, ast, `import * as ${ASYNC_STORAGE_MODULE} from ${asyncStorageModule};`);
        }
      }

      if (plan.helpers) state.append(`${plan.helpers}\n`);
      state.report.wrapped.push(...wrapped);
    },
  };
}

/** `undefined` for a module to leave alone. Reads `ctx.ast`, which parses the module, only for middleware. */
function planFor(options: WrappingLoaderOptions, ctx: RuleContext): WrapPlan | undefined {
  const { wrappingTargetKind: kind, pagesDir, appDir, excludeServerRoutes = [] } = options;
  const { code, id } = ctx;

  if (kind === 'middleware') {
    return middlewarePlan(isCommonJsModule(ctx.ast) ? undefined : collectExportNames(ctx.ast));
  }

  if (kind === 'page' || kind === 'api-route') {
    if (pagesDir === undefined) return undefined;
    const route = pagesRoute(pagesDir, id, options.pageExtensionRegex);
    if (stringMatchesSomePattern(route, excludeServerRoutes, true)) return undefined;
    return kind === 'page' ? pagePlan(route) : apiRoutePlan(route, options.vercelCronsConfig);
  }

  if (appDir === undefined) return undefined;
  const route = appRoute(appDir, id, options.pageExtensionRegex);
  if (stringMatchesSomePattern(route, excludeServerRoutes, true)) return undefined;
  if (code.includes(CLIENT_COMPONENT_MARKER)) return undefined;

  return kind === 'route-handler'
    ? routeHandlerPlan(route)
    : serverComponentPlan(route, componentType(appDir, id, options.pageExtensionRegex));
}

/** `/users/[id]` for `pages/users/[id].tsx` or `pages/users/[id]/index.tsx`. */
function pagesRoute(pagesDir: string, resourcePath: string, pageExtensionRegex: string): string {
  return (
    path
      .relative(pagesDir, resourcePath)
      .replace(/\\/g, '/')
      .replace(/(.*)/, '/$1')
      // oxlint-disable-next-line sdk/no-regexp-constructor -- not end user input
      .replace(new RegExp(`\\.(${pageExtensionRegex})`), '')
      .replace(/\/index$/, '')
      .replace(/^$/, '/')
  );
}

/** `/users/[id]` for `app/users/[id]/page.tsx`. */
function appRoute(appDir: string, resourcePath: string, pageExtensionRegex: string): string {
  return (
    path
      .relative(appDir, resourcePath)
      .replace(/\\/g, '/')
      .replace(/(.*)/, '/$1')
      // oxlint-disable-next-line sdk/no-regexp-constructor -- not end user input
      .replace(new RegExp(`/[^/]+\\.(?:${pageExtensionRegex})$`), '')
      .replace(/^$/, '/')
  );
}

function componentType(appDir: string, resourcePath: string, pageExtensionRegex: string): string {
  const fileName = path.posix
    .normalize(path.relative(appDir, resourcePath))
    .replace(/\\/g, '/')
    // oxlint-disable-next-line sdk/no-regexp-constructor -- not end user input
    .match(new RegExp(`(?:^|/)?([^/]+)\\.(?:${pageExtensionRegex})$`))?.[1];
  return (fileName && COMPONENT_TYPES[fileName]) || 'Unknown';
}

function ifFunction(wrap: WrapExpression): WrapExpression {
  return target => `(typeof ${target} === 'function' ? ${wrap(target)} : ${target})`;
}

function apiRoutePlan(route: string, vercelCronsConfig: VercelCronsConfig | undefined): WrapPlan {
  const routeLiteral = stringifyForCodeInjection(route);
  const withCrons: WrapExpression = vercelCronsConfig
    ? target => `${SDK}.wrapApiHandlerWithSentryVercelCrons(${target}, ${stringifyForCodeInjection(vercelCronsConfig)})`
    : target => target;

  return {
    wrappers: new Map([
      ['default', ifFunction(target => `${SDK}.wrapApiHandlerWithSentry(${withCrons(target)}, ${routeLiteral})`)],
      ['config', target => `({ ...${target}, api: { ...(${target} && ${target}.api), externalResolver: true } })`],
    ]),
    handWrappers: ['wrapApiHandlerWithSentry'],
  };
}

/**
 * Exports a `config` from an API route that has none. With `export *`,
 * `wrapExports` already exports one.
 */
function addApiConfig({ ast, state }: RuleContext): void {
  const mayExportConfig =
    collectExportNames(ast).has('config') || ast.body.some(node => node.type === 'ExportAllDeclaration');
  if (!mayExportConfig) {
    state.append(
      `\nconst __SENTRY_API_CONFIG__ = ${EXTERNAL_RESOLVER_CONFIG};\nexport { __SENTRY_API_CONFIG__ as config };\n`,
    );
  }
}

function pagePlan(route: string): WrapPlan {
  const routeLiteral = stringifyForCodeInjection(route);
  const getInitialPropsWrapper = GET_INITIAL_PROPS_WRAPPERS[route] ?? 'wrapGetInitialPropsWithSentry';

  return {
    wrappers: new Map([
      ['default', target => `__SENTRY_WRAP_PAGE__(${target})`],
      ['getStaticProps', ifFunction(target => `${SDK}.wrapGetStaticPropsWithSentry(${target}, ${routeLiteral})`)],
      [
        'getServerSideProps',
        ifFunction(target => `${SDK}.wrapGetServerSidePropsWithSentry(${target}, ${routeLiteral})`),
      ],
    ]),
    handWrappers: ['wrapPageComponentWithSentry', 'wrapGetStaticPropsWithSentry', 'wrapGetServerSidePropsWithSentry'],
    helpers: `
function __SENTRY_WRAP_PAGE__(component) {
  if (!component) return component;
  if (typeof component.getInitialProps === 'function') {
    component.getInitialProps = ${SDK}.${getInitialPropsWrapper}(component.getInitialProps);
  }
  return ${SDK}.wrapPageComponentWithSentry(component);
}`,
  };
}

/**
 * Next.js takes one handler from the file: `middleware`, then `proxy`, then
 * the default export. Only that one is wrapped.
 *
 * @param exportNames `undefined` for a CommonJS module
 */
function middlewarePlan(exportNames: Set<string> | undefined): WrapPlan {
  const names = ['middleware', 'proxy', 'default'];
  const handler = exportNames && names.find(name => exportNames.has(name));
  const wrap = ifFunction(target => `${SDK}.wrapMiddlewareWithSentry(${target})`);

  return {
    wrappers: new Map((handler ? [handler] : names).map(name => [name, wrap])),
    handWrappers: ['wrapMiddlewareWithSentry'],
  };
}

function serverComponentPlan(route: string, type: string): WrapPlan {
  const context = `componentRoute: ${stringifyForCodeInjection(route)}, componentType: ${stringifyForCodeInjection(type)}`;

  return {
    wrappers: new Map<string, WrapExpression>([
      ['default', target => `__SENTRY_WRAP_SERVER_COMPONENT__(${target})`],
      ...GENERATION_FUNCTIONS.map((name): [string, WrapExpression] => [
        name,
        target => `__SENTRY_WRAP_GENERATION_FUNCTION__(${target}, ${stringifyForCodeInjection(name)})`,
      ]),
    ]),
    handWrappers: ['wrapServerComponentWithSentry', 'wrapGenerationFunctionWithSentry'],
    usesAsyncStorage: true,
    // The headers are read here and not in the SDK, because `headers()` of
    // Next.js does not work inside `wrapServerComponentWithSentry`.
    helpers: `${ASYNC_STORAGE_HELPERS}
function __SENTRY_WRAP_SERVER_COMPONENT__(component) {
  if (typeof component !== 'function') return component;
  return new Proxy(component, {
    apply: function (originalFunction, thisArg, args) {
      var headers = __SENTRY_REQUEST_HEADERS__();
      return ${SDK}.wrapServerComponentWithSentry(originalFunction, {
        ${context},
        sentryTraceHeader: (headers && headers.get('sentry-trace')) || undefined,
        baggageHeader: (headers && headers.get('baggage')) || undefined,
        headers: headers,
      }).apply(thisArg, args);
    },
  });
}
function __SENTRY_WRAP_GENERATION_FUNCTION__(generationFunction, identifier) {
  if (!generationFunction) return generationFunction;
  return ${SDK}.wrapGenerationFunctionWithSentry(generationFunction, {
    ${context},
    generationFunctionIdentifier: identifier,
    requestAsyncStorage: __SENTRY_REQUEST_ASYNC_STORAGE__(),
  });
}`,
  };
}

function routeHandlerPlan(route: string): WrapPlan {
  return {
    wrappers: new Map(
      ROUTE_HANDLER_METHODS.map((method): [string, WrapExpression] => [
        method,
        target => `__SENTRY_WRAP_ROUTE_HANDLER__(${target}, ${stringifyForCodeInjection(method)})`,
      ]),
    ),
    handWrappers: ['wrapRouteHandlerWithSentry'],
    usesAsyncStorage: true,
    // The SDK wrapper reads the request, which makes a handler dynamic. A
    // handler must not become dynamic because of the SDK, so it is not
    // wrapped while Next.js builds.
    helpers: `${ASYNC_STORAGE_HELPERS}
function __SENTRY_WRAP_ROUTE_HANDLER__(handler, method) {
  if (process.env.NEXT_PHASE === 'phase-production-build' || typeof handler !== 'function') return handler;
  return new Proxy(handler, {
    apply: function (originalFunction, thisArg, args) {
      return ${SDK}.wrapRouteHandlerWithSentry(originalFunction, {
        method: method,
        parameterizedRoute: ${stringifyForCodeInjection(route)},
        headers: __SENTRY_REQUEST_HEADERS__(),
      }).apply(thisArg, args);
    },
  });
}`,
  };
}
