import { defineHandler } from 'void';

export const GET = defineHandler(async c => ({
  message: await (c.env as { GREETING: { hello(name: string): Promise<string> } }).GREETING.hello('Void'),
}));
