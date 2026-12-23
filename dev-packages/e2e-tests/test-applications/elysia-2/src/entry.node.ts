import './instrument.ts';
import { Elysia } from 'elysia';
import { node } from '@elysia/node';
import { createApp, createExternalApp } from './app.ts';

createApp(new Elysia({ adapter: node() })).listen(3030);
createExternalApp(new Elysia({ adapter: node() })).listen(3040);
