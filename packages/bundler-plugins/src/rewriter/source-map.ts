import { decode, encode, type SourceMapSegment } from '@jridgewell/sourcemap-codec';
import { stripUrlQueryAndFragment } from '@sentry/core';
import type MagicString from 'magic-string';
import { SourceMap } from 'magic-string';
import { type BaseNode, walk } from './ast';

/**
 * The map of a rewritten module. `namesFrom` is the module's AST. With it,
 * the map gets the names of the identifiers it has segments for.
 */
export function generateMap(ms: MagicString, code: string, id: string, namesFrom?: unknown): SourceMap {
  // No `file`, because magic-string would then make `source` relative to it
  // and drop the directory from `sources`.
  const options = { source: stripUrlQueryAndFragment(id), includeContent: true, hires: true };
  if (!namesFrom) return ms.generateMap(options);

  const map = ms.generateDecodedMap(options);
  const namesByOffset = identifierNamesByOffset(namesFrom);
  const lineOffsets = [0];
  for (let i = code.indexOf('\n'); i !== -1; i = code.indexOf('\n', i + 1)) {
    lineOffsets.push(i + 1);
  }

  const nameIndices = new Map<string, number>();
  for (const line of map.mappings) {
    for (let i = 0; i < line.length; i++) {
      const segment = line[i];
      if (segment?.length !== 4) continue;

      const [generatedColumn, sourceIndex, sourceLine, sourceColumn] = segment;
      const name = namesByOffset.get((lineOffsets[sourceLine] ?? NaN) + sourceColumn);
      if (name === undefined) continue;

      let nameIndex = nameIndices.get(name);
      if (nameIndex === undefined) {
        nameIndex = map.names.push(name) - 1;
        nameIndices.set(name, nameIndex);
      }
      line[i] = [generatedColumn, sourceIndex, sourceLine, sourceColumn, nameIndex];
    }
  }

  return new SourceMap(map);
}

function identifierNamesByOffset(ast: unknown): Map<number, string> {
  const names = new Map<number, string>();
  walk(ast, node => {
    const { name } = node as BaseNode & { name?: unknown };
    const isIdentifier = node.type === 'Identifier' || node.type === 'JSXIdentifier';
    if (isIdentifier && typeof name === 'string' && typeof node.start === 'number') {
      names.set(node.start, name);
    }
  });
  return names;
}

/** A source map as one loader hands it to the next. */
export interface RawSourceMap {
  version: number;
  mappings: string;
  names?: string[];
  [key: string]: unknown;
}

type Segment = SourceMapSegment;

/**
 * The map from the output of a rewrite to the sources of `inputMap`, which
 * is the map of the code that the rewrite got. `undefined` when one of the
 * two is not a plain version 3 map.
 */
export function composeSourceMaps(map: unknown, inputMap: unknown): RawSourceMap | undefined {
  const outer = asRawMap(map);
  const input = asRawMap(inputMap);
  if (!outer || !input) return undefined;

  const inputLines = decode(input.mappings);
  const names: string[] = [];
  const nameIndices = new Map<string, number>();

  const mappings = decode(outer.mappings).map(line => {
    const composed: Segment[] = [];
    let previous: Segment | undefined;
    for (const segment of line) {
      const [column, , sourceLine, sourceColumn, nameIndex] = segment;
      if (column === undefined || sourceLine === undefined || sourceColumn === undefined) continue;

      const traced = traceSegment(inputLines[sourceLine], sourceColumn);
      const [, source, originalLine, originalColumn, originalName] = traced ?? [];
      if (source === undefined || originalLine === undefined || originalColumn === undefined) {
        // Code that the input map gives no source for.
        if (previous && previous.length > 1) composed.push((previous = [column]));
        continue;
      }
      if (previous?.[1] === source && previous[2] === originalLine && previous[3] === originalColumn) continue;

      const name = originalName !== undefined ? input.names?.[originalName] : outer.names?.[nameIndex ?? -1];
      let index = name === undefined ? undefined : nameIndices.get(name);
      if (name !== undefined && index === undefined) {
        index = names.push(name) - 1;
        nameIndices.set(name, index);
      }
      previous =
        index === undefined
          ? [column, source, originalLine, originalColumn]
          : [column, source, originalLine, originalColumn, index];
      composed.push(previous);
    }
    return composed;
  });

  return { ...input, names, mappings: encode(mappings) };
}

function asRawMap(map: unknown): RawSourceMap | undefined {
  let candidate = map;
  if (typeof candidate === 'string') {
    try {
      candidate = JSON.parse(candidate);
    } catch {
      return undefined;
    }
  }
  const { version, mappings } = (candidate ?? {}) as Partial<RawSourceMap>;
  return version === 3 && typeof mappings === 'string' ? (candidate as RawSourceMap) : undefined;
}

/** The last segment of a line that starts at or before `column`. */
function traceSegment(line: Segment[] | undefined, column: number): Segment | undefined {
  if (!line) return undefined;
  let low = 0;
  let high = line.length - 1;
  let found: Segment | undefined;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const segment = line[middle] as Segment;
    if (segment[0] <= column) {
      found = segment;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return found;
}
