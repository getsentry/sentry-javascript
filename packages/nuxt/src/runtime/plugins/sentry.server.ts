import type { H3Event } from 'h3';
import type { NitroAppPlugin } from 'nitropack';
import type { NuxtRenderHTMLContext } from 'nuxt/app';
import { sentryCaptureErrorHook } from '../hooks/captureErrorHook';
import {
  addSentryPageMetaTags,
  recordRequestStart,
  replaceTracingMetaTagsAfterRenderResponse,
} from '../utils/pageMetaTags';

export default (nitroApp => {
  nitroApp.hooks.hook('error', sentryCaptureErrorHook);

  nitroApp.hooks.hook('request', recordRequestStart);
  nitroApp.hooks.hook('render:html', (html: NuxtRenderHTMLContext, { event }: { event: H3Event }) => {
    addSentryPageMetaTags(html.head, event);
  });
  // Nitro v3 has neither `afterEach` nor a `render:response` hook.
  nitroApp.hooks.afterEach?.(replaceTracingMetaTagsAfterRenderResponse);
}) satisfies NitroAppPlugin;
