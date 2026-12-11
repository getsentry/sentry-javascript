export * from './exports';

// Not part of the npm package API: the CDN loader replays the errors it buffered before the SDK loaded through these.
export { triggerGlobalErrorHandlers, triggerGlobalUnhandledRejectionHandlers } from './instrument/globalHandlers';
