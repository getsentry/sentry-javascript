import * as Sentry from '@sentry/node';
import { generateAudio, generateImage, generateSpeech, generateTranscription, summarize } from '@tanstack/ai';

const usage = { promptTokens: 10, completionTokens: 5, totalTokens: 15 };

await Sentry.startSpan({ name: 'main' }, async () => {
  await summarize({
    adapter: {
      name: 'openai',
      model: 'summary-model',
      async summarize() {
        return { id: 'summary-1', model: 'summary-model-1', summary: 'A short text.', usage };
      },
    },
    text: 'A long text.',
  });

  await generateImage({
    adapter: {
      name: 'openai',
      model: 'image-model',
      async generateImages() {
        return {
          id: 'image-1',
          model: 'image-model-1',
          images: [{ url: 'https://example.com/out.png' }, { b64Json: 'AAAA' }],
          usage,
        };
      },
    },
    prompt: [
      { type: 'text', content: 'Paint this guitar red.' },
      { type: 'image', source: { type: 'url', value: 'https://example.com/in.png', mimeType: 'image/png' } },
    ],
  });

  await generateSpeech({
    adapter: {
      name: 'openai',
      model: 'speech-model',
      async generateSpeech() {
        return { id: 'speech-1', model: 'speech-model-1', audio: 'AAAA', format: 'mp3', contentType: 'audio/mpeg' };
      },
    },
    text: 'Hello there.',
  });

  await generateTranscription({
    adapter: {
      name: 'openai',
      model: 'transcription-model',
      async transcribe() {
        return { id: 'transcription-1', model: 'transcription-model-1', text: 'Hello there.' };
      },
    },
    audio: 'data:audio/wav;base64,AAAA',
    prompt: 'A greeting.',
  });

  await generateAudio({
    adapter: {
      name: 'elevenlabs',
      model: 'audio-model',
      async generateAudio() {
        return {
          id: 'audio-1',
          model: 'audio-model-1',
          audio: { url: 'https://example.com/out.mp3', contentType: 'audio/mpeg' },
        };
      },
    },
    prompt: 'Rain on a tin roof.',
  });
});
