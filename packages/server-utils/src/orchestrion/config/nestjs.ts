import type { InstrumentationConfig } from '../apmTypes';

/**
 * Wrap an instrumentation that targets nodes via a raw esquery selector
 * (`NstQuery`) rather than the structured `functionQuery`. Needed when the
 * target can't be named, e.g. the anonymous arrow a decorator factory returns
 * The transformer supports `astQuery` at runtime (it takes precedence over
 * `functionQuery`, which then only supplies `kind`), but it isn't in the
 * published `InstrumentationConfig` type. Hence the cast.
 */
function astQueryInstrumentation(config: {
  channelName: string;
  module: InstrumentationConfig['module'];
  astQuery: string;
  functionQuery: { kind: 'Sync' | 'Async' | 'Callback' | 'Auto' };
}): InstrumentationConfig {
  return config;
}

/**
 * NestJS is different from the other instrumentations here. It's a standalone
 * metaframework SDK (`@sentry/nestjs`), so its channel LISTENER lives in that
 * package rather than in `server-utils`. Only the code-transform config (and
 * the channel names below) live here, so `@nestjs/*` is transformed whenever
 * orchestrion is enabled, same as every other library.
 *
 * `@sentry/nestjs` imports {@link nestjsChannels} to subscribe, and picks the
 * channel-vs-OTel path based on the global injection flag.
 */
