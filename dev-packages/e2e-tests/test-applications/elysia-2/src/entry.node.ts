import './instrument.ts';
import { Elysia } from 'elysia';
import { node } from '@elysia/node';
import { createApp, createExternalApp } from './app.ts';

export const app = createApp(new Elysia({ name: 'app', adapter: node() })).listen(3030);
export const externalApp = createExternalApp(new Elysia({ name: 'external', adapter: node() })).listen(3040);
