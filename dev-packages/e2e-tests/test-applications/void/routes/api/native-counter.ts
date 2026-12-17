import { defineHandler } from 'void';
import NativeCounter from '../../durable-objects/native-counter';

export const GET = defineHandler(async () => ({ count: await NativeCounter.get('global').increment() }));
