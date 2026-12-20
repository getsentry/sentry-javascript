import difflib
import json
import os
from pathlib import Path
import shutil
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
        outputs[variant] = {'lockfile': lockfile, 'manifest': manifest}
        row = {'app': app, 'variant': variant, 'sample': sample, 'seconds': elapsed}
        rows.append(row)
        print('OTEL_BATCH_TIMING ' + json.dumps(row), flush=True)
    if outputs['before']['lockfile'] != outputs['after']['lockfile']:
        print(''.join(difflib.unified_diff(outputs['before']['lockfile'].splitlines(True), outputs['after']['lockfile'].splitlines(True), fromfile='before', tofile='after'))[:12000], flush=True)
        raise AssertionError(f'Lockfiles differ for {app}, sample {sample}')
    assert outputs['before']['manifest'] == outputs['after']['manifest'], f'Manifests differ for {app}, sample {sample}'
    print(f'OTEL_BATCH_EQUIVALENCE app={app} sample={sample} lockfile=identical manifest=identical', flush=True)
    # The stores are deliberately independent, including across samples.
    for variant in ['before', 'after']:
        shutil.rmtree(Path(os.environ['RUNNER_TEMP']) / f'otel-store-{variant}-{sample}')

before = statistics.median(row['seconds'] for row in rows if row['variant'] == 'before')
after = statistics.median(row['seconds'] for row in rows if row['variant'] == 'after')
summary = {'app': app, 'before': before, 'after': after, 'saved': before - after, 'samples': 3, 'identical_lockfiles': True}
print('OTEL_BATCH_RESULT ' + json.dumps(summary), flush=True)
(results / 'results.json').write_text(json.dumps({'summary': summary, 'samples': rows}, indent=2))