export const nestjsConfig = /* @__PURE__ */ (() =>
  [
    {
      channelName: 'nestFactoryCreate',
      module: { name: '@nestjs/core', versionRange: '>=8.0.0 <13', filePath: 'nest-factory.js' },
      functionQuery: { className: 'NestFactoryStatic', methodName: 'create', kind: 'Async' },
    },
    {
      channelName: 'routerExecutionContextCreate',
      module: { name: '@nestjs/core', versionRange: '>=8.0.0 <13', filePath: 'router/router-execution-context.js' },
      functionQuery: { className: 'RouterExecutionContext', methodName: 'create', kind: 'Sync' },
    },
    // Where Nest turns a binding into the guard, pipe or interceptor it will call
    {
      channelName: 'getGuardInstance',
      module: { name: '@nestjs/core', versionRange: '>=8.0.0 <13', filePath: 'guards/guards-context-creator.js' },
      functionQuery: { className: 'GuardsContextCreator', methodName: 'getGuardInstance', kind: 'Sync' },
    },
    {
      channelName: 'getPipeInstance',
      module: { name: '@nestjs/core', versionRange: '>=8.0.0 <13', filePath: 'pipes/pipes-context-creator.js' },
      functionQuery: { className: 'PipesContextCreator', methodName: 'getPipeInstance', kind: 'Sync' },
    },
    {
      channelName: 'getInterceptorInstance',
      module: {
        name: '@nestjs/core',
        versionRange: '>=8.0.0 <13',
        filePath: 'interceptors/interceptors-context-creator.js',
      },
      functionQuery: { className: 'InterceptorsContextCreator', methodName: 'getInterceptorInstance', kind: 'Sync' },
    },
    // Binding before an `instance.use` is executed
    {
      channelName: 'middlewareCreateProxy',
      module: { name: '@nestjs/core', versionRange: '>=8.0.0 <13', filePath: 'middleware/middleware-module.js' },
      functionQuery: { className: 'MiddlewareModule', methodName: 'createProxy', kind: 'Async' },
    },
    // Returns the subclass that Nest binds in place of a middleware class that has `exclude()` routes
    {
      channelName: 'middlewareMapToClass',
      module: { name: '@nestjs/core', versionRange: '>=8.0.0 <13', filePath: 'middleware/utils.js' },
      functionQuery: { expressionName: 'mapToClass', kind: 'Sync' },
    },
    // Nest's default filters. They get errors that no filter of the user handles, or that one passes to `super`.
    {
      channelName: 'handleUnknownHttpError',
      module: { name: '@nestjs/core', versionRange: '>=8.0.0 <13', filePath: 'exceptions/base-exception-filter.js' },
      functionQuery: { className: 'BaseExceptionFilter', methodName: 'handleUnknownError', kind: 'Sync' },
    },
    {
      // Not `handleUnknownError`: newer Nest versions also pass it the inner error of `new RpcException(error)`,
      // which the user threw on purpose.
      channelName: 'rpcExceptionFilterCatch',
      module: {
        name: '@nestjs/microservices',
        versionRange: '>=8.0.0 <13',
        filePath: 'exceptions/base-rpc-exception-filter.js',
      },
      functionQuery: { className: 'BaseRpcExceptionFilter', methodName: 'catch', kind: 'Sync' },
    },
    {
      // Not `handleUnknownError`, for the same reason as for RPC (`new WsException(error)`).
      channelName: 'wsExceptionFilterHandleError',
      module: {
        name: '@nestjs/websockets',
        versionRange: '>=8.0.0 <13',
        filePath: 'exceptions/base-ws-exception-filter.js',
      },
      functionQuery: { className: 'BaseWsExceptionFilter', methodName: 'handleError', kind: 'Sync' },
    },
    {
      // The filter for contexts that are not HTTP, RPC or WebSocket, such as GraphQL.
      channelName: 'externalExceptionFilterCatch',
      module: {
        name: '@nestjs/core',
        versionRange: '>=8.0.0 <13',
        filePath: 'exceptions/external-exception-filter.js',
      },
      functionQuery: { className: 'ExternalExceptionFilter', methodName: 'catch', kind: 'Sync' },
    },
    astQueryInstrumentation({
      // `@nestjs/common/decorators/core/injectable.decorator.js`:
      //   `function Injectable(options) { return (target) => { ... }; }`
      // The inner decorator arrow is anonymous + returned, so only a raw
      // `astQuery` can target it. The subscriber's `start` receives the
      // decorated class as `arguments[0]` and patches its prototype
      // use/canActivate/transform/intercept methods, reproducing the
      // vendored `SentryNestInstrumentation` middleware/guard/pipe/interceptor
      // spans. No span on the decorator itself, so `kind: 'Sync'`.
      channelName: 'injectableDecorator',
      module: {
        name: '@nestjs/common',
        versionRange: '>=8.0.0 <13',
        filePath: 'decorators/core/injectable.decorator.js',
      },
      astQuery: 'FunctionDeclaration[id.name="Injectable"] ReturnStatement > ArrowFunctionExpression',
      functionQuery: { kind: 'Sync' },
    }),
    astQueryInstrumentation({
      // `@nestjs/common/decorators/core/catch.decorator.js`:
      //   `function Catch(...exceptions) { return (target) => { ... }; }`
      // Same anonymous-returned-arrow shape as `Injectable`. The subscriber's
      // `start` patches the exception filter's prototype `catch` method to
      // open an `exception_filter` span.
      //
      // Mirrors the vendored `SentryNestInstrumentation` `@Catch` wrap.
      channelName: 'catchDecorator',
      module: { name: '@nestjs/common', versionRange: '>=8.0.0 <13', filePath: 'decorators/core/catch.decorator.js' },
      astQuery: 'FunctionDeclaration[id.name="Catch"] ReturnStatement > ArrowFunctionExpression',
      functionQuery: { kind: 'Sync' },
    }),
    // @nestjs/schedule @Cron/@Interval/@Timeout:
    // `function Cron(...) { return applyDecorators(...); }`
    // The returned decorator has no inline arrow to target, so we match the
    // factory function and reassign `data.result` in `end` to wrap the
    // decorator it returns (which rewrites the user handler `descriptor.value`
    // with isolation-scope + error capture).
    {
      channelName: 'cronDecorator',
      module: { name: '@nestjs/schedule', versionRange: '>=2.0.0 <13', filePath: 'dist/decorators/cron.decorator.js' },
      functionQuery: { functionName: 'Cron', kind: 'Sync' },
    },
    {
      channelName: 'intervalDecorator',
      module: {
        name: '@nestjs/schedule',
        versionRange: '>=2.0.0 <13',
        filePath: 'dist/decorators/interval.decorator.js',
      },
      functionQuery: { functionName: 'Interval', kind: 'Sync' },
    },
    {
      channelName: 'timeoutDecorator',
      module: {
        name: '@nestjs/schedule',
        versionRange: '>=2.0.0 <13',
        filePath: 'dist/decorators/timeout.decorator.js',
      },
      functionQuery: { functionName: 'Timeout', kind: 'Sync' },
    },
    {
      // The function `ScheduleExplorer` returns here is what `@nestjs/schedule` passes to `CronJob` as `onTick`.
      // From 6.0.0 it uses `cron` 4.3+, whose jobs have names.
      channelName: 'scheduleExplorerWrap',
      module: { name: '@nestjs/schedule', versionRange: '>=6.0.0 <13', filePath: 'dist/schedule.explorer.js' },
      functionQuery: { className: 'ScheduleExplorer', methodName: 'wrapFunctionInTryCatchBlocks', kind: 'Sync' },
    },
    {
      // @nestjs/event-emitter @OnEvent:
      // `const OnEvent = (event, options) => {
      //   const decoratorFactory = (t, k, d) => {...}; return decoratorFactory;
      // }`
      // `OnEvent` is an arrow assigned to a const, so `expressionName`. `end`
      // reassigns `data.result` to wrap the returned decorator, which rewrites
      // the handler to open an `event.nestjs` span.
      channelName: 'onEventDecorator',
      module: {
        name: '@nestjs/event-emitter',
        versionRange: '>=2.0.0 <13',
        filePath: 'dist/decorators/on-event.decorator.js',
      },
      functionQuery: { expressionName: 'OnEvent', kind: 'Sync' },
    },
    {
      // @nestjs/bullmq @Processor:
      // `function Processor(...) { return (target) => {...}; }`
      // The factory arg carries the queue name, so we match the factory and
      // reassign `data.result` in `end` to wrap the returned class decorator
      // (which patches `target.prototype.process`).
      channelName: 'processorDecorator',
      module: {
        name: '@nestjs/bullmq',
        versionRange: '>=10.0.0 <13',
        filePath: 'dist/decorators/processor.decorator.js',
      },
      functionQuery: { functionName: 'Processor', kind: 'Sync' },
    },
  ] satisfies InstrumentationConfig[])();

