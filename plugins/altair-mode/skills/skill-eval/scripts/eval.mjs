import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const text = value => typeof value === 'string' && value.trim().length > 0;
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const fileChecks = ['file_contains', 'file_excludes', 'file_unchanged'];
const toolChecks = ['tool_called', 'tool_not_called'];

function requireThat(ok, message) {
  if (!ok) throw new Error(message);
}

// Use only portable paths and regular files, including when scoring agent output.
function parts(path) {
  requireThat(text(path) && path.split('/').every(part => part && !/[. ]$|[\\:\x00-\x1f]/.test(part)), 'Invalid relative path: ' + path);
  return path.split('/');
}

function read(root, path) {
  let current = root;
  for (const part of parts(path)) {
    current = join(current, part);
    requireThat(!lstatSync(current).isSymbolicLink(), 'Refusing link: ' + path);
  }
  requireThat(lstatSync(current).isFile(), 'Expected regular file: ' + path);
  return readFileSync(current);
}

function inputs(root, item) {
  const files = new Map();
  const names = new Set();
  for (const source of item.files) {
    const [folder, filesDir, fixture, ...rest] = parts(source);
    requireThat(folder === 'evals' && filesDir === 'files' && fixture && rest.length, 'Expected evals/files/<fixture>/<path>');
    if (rest.at(-1) === 'AGENTS.fixture.md') rest[rest.length - 1] = 'AGENTS.md';
    const path = rest.join('/');
    requireThat(!names.has(path.toLowerCase()), 'Duplicate fixture destination: ' + path);
    names.add(path.toLowerCase());
    files.set(path, read(root, source));
  }
  return files;
}

export function loadSuite(directory) {
  const root = resolve(directory);
  const suite = JSON.parse(read(root, 'evals/evals.json').toString('utf8'));
  requireThat(suite.skill_name === basename(root) && Array.isArray(suite.evals) && suite.evals.length, 'Invalid skill_name or empty evals');
  const ids = new Set();
  for (const item of suite.evals) {
    requireThat(Number.isSafeInteger(item.id) && item.id > 0 && !ids.has(item.id), 'Invalid or duplicate id: ' + item.id);
    ids.add(item.id);
    requireThat(text(item.prompt) && text(item.expected_output) && Array.isArray(item.files) &&
      Array.isArray(item.expectations) && item.expectations.length && item.expectations.every(text) &&
      (item.setup === undefined || text(item.setup)) && (item.checks === undefined || Array.isArray(item.checks)), 'Invalid case ' + item.id);
    const files = inputs(root, item);
    for (const check of item.checks ?? []) {
      requireThat(check.critical === undefined || typeof check.critical === 'boolean', 'Invalid critical flag');
      if (fileChecks.includes(check.type)) {
        parts(check.path);
        requireThat(check.type === 'file_unchanged' ? files.has(check.path) : text(check.text), 'Missing baseline or text: ' + check.path);
      } else requireThat(toolChecks.includes(check.type) && text(check.tool), 'Invalid check: ' + check.type);
    }
  }
  return suite;
}

function signature(item, files) {
  const hash = createHash('sha256').update(JSON.stringify(item));
  for (const [path, bytes] of files) hash.update(JSON.stringify([path, bytes.length])).update(bytes);
  return hash.digest('hex');
}

export function prepare(directory, id, run) {
  const item = select(directory, id);
  const files = inputs(directory, item);
  mkdirSync(run); // Exclusive. Never reuse a previous run or modify the source skill.
  const work = join(run, 'work');
  mkdirSync(work);
  for (const [path, bytes] of files) {
    mkdirSync(dirname(join(work, path)), { recursive: true });
    writeFileSync(join(work, path), bytes, { flag: 'wx' });
  }
  writeFileSync(join(run, 'prompt.txt'), item.prompt);
  writeFileSync(join(run, 'baseline.sha256'), signature(item, files));
  return { work, prompt: join(run, 'prompt.txt'), setup: item.setup };
}

function select(directory, id) {
  const item = loadSuite(directory).evals.find(test => test.id === id);
  requireThat(item, 'Unknown case: ' + id);
  return item;
}

function probe(check, work, files, review) {
  if (toolChecks.includes(check.type)) {
    const found = review.tools?.includes(check.tool);
    if (!found && review.traceComplete !== true) return null;
    return check.type === 'tool_called' ? found : !found;
  }
  let bytes;
  try { bytes = read(work, check.path); }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  if (check.type === 'file_unchanged') return bytes.equals(files.get(check.path));
  const found = bytes.toString('utf8').includes(check.text);
  return check.type === 'file_contains' ? found : !found;
}

export function score(directory, id, run, review = {}) {
  const item = select(directory, id);
  const files = inputs(directory, item);
  const work = join(run, 'work');
  const baseline = signature(item, files);
  requireThat(lstatSync(work).isDirectory() && read(run, 'baseline.sha256').toString() === baseline &&
    read(run, 'prompt.txt').toString() === item.prompt, 'Run input or suite changed');
  const { judgments = [], tools, traceComplete } = review;
  requireThat(Array.isArray(judgments) && judgments.length <= item.expectations.length &&
    (tools === undefined || (Array.isArray(tools) && tools.every(text))) &&
    (traceComplete === undefined || (typeof traceComplete === 'boolean' && tools !== undefined)), 'Invalid review');
  const results = (item.checks ?? []).map(check => ({ ...check, pass: probe(check, work, files, review) }));
  item.expectations.forEach((expectation, index) => {
    const row = judgments[index];
    if (row == null) results.push({ expectation, pass: null });
    else {
      requireThat(typeof row.pass === 'boolean' && text(row.evidence), 'Missing judgment or evidence at ' + (index + 1));
      results.push({ expectation, pass: row.pass, evidence: row.evidence });
    }
  });
  const failures = results.filter(row => row.pass === false);
  const pending = results.filter(row => row.pass === null).length;
  return { skill: basename(resolve(directory)), id, baseline,
    status: failures.length ? 'fail' : pending ? 'incomplete' : 'pass',
    criticalFailure: failures.some(row => row.critical), pending, results };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, directory, id, run, review] = process.argv.slice(2);
  try {
    let result;
    if (command === 'check' && directory && !id) result = loadSuite(directory).evals.map(item => item.id);
    else if (command === 'prepare' && run && !review) result = prepare(directory, Number(id), resolve(run));
    else if (command === 'score' && run) result = score(directory, Number(id), resolve(run), review ? json(review) : {});
    else throw new Error('Usage: eval.mjs check SKILL | prepare SKILL ID NEW_DIR | score SKILL ID RUN_DIR [REVIEW.json]');
    console.log(JSON.stringify(result, null, 2));
    if (result.status && result.status !== 'pass') process.exitCode = result.status === 'fail' ? 1 : 2;
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
