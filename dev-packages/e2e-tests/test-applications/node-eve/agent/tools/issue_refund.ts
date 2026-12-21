import { defineTool } from 'eve/tools';
import { always } from 'eve/tools/approval';
import { z } from 'zod';

export default defineTool({
  description: 'Refund an order. Call this when asked to refund an order.',
  inputSchema: z.object({ orderId: z.string().min(1) }),
  approval: always(),
  async execute({ orderId }) {
    return { orderId, refund: 'issued' };
  },
});
