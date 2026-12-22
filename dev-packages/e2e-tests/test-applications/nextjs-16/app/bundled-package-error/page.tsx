import OpenAI from 'openai';

export const dynamic = 'force-dynamic';

// The bundled package calls this method, so the stack trace has frames of the app and of the package.
class FailingClient extends OpenAI {
  protected async prepareRequest(): Promise<void> {
    throw new Error('Error in a callback of a bundled package');
  }
}

export default async function Page() {
  await new FailingClient({ apiKey: 'mock-api-key' }).get('/');

  return <p>Unreachable</p>;
}
