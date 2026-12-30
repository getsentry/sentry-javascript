import { defineHandler, getRouterParam } from 'nitro/h3';

export default defineHandler(event => {
  throw new Error(`Error of ${getRouterParam(event, 'id')}`);
});
