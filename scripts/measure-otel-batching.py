import difflib
import json
import os
from pathlib import Path
import shutil
import shlex
import statistics
import subprocess
import time

root = Path(os.environ['GITHUB_WORKSPACE'])
e2e = root / 'dev-packages/e2e-tests'
app = os.environ['TEST_APPLICATION']
original = e2e / 'test-applications' / app
target = Path(os.environ['RUNNER_TEMP']) / 'test-application'
results = Path(os.environ['RUNNER_TEMP']) / 'otel-batching-results'
results.mkdir(exist_ok=True)
before_scripts = json.loads((root / 'scripts/otel-batching-before.json').read_text())
after_script = json.loads((original / 'package.json').read_text())['scripts']['test:build:otel-v2']
scripts = {'before': before_scripts[app], 'after': after_script}
added = before_scripts[app].split(' && pnpm add ', 1)[1].split(' && pnpm dedupe', 1)[0]
requested_ranges = dict(argument.rsplit('@', 1) for argument in shlex.split(added))
yaml_parser = "const fs = require('node:fs'); const { createRequire } = require('node:module'); const { parseAllDocuments } = createRequire(require.resolve('nx/package.json'))('yaml'); console.log(JSON.stringify(parseAllDocuments(fs.readFileSync(process.argv[1], 'utf8')).map(doc => { if (doc.errors.length) throw doc.errors[0]; return doc.toJS(); })));"
rows = []

for sample in range(1, 4):
    outputs = {}
    for variant in (['before', 'after'] if sample % 2 else ['after', 'before']):
        shutil.rmtree(target, ignore_errors=True)
        with (results / f'{variant}-{sample}-prepare.log').open('w') as log:
            subprocess.run(['node', 'ciCopyToTemp.mjs', str(original), str(target)], cwd=e2e, stdout=log, stderr=subprocess.STDOUT, check=True)
            subprocess.run(['node', 'ciPnpmOverrides.mjs', str(target), str(e2e / 'packed')], cwd=e2e, stdout=log, stderr=subprocess.STDOUT, check=True)
        manifest_path = target / 'package.json'
        manifest = json.loads(manifest_path.read_text())
        manifest['scripts']['test:build:otel-v2'] = scripts[variant]
        manifest_path.write_text(json.dumps(manifest, indent=2) + '\n')
        store = Path(os.environ['RUNNER_TEMP']) / f'otel-store-{variant}-{sample}'
        assert not store.exists(), store
        env = dict(os.environ, pnpm_config_store_dir=str(store))
        actual_store = subprocess.check_output(['pnpm', 'store', 'path'], cwd=target, env=env, text=True).strip().splitlines()[-1]
        assert actual_store.startswith(str(store)), actual_store
        prefix = scripts[variant].split(' && pnpm dedupe', 1)[0] + ' && pnpm dedupe'
        start = time.perf_counter()
        with (results / f'{variant}-{sample}-install.log').open('w') as log:
            subprocess.run(['bash', '-eo', 'pipefail', '-c', prefix], cwd=target, env=env, stdout=log, stderr=subprocess.STDOUT, check=True, timeout=300)
        elapsed = time.perf_counter() - start
        lockfile = (target / 'pnpm-lock.yaml').read_text()
        (results / f'{variant}-{sample}-lock.yaml').write_text(lockfile)
        manifest = json.loads(manifest_path.read_text())
        manifest['scripts'].pop('test:build:otel-v2')
        parsed = json.loads(subprocess.check_output(['node', '-e', yaml_parser, str(target / 'pnpm-lock.yaml')], cwd=root, text=True))
        outputs[variant] = {'lockfile': lockfile, 'graph': parsed, 'manifest': manifest}
        row = {'app': app, 'variant': variant, 'sample': sample, 'seconds': elapsed}
        rows.append(row)
        print('OTEL_BATCH_TIMING ' + json.dumps(row), flush=True)
    before_output = outputs['before']
    after_output = outputs['after']
    before_deps = before_output['graph'][-1]['importers']['.']['dependencies']
    after_deps = after_output['graph'][-1]['importers']['.']['dependencies']
    for name, requested in requested_ranges.items():
        before_entry = before_deps[name]
        after_entry = after_deps[name]
        assert before_entry['version'] == after_entry['version'], f'Resolved version changed for {name}'
        allowed_before = {requested}
        if requested.startswith('^'):
            allowed_before.add('^' + before_entry['version'].split('(', 1)[0])
        assert before_entry['specifier'] in allowed_before, (name, before_entry)
        assert after_entry['specifier'] == requested, (name, after_entry)
        assert before_output['manifest']['dependencies'][name] == before_entry['specifier']
        assert after_output['manifest']['dependencies'][name] == requested
        before_entry['specifier'] = requested
        before_output['manifest']['dependencies'][name] = requested
    if before_output['graph'] != after_output['graph']:
        print(''.join(difflib.unified_diff(before_output['lockfile'].splitlines(True), after_output['lockfile'].splitlines(True), fromfile='before', tofile='after'))[:12000], flush=True)
        raise AssertionError(f'Resolved dependency graphs differ for {app}, sample {sample}')
    assert before_output['manifest'] == after_output['manifest'], f'Unexpected manifest differences for {app}, sample {sample}'
    print(f'OTEL_BATCH_EQUIVALENCE app={app} sample={sample} resolved_graph=identical requested_ranges=preserved', flush=True)
    # The stores are deliberately independent, including across samples.
    for variant in ['before', 'after']:
        shutil.rmtree(Path(os.environ['RUNNER_TEMP']) / f'otel-store-{variant}-{sample}')

before = statistics.median(row['seconds'] for row in rows if row['variant'] == 'before')
after = statistics.median(row['seconds'] for row in rows if row['variant'] == 'after')
summary = {'app': app, 'before': before, 'after': after, 'saved': before - after, 'samples': 3, 'identical_resolved_graphs': True}
print('OTEL_BATCH_RESULT ' + json.dumps(summary), flush=True)
(results / 'results.json').write_text(json.dumps({'summary': summary, 'samples': rows}, indent=2))
