import { isObjectLike } from '@sentry/core';

const MEDIA_PARTS: Record<string, { key: string; field: string; modality: string }> = {
  image_url: { key: 'imageUrl', field: 'url', modality: 'image' },
  video_url: { key: 'videoUrl', field: 'url', modality: 'video' },
  input_audio: { key: 'inputAudio', field: 'data', modality: 'audio' },
  input_video: { key: 'inputVideo', field: 'data', modality: 'video' },
  input_file: { key: 'inputFile', field: 'data', modality: 'document' },
  file: { key: 'file', field: 'fileData', modality: 'document' },
};

/**
 * Records a media part of a request by its type, and by its URL when it has one. The conventions require inline
 * data, such as base64 in a data URL, to be dropped.
 */
function toPart(part: unknown): unknown {
  if (!isObjectLike(part) || typeof part.type !== 'string' || !(part.type in MEDIA_PARTS)) {
    return part;
  }
  // oxlint-disable-next-line typescript/no-non-null-assertion -- `part.type` is a key of `MEDIA_PARTS`
  const { key, field, modality } = MEDIA_PARTS[part.type]!;
  const media = isObjectLike(part[key]) ? part[key] : {};
  const value = typeof media[field] === 'string' ? media[field] : undefined;
  if (field === 'url' && value && !value.startsWith('data:')) {
    return { type: 'uri', modality, uri: value };
  }
  const mimeType = /^data:([^;,]+)/.exec(value ?? '')?.[1];
  return mimeType ? { type: 'blob', modality, mime_type: mimeType } : { type: 'blob', modality };
}

/** Maps the media parts of a list of messages, of parts, or of embeddings inputs with `content`. */
export function withoutInlineMedia(items: unknown): unknown {
  if (!Array.isArray(items)) {
    return items;
  }
  return items.map(item =>
    isObjectLike(item) && Array.isArray(item.content) ? { ...item, content: item.content.map(toPart) } : toPart(item),
  );
}
