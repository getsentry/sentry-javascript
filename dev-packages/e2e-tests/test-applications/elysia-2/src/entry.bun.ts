import './instrument.ts';
import { Elysia } from 'elysia';
import { createApp, createExternalApp } from './app.ts';

export const app = createApp(new Elysia({ name: 'app' })).listen(3030);
export const externalApp = createExternalApp(new Elysia({ name: 'external' })).listen(3040);
