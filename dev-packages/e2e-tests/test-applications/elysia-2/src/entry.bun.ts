import './instrument.ts';
import { Elysia } from 'elysia';
import { createApp, createExternalApp } from './app.ts';

createApp(new Elysia()).listen(3030);
createExternalApp(new Elysia()).listen(3040);
