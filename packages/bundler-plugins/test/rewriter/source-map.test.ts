import MagicString from 'magic-string';
import { describe, expect, it } from 'vitest';
import { composeSourceMaps } from '../../src/rewriter/source-map';

const SOURCE = '// first\n// second\nconst value = compute(input);\nexport default value;\n';

describe('composeSourceMaps', () => {
  it('gives the same map as one rewrite with the edits of both steps', () => {
    const edit = (ms: MagicString, offset: number): void => {
      ms.remove(offset, offset + '// first\n'.length);
      ms.appendLeft(offset + SOURCE.indexOf('compute'), 'wrap(');
    };
    const secondEdit = (ms: MagicString, source: string): void => {
      ms.prepend('import { wrap } from "wrap";\n');
      ms.overwrite(
        source.indexOf('export default'),
        source.indexOf('export default') + 14,
        'export { value as default }; //',
      );
    };
    const mapOptions = { source: 'source.ts', includeContent: true, hires: true } as const;

    const first = new MagicString(SOURCE);
    edit(first, 0);
    const intermediate = first.toString();
    const second = new MagicString(intermediate);
    secondEdit(second, intermediate);

    const both = new MagicString(SOURCE);
    edit(both, 0);
    secondEdit(both, SOURCE);
    expect(both.toString()).toBe(second.toString());

    const composed = composeSourceMaps(
      second.generateMap({ ...mapOptions, source: 'intermediate.js' }),
      first.generateMap(mapOptions),
    );

    expect(composed).toEqual({ ...both.generateMap(mapOptions), mappings: both.generateMap(mapOptions).mappings });
  });

  it('keeps the sources and every other field of the input map', () => {
    const input = {
      version: 3,
      file: 'out.js',
      sourceRoot: '/root',
      sources: ['a.ts', 'b.ts'],
      sourcesContent: ['a', 'b'],
      names: ['original'],
      // Column 0 → `a.ts` 0:0. Column 4 → `b.ts` 2:1, with the name.
      mappings: 'AAAA,ICEEA',
    };
    const ms = new MagicString('aaaabbbb');
    ms.appendLeft(4, '__');

    const composed = composeSourceMaps(ms.generateMap({ hires: true, source: 'out.js' }), JSON.stringify(input));

    // `bbbb` moved two columns to the right.
    expect(composed).toEqual({ ...input, mappings: 'AAAA,MCEEA' });
  });

  it('takes a name from the map of the rewrite when the input map has none', () => {
    const input = { version: 3, sources: ['a.ts'], names: [], mappings: 'AAAA' };
    const outer = { version: 3, sources: ['out.js'], names: ['fromRewrite'], mappings: 'AAAAA' };

    expect(composeSourceMaps(outer, input)).toEqual({ ...input, names: ['fromRewrite'], mappings: 'AAAAA' });
  });

  it('keeps code without a source in the input map without a source', () => {
    // Column 0 has a source, column 2 has none, column 4 has a source again.
    const input = { version: 3, sources: ['a.ts'], names: [], mappings: 'AAAA,E,EAAE' };
    const ms = new MagicString('aabbcc');
    ms.prepend('_');

    const composed = composeSourceMaps(ms.generateMap({ hires: true }), input);

    expect(composed?.mappings).toBe('CAAA,E,EAAE');
  });

  it.each([
    ['the input map is not a map', { version: 3, mappings: 'AAAA' }, { input: true }],
    ['the input map is not JSON', { version: 3, mappings: 'AAAA' }, 'not json'],
    ['the input map has sections', { version: 3, mappings: 'AAAA' }, { version: 3, sections: [] }],
    ['the rewrite has no map', undefined, { version: 3, mappings: 'AAAA' }],
  ])('returns `undefined` when %s', (_name, map, inputMap) => {
    expect(composeSourceMaps(map, inputMap)).toBeUndefined();
  });
});
