import { isObjectLike } from '@sentry/core';

// The SDK converts the keys of embeddings inputs to snake_case, but sends a decision's `state`, `questions` and
// `answers` as written, so both spellings occur.
const MEDIA_PARTS: Record<string, { keys: string[]; fields: string[]; modality: string }> = {
  image_url: { keys: ['imageUrl', 'image_url'], fields: ['url'], modality: 'image' },
  video_url: { keys: ['videoUrl', 'video_url'], fields: ['url'], modality: 'video' },
  input_audio: { keys: ['inputAudio', 'input_audio'], fields: ['data'], modality: 'audio' },
  input_video: { keys: ['inputVideo', 'input_video'], fields: ['data'], modality: 'video' },
  input_file: { keys: ['inputFile', 'input_file'], fields: ['data'], modality: 'document' },
  file: { keys: ['file'], fields: ['fileData', 'file_data'], modality: 'document' },
};

// Media can sit anywhere in a decision, for example in the frames of an object in `state`.
const MAX_DEPTH = 20;

/**
 * Records a media part by its type, and by its URL when it has one. The conventions require inline data, such as
 * base64 in a data URL, to be dropped.
 */
function toPart(part: Record<string, unknown>, media: { keys: string[]; fields: string[]; modality: string }): unknown {
  const source = media.keys.map(key => part[key]).find(isObjectLike) ?? {};
  const value = media.fields.map(field => source[field]).find((v): v is string => typeof v === 'string');
  if (value && /^https?:/.test(value)) {
    return { type: 'uri', modality: media.modality, uri: value };
  }
  const mimeType = /^data:([^;,]+)/.exec(value ?? '')?.[1];
  return mimeType
    ? { type: 'blob', modality: media.modality, mime_type: mimeType }
    : { type: 'blob', modality: media.modality };
}

/** Replaces every media part in a value, at any depth, with a part that has no inline data. */
export function withoutInlineMedia(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(item => withoutInlineMedia(item, depth + 1));
  }
  // The SDK sends values with `toJSON`, such as dates, as their JSON value, which a copy of their entries would lose.
  if (!isObjectLike(value) || typeof value.toJSON === 'function') {
    return value;
  }
  const media =
    typeof value.type === 'string' && Object.prototype.hasOwnProperty.call(MEDIA_PARTS, value.type)
      ? MEDIA_PARTS[value.type]
      : undefined;
  if (media) {
    return toPart(value, media);
  }
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, withoutInlineMedia(item, depth + 1)]));
}
