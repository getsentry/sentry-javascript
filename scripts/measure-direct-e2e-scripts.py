import hashlib
import json
import os
from pathlib import Path
import shutil
import statistics
import subprocess
import time

root = Path(os.environ['GITHUB_WORKSPACE'])
cwd = root / 'dev-packages/e2e-tests'
packed = cwd / 'packed'
target = Path(os.environ['RUNNER_TEMP']) / 'test-application'
rows = []

def digest(directory):
    result = {}
    for path in sorted(directory.rglob('*')):
        name = str(path.relative_to(directory))
        if path.is_symlink():
            result[name] = ('symlink', os.readlink(path))
        elif path.is_file():
            result[name] = ('file', hashlib.sha256(path.read_bytes()).hexdigest(), path.stat().st_mode & 0o777)
    return result

for app in ['node-express', 'nextjs-16', 'nuxt-4']:
    for sample in range(1, 11):
        outputs = {}
        for variant in (['before', 'after'] if sample % 2 else ['after', 'before']):
            shutil.rmtree(target, ignore_errors=True)
            shutil.rmtree(packed, ignore_errors=True)
            commands = [
                ('test:prepare', 'prepare.mjs', []),
                ('test:validate', 'validate-packed-tarball-setup.mjs', []),
                ('ci:copy-to-temp', 'ciCopyToTemp.mjs', [f'./test-applications/{app}', str(target)]),
                ('ci:pnpm-overrides', 'ciPnpmOverrides.mjs', [str(target), str(packed)]),
            ]
            durations = {}
            for script, file, args in commands:
                command = ['pnpm', 'run', script, *args] if variant == 'before' else ['node', file, *args]
                start = time.perf_counter()
                completed = subprocess.run(command, cwd=cwd, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
                elapsed = time.perf_counter() - start
                if completed.returncode:
                    print(completed.stdout, flush=True)
                    raise RuntimeError(f'{variant} {app} {script} failed: {completed.returncode}')
                durations[script] = elapsed
            outputs[variant] = {'app': digest(target), 'packed': digest(packed)}
            row = {'variant': variant, 'app': app, 'sample': sample, 'seconds': sum(durations.values()), 'steps': durations}
            rows.append(row)
            print('E2E_PREP_BENCHMARK ' + json.dumps(row), flush=True)
        assert outputs['before'] == outputs['after'], f'Output mismatch for {app} sample {sample}'
    app_rows = [r for r in rows if r['app'] == app]
    before = statistics.median(r['seconds'] for r in app_rows if r['variant'] == 'before')
    after = statistics.median(r['seconds'] for r in app_rows if r['variant'] == 'after')
    print('E2E_PREP_RESULT ' + json.dumps({'app': app, 'before': before, 'after': after, 'saved': before-after, 'samples': 10, 'outputs_equal': True}), flush=True)
Path(os.environ['RUNNER_TEMP'], 'e2e-prep-results.json').write_text(json.dumps(rows, indent=2))
