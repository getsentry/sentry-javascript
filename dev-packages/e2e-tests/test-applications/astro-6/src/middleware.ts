import * as Sentry from '@sentry/astro';
import { defineMiddleware } from 'astro:middleware';

const handleRequestWithoutClientIp = Sentry.handleRequest({ trackClientIp: false });

export const onRequest = defineMiddleware((context, next) =>
  context.url.pathname === '/client-ip/untracked' ? handleRequestWithoutClientIp(context, next) : next(),
);
