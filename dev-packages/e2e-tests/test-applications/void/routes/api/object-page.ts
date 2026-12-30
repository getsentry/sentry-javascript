import { defineHandler } from 'void';
import NativeCounter from '../../durable-objects/native-counter';

export const GET = defineHandler(() => NativeCounter.get('global').fetch('https://object/page'));
