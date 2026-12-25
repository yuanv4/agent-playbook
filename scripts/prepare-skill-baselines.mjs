// Build isolated, offline comparisons using the same runner as skill-eval.
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { preparePlan } from '../skills/skill-eval/scripts/eval.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fixtures = join(repo, 'tests/fixtures/skill-baselines');
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const source = read(join(fixtures, 'sources.json'));
const comparisons = {
  upstream: ['N', 'U', 'L'],
  primary: ['P'],
  candidate: ['D'],
  transfer: ['N', 'U', 'D'],
};

function casesByName(group) {
  const file = group === 'transfer' ? 'transfer.json' : 'cases.json';
  return read(join(fixtures, file));
}

function put(path, data) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, data, { flag: 'wx' });
}

function original(root, name, path) {
  const { source: index, path: prefix, blobs } = source.files[name];
  const { repo: upstream } = source.sources[index];
  const data = readFileSync(join(root, upstream, prefix, path));
  const id = createHash('sha1').update('blob ' + data.length + '\0').update(data).digest('hex');
  if (id !== blobs[path]) throw new Error('Upstream blob mismatch: ' + name + '/' + path);
  return data;
}

function currentFiles(root) {
  if (!lstatSync(root).isDirectory()) throw new Error('Expected a skill directory');
  const found = [];
  function visit(path) {
    for (const file of readdirSync(join(root, path), { withFileTypes: true })) {
      if (!path && ['agents', 'evals'].includes(file.name)) continue;
      const relative = path + file.name;
      if (file.isDirectory()) visit(relative + '/');
      else if (file.isFile()) found.push(relative);
      else throw new Error('Refusing link or special file: ' + relative);
    }
  }
  visit('');
  if (!found.includes('SKILL.md')) throw new Error('Missing SKILL.md');
  return found.sort();
}

export function prepareComparison({ name, upstream, output, skills = join(repo, 'skills'), group = 'upstream' }) {
  if (!Object.hasOwn(source.targets, name)) throw new Error('Unknown comparison target: ' + name);
  if (!Object.hasOwn(comparisons, group)) throw new Error('Unknown comparison group: ' + group);
  const cases = casesByName(group)[name];
  if (!cases?.length) throw new Error('Missing cases: ' + name);
  // Do not expose the skill name in the no-guide worker's path.
  const index = Object.keys(source.targets).indexOf(name) + 1;
  const parent = join(output, String(index).padStart(2, '0'));
  if (existsSync(parent)) throw new Error('Output already exists: ' + parent);
  const local = join(skills, name);
  const direct = source.targets[name];
  if (group === 'primary' && direct.length < 2) throw new Error('No composite source: ' + name);
  const versions = Object.fromEntries(comparisons[group].map(id => [id, []]));
  const guides = { N: [], P: direct.slice(0, 1), U: direct, L: [name], D: [name] };
  const inputs = [];
  function add(id, mount, bytes) {
    const path = 'input/' + id + '/' + mount;
    versions[id].push({ path, mount });
    inputs.push([path, bytes]);
  }
  for (const id of Object.keys(versions)) {
    if (id === 'L' || id === 'D') {
      for (const file of currentFiles(local)) add(id, 'guide/' + name + '/' + file, readFileSync(join(local, file)));
      continue;
    }
    const targets = id === 'U' ? [...direct, ...(source.optional[name] ?? [])] : guides[id];
    for (const target of targets) {
      for (const file of Object.keys(source.files[target].blobs)) {
        add(id, 'guide/' + target + '/' + file, original(upstream, target, file));
      }
    }
  }
  const suite = { suite_name: name, evals: cases.map(({ prompt, expectations, files = {}, protect = [] }, i) => {
    const id = i + 1;
    const fixtures = Object.entries(files).map(([dest, content], j) => {
      const src = 'fixtures/' + id + '-' + j;
      inputs.push([src, content]);
      return { src, dest };
    });
    return { id, prompt, expected_output: expectations[0], expectations, files: fixtures,
      checks: protect.map(path => ({ type: 'file_unchanged', path, critical: true })) };
  }) };
  const plan = {
    experiment_id: group + '-' + name, seed: 'altair-20261223-' + name, repetitions: 1,
    subject: { kind: 'skill', name }, suite: { path: 'suite.json' },
    variants: Object.entries(versions).map(([id, resources]) => ({ id, resources })),
  };
  mkdirSync(output, { recursive: true });
  mkdirSync(parent);
  for (const [path, data] of inputs) put(join(parent, path), data);
  put(join(parent, 'suite.json'), JSON.stringify(suite, null, 2));
  const planPath = join(parent, 'plan.json');
  put(planPath, JSON.stringify(plan, null, 2));
  const experiment = join(parent, 'experiment');
  preparePlan(planPath, experiment);
  const { runs } = read(join(experiment, 'coordinator/manifest.json'));
  const queue = join(experiment, 'runs');
  put(join(queue, 'worker.md'), readFileSync(join(fixtures, 'worker.md')));
  for (const [id, run] of Object.entries(runs)) {
    const use = guides[run.variant_id];
    put(join(queue, id, 'load.txt'), use.map(key => 'work/guide/' + key + '/SKILL.md').join('\n') + '\n');
  }
  return experiment;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const flags = { '--primary-only': 'primary', '--candidate-only': 'candidate', '--transfer': 'transfer' };
  const group = Object.hasOwn(flags, args[0]) ? flags[args.shift()] : 'upstream';
  const upstream = group === 'candidate' ? undefined : args.shift();
  const [output, skills, ...names] = args;
  if (!output || (group !== 'candidate' && (!upstream || upstream.startsWith('--')))) {
    throw new Error('Usage: node scripts/prepare-skill-baselines.mjs [[--primary-only | --transfer] SOURCES | --candidate-only] OUT [SKILLS [NAME ...]]');
  }
  const available = Object.keys(casesByName(group)).filter(n => group !== 'primary' || source.targets[n].length > 1);
  for (const name of names.length ? names : available) {
    console.log(prepareComparison({ upstream, output, skills, name, group }));
  }
}
