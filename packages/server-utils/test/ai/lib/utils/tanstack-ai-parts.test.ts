import { describe, expect, it } from 'vitest';
import { toGenAiPart } from '../../../../src/ai/tanstack-ai/utils';

describe('toGenAiPart', () => {
  it.each([
    [
      'a URL as a uri part',
      { type: 'image', source: { type: 'url', value: 'https://example.com/cat.png', mimeType: 'image/png' } },
      { type: 'uri', modality: 'image', mime_type: 'image/png', uri: 'https://example.com/cat.png' },
    ],
    [
      'a data URL as a blob part with the MIME type of the URL',
      { type: 'audio', source: { type: 'url', value: 'data:audio/wav;base64,AAAA' } },
      { type: 'blob', modality: 'audio', mime_type: 'audio/wav' },
    ],
    [
      'a provider file handle as a file part',
      { type: 'document', source: { type: 'file', value: 'file-abc123', mimeType: 'application/pdf' } },
      { type: 'file', modality: 'document', mime_type: 'application/pdf', file_id: 'file-abc123' },
    ],
  ])('records %s', (_, part, expected) => {
    expect(toGenAiPart(part)).toEqual(expected);
  });
});