export const nestjsChannels = {
  NESTJS_APP_CREATION: 'orchestrion:@nestjs/core:nestFactoryCreate',
  NESTJS_ROUTER_CONTEXT: 'orchestrion:@nestjs/core:routerExecutionContextCreate',
  NESTJS_GET_GUARD_INSTANCE: 'orchestrion:@nestjs/core:getGuardInstance',
  NESTJS_GET_PIPE_INSTANCE: 'orchestrion:@nestjs/core:getPipeInstance',
  NESTJS_GET_INTERCEPTOR_INSTANCE: 'orchestrion:@nestjs/core:getInterceptorInstance',
  NESTJS_MIDDLEWARE_CREATE_PROXY: 'orchestrion:@nestjs/core:middlewareCreateProxy',
  NESTJS_MIDDLEWARE_MAP_TO_CLASS: 'orchestrion:@nestjs/core:middlewareMapToClass',
  NESTJS_HTTP_UNKNOWN_ERROR: 'orchestrion:@nestjs/core:handleUnknownHttpError',
  NESTJS_RPC_EXCEPTION: 'orchestrion:@nestjs/microservices:rpcExceptionFilterCatch',
  NESTJS_WS_EXCEPTION: 'orchestrion:@nestjs/websockets:wsExceptionFilterHandleError',
  NESTJS_EXTERNAL_EXCEPTION: 'orchestrion:@nestjs/core:externalExceptionFilterCatch',
  NESTJS_INJECTABLE: 'orchestrion:@nestjs/common:injectableDecorator',
  NESTJS_CATCH: 'orchestrion:@nestjs/common:catchDecorator',
  NESTJS_SCHEDULE_CRON: 'orchestrion:@nestjs/schedule:cronDecorator',
  NESTJS_SCHEDULE_INTERVAL: 'orchestrion:@nestjs/schedule:intervalDecorator',
  NESTJS_SCHEDULE_TIMEOUT: 'orchestrion:@nestjs/schedule:timeoutDecorator',
  NESTJS_SCHEDULE_EXPLORER_WRAP: 'orchestrion:@nestjs/schedule:scheduleExplorerWrap',
  NESTJS_ONEVENT: 'orchestrion:@nestjs/event-emitter:onEventDecorator',
  NESTJS_PROCESSOR: 'orchestrion:@nestjs/bullmq:processorDecorator',
} as const;
