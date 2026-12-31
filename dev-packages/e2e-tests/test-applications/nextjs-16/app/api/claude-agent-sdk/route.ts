import { query } from '@anthropic-ai/claude-agent-sdk';
import { NextResponse } from 'next/server';
import { spawnFakeClaude } from '../../../lib/fake-claude';

export const dynamic = 'force-dynamic';

export async function GET() {
  const q = query({
    prompt: 'Use the Read tool to read a.txt, then reply with only its first word.',
    options: {
      model: 'claude-haiku-5-5',
      // Skips the lookup of the SDK's native CLI binary; the fake CLI runs in-process instead.
      pathToClaudeCodeExecutable: 'fake-claude',
      spawnClaudeCodeProcess: spawnFakeClaude,
    },
  });

  let result: string | undefined;
  for await (const message of q) {
    if (message.type === 'result' && message.subtype === 'success') {
      result = message.result;
    }
  }

  return NextResponse.json({ result });
}
