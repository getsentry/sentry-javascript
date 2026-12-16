type ModuleInfo = Record<string, string>;
interface PackageJson {
  name?: string;
  version?: string;
  dependencies?: ModuleInfo;
  devDependencies?: ModuleInfo;
}

interface CollectOptions {
  entryPath?: string;
  cwd?: string;
  /**
   * Paths of files the process has already loaded, such as the keys of the CommonJS module cache. Packages these files
   * belong to are added too, which covers transitive dependencies that are not in `package.json`.
   */
  loadedFiles?: string[];
}

/** Yields directories and gets back the `package.json` of each, so that the caller decides how to read the files. */
type PackageJsonReader<T> = Generator<string[], T, Array<PackageJson | undefined>>;

const NODE_MODULES = '/node_modules/';

/** Bounded, so that the reads do not fill up the thread pool that the app's own file system and DNS calls share. */
const MAX_PARALLEL_READS = 10;

/**
 * Returns the app's packages: the dependencies declared in its `package.json`, plus loaded packages. Each gets the exact
 * version that a bare import from the app resolves through `node_modules`, or its declared range otherwise.
 *
 * Blocks until all files are read. Use `collectInstalledModulesAsync` while an app is running.
 */
export function collectInstalledModules({
  readFile,
  ...options
}: CollectOptions & { readFile: (path: string) => string | undefined }): ModuleInfo {
  const collector = collect(options);
  let step = collector.next();
  while (!step.done) {
    step = collector.next(
      step.value.map(dir => {
        try {
          return parsePackageJson(readFile(join(dir, 'package.json')));
        } catch {
          return undefined;
        }
      }),
    );
  }
  return step.value;
}

/** Like `collectInstalledModules`, but does not block the event loop while it reads the files. */
export async function collectInstalledModulesAsync({
  readFile,
  ...options
}: CollectOptions & { readFile: (path: string) => Promise<string | undefined> }): Promise<ModuleInfo> {
  const read = async (dir: string): Promise<PackageJson | undefined> => {
    try {
      return parsePackageJson(await readFile(join(dir, 'package.json')));
    } catch {
      return undefined;
    }
  };

  const collector = collect(options);
  let step = collector.next();
  while (!step.done) {
    const dirs = step.value;
    const packages: Array<PackageJson | undefined> = [];
    for (let i = 0; i < dirs.length; i += MAX_PARALLEL_READS) {
      packages.push(...(await Promise.all(dirs.slice(i, i + MAX_PARALLEL_READS).map(read))));
    }
    step = collector.next(packages);
  }
  return step.value;
}

function parsePackageJson(content: string | undefined): PackageJson | undefined {
  return JSON.parse(content || 'null') || undefined;
}

function* collect({ entryPath, cwd, loadedFiles = [] }: CollectOptions): PackageJsonReader<ModuleInfo> {
  const entryDir = entryPath && dirname(toPosix(entryPath));
  const cwdDir = cwd && toPosix(cwd);
  // An entry file outside cwd usually belongs to a launcher, such as the AWS Lambda runtime.
  const app = yield* findApp(entryDir && cwdDir && !isIn(entryDir, cwdDir) ? [cwdDir, entryDir] : [entryDir, cwdDir]);
  const appRoot = app?.root;

  const resolveFrom =
    entryDir && appRoot && isIn(entryDir, appRoot) && !inNodeModules(entryDir)
      ? entryDir
      : appRoot || entryDir || cwdDir;
  const nodeModulesDirs = resolveFrom ? ancestors(resolveFrom).map(dir => join(dir, 'node_modules')) : [];

  const loadedPackages = new Map<string, string>();
  for (const file of loadedFiles) {
    const path = toPosix(file);
    const start = path.lastIndexOf(NODE_MODULES) + NODE_MODULES.length;
    const [first = '', second] = path.slice(start).split('/');
    const name = first.startsWith('@') ? `${first}/${second}` : first;
    const dir = path.slice(0, start) + name;
    if (start >= NODE_MODULES.length && !loadedPackages.has(dir) && nodeModulesDirs.some(d => isIn(path, d))) {
      loadedPackages.set(dir, name);
    }
  }

  const declared: ModuleInfo = { ...app?.pkg.dependencies, ...app?.pkg.devDependencies };
  const installed: ModuleInfo = {};
  const toResolve = new Set(Object.keys(declared));

  const loadedNames = [...loadedPackages.values()];
  (yield [...loadedPackages.keys()]).forEach((pkg, i) => {
    const name = loadedNames[i];
    const version = pkg?.version;
    if (name && version) {
      installed[name] = installed[name] || version;
      if (installed[name] !== version) {
        // pnpm and Bun stores can hold several versions of a package; prefer the one the app resolves.
        toResolve.add(name);
      }
    }
  });

  for (const dir of nodeModulesDirs) {
    const names = [...toResolve];
    if (!names.length) {
      break;
    }
    (yield names.map(name => join(dir, name))).forEach((pkg, i) => {
      const name = names[i];
      if (name && pkg?.version) {
        installed[name] = pkg.version;
        toResolve.delete(name);
      }
    });
  }

  return { ...declared, ...installed };
}

/** Skips start dirs inside `node_modules` and `package.json` files that only set fields like `"type"`. */
function* findApp(
  startDirs: Array<string | undefined>,
): PackageJsonReader<{ root: string; pkg: PackageJson } | undefined> {
  for (const startDir of startDirs) {
    if (startDir && !inNodeModules(startDir)) {
      for (const root of ancestors(startDir)) {
        const [pkg] = yield [root];
        if (pkg && (pkg.name || pkg.dependencies || pkg.devDependencies)) {
          return { root, pkg };
        }
      }
    }
  }
  return undefined;
}

function inNodeModules(dir: string): boolean {
  return `${dir}/`.includes(NODE_MODULES);
}

/** `dir` and its parents, up to the root. */
function ancestors(dir: string): string[] {
  const dirs = [dir];
  for (let parent = dirname(dir); parent !== dirs[dirs.length - 1]; parent = dirname(parent)) {
    dirs.push(parent);
  }
  return dirs;
}

// Minimal POSIX helpers: all paths are converted with `toPosix` first.
function dirname(path: string): string {
  const index = path.lastIndexOf('/');
  return index > 0 ? path.slice(0, index) : index === 0 ? '/' : path;
}

function join(dir: string, name: string): string {
  return dir.endsWith('/') ? dir + name : `${dir}/${name}`;
}

function isIn(path: string, dir: string): boolean {
  return path === dir || path.startsWith(dir.endsWith('/') ? dir : `${dir}/`);
}

function toPosix(path: string): string {
  return path.replace(/\\/g, '/');
}
