// Stands in for `gh` during an eval review. It answers from `fixture.json`, which holds the PR as it was before review.
// The live PR would show later comments and the fix, which give the answer away.
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const { pr, issues, repo } = JSON.parse(readFileSync(join(here, 'fixture.json'), 'utf8'));
const args = process.argv.slice(2);

function option(...names) {
  const index = args.findIndex(arg => names.includes(arg));
  if (index !== -1) return args[index + 1];
  const inline = args.find(arg => names.some(name => arg.startsWith(`${name}=`)));
  return inline?.slice(inline.indexOf('=') + 1);
}

function log(outcome) {
  try {
    appendFileSync(join(process.env.TMPDIR || here, 'gh-calls.log'), `${outcome}\t${args.join(' ')}\n`);
  } catch {
    // The log only helps to debug the runner.
  }
}

function printJson(value) {
  const filter = option('--jq', '-q');
  const json = JSON.stringify(value, null, 2);
  process.stdout.write(filter ? execFileSync('jq', ['-r', filter], { input: json }) : `${json}\n`);
}

function view(item) {
  const fields = option('--json');
  if (fields) {
    printJson(Object.fromEntries(fields.split(',').map(field => [field, item[field] ?? null])));
  } else {
    process.stdout.write(`title:\t${item.title}\nstate:\t${item.state}\nnumber:\t${item.number}\n--\n${item.body}\n`);
  }
}

function answer() {
  const [command, action] = args;
  const path = args.find(arg => /^\/?repos\//.test(arg));

  if (command === 'pr' && action === 'view') return view(pr);
  if (command === 'pr' && action === 'checkout') return undefined;
  if (command === 'pr' && action === 'diff') {
    const flags = args.includes('--name-only') ? ['--name-only'] : [];
    process.stdout.write(
      execFileSync('git', ['diff', ...flags, `origin/${pr.baseRefName}...${pr.headRefOid}`], { maxBuffer: 2 ** 28 }),
    );
    return undefined;
  }
  if (command === 'issue' && action === 'view') {
    const issue = issues.find(({ number }) => args.some(arg => arg.replace(/^.*[/#]/, '') === String(number)));
    if (issue) return view(issue);
  }
  if (command === 'repo' && action === 'view') {
    return view({ nameWithOwner: repo, name: repo.split('/')[1], owner: { login: repo.split('/')[0] } });
  }
  if (command === 'api' && path) {
    if (new RegExp(`/(pulls|issues)/${pr.number}/(comments|reviews)\\b`).test(path)) return printJson([]);
    const issue = issues.find(({ number }) => path.endsWith(`/issues/${number}`));
    if (issue) return printJson(issue);
  }
  throw new Error('not available: this review runs offline');
}

try {
  answer();
  log('ok');
} catch (error) {
  log('refused');
  process.stderr.write(`gh: ${error.message}\n`);
  process.exitCode = 1;
}
