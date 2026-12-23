export default {
  async fetch() {
    throw new Error('Test error');
  },
} satisfies ExportedHandler;
