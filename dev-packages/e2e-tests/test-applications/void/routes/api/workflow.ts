import { defineHandler } from 'void';
import Greet from '../../workflows/greet';

export const GET = defineHandler(async () => ({ id: (await Greet.create({ params: { name: 'Void' } })).id }));
