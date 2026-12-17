import { describe, expect, test } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * These packages publish `src/` and leave `sourcesContent` out of their source maps
 * (`makeOmitSourcesContentPlugin`). Such a map shows no sources if `src/` is not in the package.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PACKAGES_DIR = path.join(__dirname, '../../../packages');
const BUILDS = ['cjs', 'esm', 'esm-flat'];

interface SourceMap {
  sources: string[];
  sourcesContent?: (string | null)[];
}

interface BuiltMap {
  file: string;
  /** Whether each source is a `.ts` file in the `src/` folder of the package. */
  allSourcesInSrc: boolean;
  /** How many of its sources the map embeds. */
  content: 'none' | 'partial' | 'full';
}

function contentOf({ sources, sourcesContent }: SourceMap): BuiltMap['content'] {
  if (sourcesContent === undefined) {
    return 'none';
  }

  return sourcesContent.length === sources.length && !sourcesContent.includes(null) ? 'full' : 'partial';
}

function readBuiltMaps(packageName: string): BuiltMap[] {
  const packageDir = path.join(PACKAGES_DIR, packageName);
  const srcDir = path.join(packageDir, 'src') + path.sep;

  return BUILDS.flatMap(build => {
    const buildDir = path.join(packageDir, 'build', build);

    return fs
      .readdirSync(buildDir, { recursive: true, encoding: 'utf8' })
      .filter(file => file.endsWith('.js.map'))
      .map(file => {
        const mapFile = path.join(buildDir, file);
        const map = JSON.parse(fs.readFileSync(mapFile, 'utf8')) as SourceMap;
        const allSourcesInSrc = map.sources.every(source => {
          const sourceFile = path.resolve(path.dirname(mapFile), source);
          return sourceFile.startsWith(srcDir) && sourceFile.endsWith('.ts') && fs.existsSync(sourceFile);
        });

        return { file: path.relative(packageDir, mapFile), allSourcesInSrc, content: contentOf(map) };
      });
  });
}

describe.each(['core', 'node', 'opentelemetry', 'server-utils'])('@sentry/%s', packageName => {
  test('publishes the `src/` files that its source maps point to', () => {
    const packageJson = fs.readFileSync(path.join(PACKAGES_DIR, packageName, 'package.json'), 'utf8');

    const { files } = JSON.parse(packageJson) as { files: string[] };

    expect(files).toContain('/src/**/*.ts');
  });

  test('omits `sourcesContent` from maps whose sources are all in `src/`', () => {
    const maps = readBuiltMaps(packageName).filter(map => map.allSourcesInSrc);

    const withContent = maps.filter(map => map.content !== 'none').map(map => map.file);

    expect(maps.length).toBeGreaterThan(0);
    expect(withContent).toEqual([]);
  });
});

// rspack and some Rollup plugins lose sources if single `sourcesContent` entries are `null`.
test('@sentry/server-utils keeps the full `sourcesContent` in maps with bundled dependencies', () => {
  const maps = readBuiltMaps('server-utils').filter(map => !map.allSourcesInSrc);

  const withoutFullContent = maps.filter(map => map.content !== 'full').map(map => map.file);

  expect(maps.length).toBeGreaterThan(0);
  expect(withoutFullContent).toEqual([]);
});
