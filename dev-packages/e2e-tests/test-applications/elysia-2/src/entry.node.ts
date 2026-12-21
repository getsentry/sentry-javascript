import './instrument.ts';
import { Elysia } from 'elysia';
import { node } from '@elysia/node';
import { createApp } from './app.ts';

export const app = createApp(new Elysia({ adapter: node() })).listen(3030);
