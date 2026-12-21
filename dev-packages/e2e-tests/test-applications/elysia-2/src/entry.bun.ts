import './instrument.ts';
import { Elysia } from 'elysia';
import { createApp } from './app.ts';

export const app = createApp(new Elysia()).listen(3030);
