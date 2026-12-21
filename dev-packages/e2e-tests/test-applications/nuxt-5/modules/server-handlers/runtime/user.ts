import { defineEventHandler, getRouterParam } from 'nuxt/server';

export default defineEventHandler(event => ({ id: getRouterParam(event, 'id') }));
