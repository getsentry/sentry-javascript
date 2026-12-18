import * as fs from 'node:fs';
import * as path from 'node:path';

// The build contains the code of these packages (see `rollup.npm.config.mjs`), so users do not install them. Copy
// the declaration files that our own types reach, and point the imports at the copies.
const BUNDLED_PACKAGES = ['node', 'opentelemetry', 'server-runtime-injection', 'server-utils'];

// Comments are matched first and kept as they are, so that `@example` code in JSDoc is not rewritten.
const SPECIFIER =
  /\/\*[\s\S]*?\*\/|\/\/[^\n]*|(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*|\bdeclare module\s+)(['"])([^'"]+)\2/g;
// `/// <reference>` directives are not comments to TypeScript, so the check below must see them.
const COMMENT = /\/\*[\s\S]*?\*\/|(?<!\/)\/\/(?!\/\s*<reference)[^\n]*/g;
const BUNDLED_SPECIFIER = new RegExp(`['"]@sentry/(${BUNDLED_PACKAGES.join('|')})(/[^'"]*)?['"]`);

type ExportTarget = string | { [condition: string]: ExportTarget };

function findTypes(target: ExportTarget | undefined): string | undefined {
  if (!target || typeof target === 'string') {
    return undefined;
  }
  return typeof target.types === 'string' ? target.types : findTypes(target.import);
}

/**
 * Copies the declaration files of the bundled packages that the types in `typesDir` reach into
 * `typesDir/vendored/<package>/`, and points the imports at the copies. Returns the number of copied files.
 */
export function bundleTypes(typesDir: string, packagesDir: string): number {
  function resolveBundledTypes(specifier: string): string | undefined {
    const [, name, subpath = ''] = /^@sentry\/([^/]+)(\/.*)?$/.exec(specifier) || [];
    if (!name || !BUNDLED_PACKAGES.includes(name)) {
      return undefined;
    }
    const packageDir = path.join(packagesDir, name);
    const { exports } = JSON.parse(fs.readFileSync(path.join(packageDir, 'package.json'), 'utf8')) as {
      exports: Record<string, ExportTarget>;
    };
    const types = findTypes(exports[`.${subpath}`]);
    if (!types) {
      throw new Error(`Cannot find the types of "${specifier}".`);
    }
    return path.join(packageDir, types);
  }

  function resolveRelativeTypes(specifier: string, fromFile: string): string {
    const base = path.resolve(path.dirname(fromFile), specifier);
    const file = [`${base}.d.ts`, path.join(base, 'index.d.ts'), base.replace(/\.js$/, '.d.ts')].find(
      candidate => candidate.endsWith('.d.ts') && fs.existsSync(candidate),
    );
    if (!file) {
      throw new Error(`Cannot resolve "${specifier}" from ${fromFile}.`);
    }
    return file;
  }

  /** Our own files stay in place. `packages/<name>/build/types/x.d.ts` becomes `vendored/<name>/x.d.ts`. */
  function getOutputFile(file: string): string {
    if (file.startsWith(typesDir + path.sep)) {
      return file;
    }
    const [name = '', , , ...rest] = path.relative(packagesDir, file).split(path.sep);
    return path.join(typesDir, 'vendored', name, ...rest);
  }

  fs.rmSync(path.join(typesDir, 'vendored'), { recursive: true, force: true });

  const queue = fs
    .readdirSync(typesDir, { recursive: true, encoding: 'utf8' })
    .filter(file => file.endsWith('.d.ts'))
    .map(file => path.join(typesDir, file));
  const seen = new Set(queue);

  for (const file of queue) {
    const outputFile = getOutputFile(file);
    const isCopy = outputFile !== file;

    let code = fs
      .readFileSync(file, 'utf8')
      .replace(SPECIFIER, (match, prefix: string | undefined, quote: string, id: string) => {
        if (prefix === undefined) {
          return match;
        }
        const target = id.startsWith('.') ? resolveRelativeTypes(id, file) : resolveBundledTypes(id);
        if (!target) {
          return match;
        }
        if (!seen.has(target)) {
          seen.add(target);
          queue.push(target);
        }
        const relative = path
          .relative(path.dirname(outputFile), getOutputFile(target))
          .replace(/\\/g, '/')
          .replace(/\.d\.ts$/, '');
        return `${prefix}${quote}${relative.startsWith('.') ? relative : `./${relative}`}${quote}`;
      });

    // A form of import that `SPECIFIER` does not know (for example `/// <reference types>`) would keep pointing at a
    // package that users do not install.
    const leftover = BUNDLED_SPECIFIER.exec(code.replace(COMMENT, ''));
    if (leftover) {
      throw new Error(`${leftover[0]} in ${file} still points at a bundled package.`);
    }

    if (isCopy) {
      code = code.replace(/\n?\/\/# sourceMappingURL=.*\s*$/, '\n');
      fs.mkdirSync(path.dirname(outputFile), { recursive: true });
    }
    fs.writeFileSync(outputFile, code);
  }

  return queue.filter(file => getOutputFile(file) !== file).length;
}
