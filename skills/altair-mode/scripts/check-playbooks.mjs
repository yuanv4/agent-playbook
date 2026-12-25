import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectKeys = new Set('version project engine_root uproject targets modules conventions verification performance_thresholds restrictions'.split(' '));
// The installed skill must detect drift even if a step and its protection vanish together.
const builtinAnchors = new Map([
  ['ue427.build-package', 'context first-error environment command handoff verify'],
  ['ue427.develop', 'context handshake observe consumers edit verify'],
  ['ue427.diagnose', 'context reproduce hypotheses observe repair review'],
  ['ue427.system-change', 'context ownership baseline consumers slice review'],
]);
const read = file => new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(file)).replaceAll('\r\n', '\n');

function requireValid(ok, message) {
  if (!ok) throw new Error(message);
}

function scalar(raw) {
  let value = raw;
  if (raw.startsWith('"')) value = JSON.parse(raw);
  else if (raw.startsWith("'")) {
    requireValid(/^'(?:[^']|'')*'$/.test(raw), 'invalid quoted string');
    value = raw.slice(1, -1).replaceAll("''", "'");
  } else {
    requireValid(!/^(?:[!&*|>@%?#]|---$|\.\.\.$)|\s#|^[-:](?: |$)|[{}\[\]]|:\s|:$|^~$|^null$/i.test(raw), 'invalid scalar: ' + raw);
  }
  requireValid(typeof value === 'string' && value.trim() && !/[\x00-\x1f\x60]|\$\(/.test(value), 'empty or unsafe value: ' + raw);
  return value;
}

// Restricted block YAML. Never evaluate tags, expressions, aliases or commands.
function yaml(source, allowed) {
  requireValid(!/[\t\r\x00]/.test(source), 'invalid whitespace');
  const lines = source.split('\n').map(line => line.trimEnd()).filter(line => line && !line.trimStart().startsWith('#'));
  let index = 0;
  function block(depth) {
    const indent = '  '.repeat(depth);
    const list = lines[index]?.startsWith(indent + '- ');
    const result = list ? [] : Object.create(null);
    const start = index;
    while (index < lines.length && lines[index].startsWith(indent)) {
      const line = lines[index++].slice(indent.length);
      if (list) {
        requireValid(line.startsWith('- '), 'invalid list: ' + line);
        result.push(scalar(line.slice(2).trim()));
        continue;
      }
      const match = /^([a-zA-Z_][\w.-]*):(?: +(.+))?$/.exec(line);
      requireValid(match, 'invalid mapping: ' + line);
      const [, key, raw] = match;
      requireValid(depth || allowed.has(key), 'unknown key: ' + key);
      requireValid(!/^(skipconfirmation|autosave|bypassauth|allowreplay|disableprotectedsteps)$/i.test(key.replace(/[_.-]/g, '')), 'unsafe key: ' + key);
      requireValid(!Object.hasOwn(result, key), 'duplicate key: ' + key);
      if (!raw) result[key] = block(depth + 1);
      else if (raw.startsWith('[') && raw.endsWith(']')) {
        result[key] = raw.slice(1, -1).split(',').map(item => scalar(item.trim()));
      } else {
        if (key === 'when') requireValid(!/^(true|false|[-+]?\d+(\.\d+)?(?:e[-+]?\d+)?)$/i.test(raw), 'when must be a string');
        result[key] = scalar(raw);
      }
    }
    requireValid(index > start, 'empty YAML or missing value');
    return result;
  }
  const result = block(0);
  requireValid(!Array.isArray(result), 'expected top-level mapping');
  return result;
}

function document(file, keys) {
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)([\s\S]*)$/.exec(read(file));
  requireValid(match, 'missing frontmatter');
  return { ...yaml(match[1], new Set(keys)), body: match[2] };
}

function attempt(errors, file, fn) {
  try { fn(); } catch (error) { errors.push(file + ': ' + error.message); }
}

function updateFence(fence, line) {
  if (!fence) {
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (!open) return null;
    if (open[1][0] === '`' && line.slice(open[0].length).includes('`')) return null;
    return { char: open[1][0], length: open[1].length };
  }
  const close = /^ {0,3}(`{3,}|~{3,}) *$/.exec(line);
  if (close && close[1][0] === fence.char && close[1].length >= fence.length) return null;
  return fence;
}

function builtin(skillDir, errors) {
  const books = new Map();
  const dir = join(skillDir, 'playbooks', 'ue427');
  for (const file of readdirSync(dir).sort().filter(name => name.endsWith('.md'))) {
    attempt(errors, file, () => {
      const { id, protected_steps: protectedSteps, body } = document(join(dir, file), ['id', 'protected_steps']);
      const stem = file.slice(0, -3);
      requireValid(id === 'ue427.' + stem && builtinAnchors.has(id), 'invalid builtin id: ' + id);
      const steps = new Map();
      let fence = null;
      for (const line of body.split('\n')) {
        const nextFence = updateFence(fence, line);
        if (fence || nextFence) { fence = nextFence; continue; }
        if (!/^\s*\d+\./.test(line)) continue;
        const match = /^\d+\.\s+\*\*\[([a-z0-9]+(?:-[a-z0-9]+)*)\]\s+.+\*\*[：:].+/.exec(line);
        requireValid(match && !steps.has(match[1]), 'invalid or duplicate step: ' + line);
        steps.set(match[1], line);
      }
      requireValid(!fence, 'unclosed code fence');
      requireValid(steps.size, 'missing steps');
      requireValid(Array.isArray(protectedSteps) && protectedSteps.length && new Set(protectedSteps).size === protectedSteps.length &&
        protectedSteps.every(key => steps.has(key)), 'invalid protected_steps');
      requireValid(steps.has('context') && !protectedSteps.includes('context') &&
        protectedSteps.length === steps.size - 1, 'only context may be outside protected_steps');
      const expected = builtinAnchors.get(id);
      requireValid([...steps.keys()].join(' ') === expected, 'expected ordered anchors: ' + expected);
      books.set(id, { steps, protectedSteps: new Set(protectedSteps) });
    });
  }
  for (const id of builtinAnchors.keys()) {
    if (!books.has(id)) errors.push('missing valid builtin: ' + id);
  }
  return books;
}

function finish(errors, result) {
  if (errors.length) throw new Error(errors.join('\n'));
  return result;
}

export function validateBuiltinPlaybooks(skillDir) {
  const errors = [];
  return finish(errors, builtin(skillDir, errors));
}

function patch(path, file, books, ids, changes, errors) {
  const { id, extends: base, when, body } = document(path, ['id', 'extends', 'when']);
  requireValid(books.has(base), 'unknown, chained or cyclic extends: ' + base);
  if (id !== undefined) {
    requireValid(typeof id === 'string' && /^[\w.-]+$/.test(id) && !ids.has(id), 'invalid or duplicate id: ' + id);
    ids.add(id);
  }
  requireValid(when === undefined || typeof when === 'string', 'invalid when');
  const sections = [];
  let current = null;
  let fence = null;
  for (const line of body.split('\n')) {
    const nextFence = updateFence(fence, line);
    if (!fence && !nextFence && /^ *##(?:\s|$)/.test(line)) {
      current = [line];
      sections.push(current);
      continue;
    }
    if (current) current.push(line);
    else requireValid(!line.trim(), 'expected ## directive');
    fence = nextFence;
  }
  requireValid(!fence, 'unclosed code fence');
  requireValid(sections.length, 'expected ## directive');
  const book = books.get(base);
  for (const section of sections) attempt(errors, file, () => {
    const [heading, ...lines] = section;
    const match = /^## (Before|After|Replace): ([a-z0-9-]+) *$/.exec(heading);
    requireValid(match, 'invalid directive: ' + heading);
    const [, action, anchor] = match;
    requireValid(book.steps.has(anchor), 'unknown step: ' + anchor);
    let bodyFence = null;
    for (const line of lines) {
      const nextFence = updateFence(bodyFence, line);
      if (!bodyFence && !nextFence) requireValid(!/^ *#/.test(line), 'unexpected heading: ' + heading);
      bodyFence = nextFence;
    }
    const text = lines.join('\n').trim();
    requireValid(text, 'empty body: ' + heading);
    const key = base + ':' + anchor;
    const group = changes.get(key) ?? { Before: [], Replace: [], After: [] };
    if (action === 'Replace') {
      requireValid(anchor === 'context' && !book.protectedSteps.has(anchor), 'protected step: ' + anchor);
      requireValid(!group.Replace.length, 'conflicting Replace: ' + anchor);
    }
    group[action].push({ action, anchor, file, id, when, text });
    changes.set(key, group);
  });
}

function overrides(root) {
  requireValid(statSync(root).isDirectory(), 'invalid project root');
  let dir = root;
  for (const part of ['.agents', 'playbooks', 'ue427']) {
    dir = join(dir, part);
    const info = lstatSync(dir, { throwIfNoEntry: false });
    if (!info) return [];
    requireValid(info.isDirectory(), 'expected real directory: ' + dir);
  }
  return readdirSync(dir).sort().map(file => [file, join(dir, file)]);
}

export function checkProjectPlaybooks(skillDir, projectRoot) {
  const errors = [];
  const books = builtin(skillDir, errors);
  const ids = new Set(books.keys());
  const changes = new Map();
  let project;
  for (const [file, path] of projectRoot ? overrides(projectRoot) : []) {
    attempt(errors, file, () => {
      requireValid(lstatSync(path).isFile(), 'expected regular file');
      if (file === 'project.yaml') project = yaml(read(path), projectKeys);
      else if (/\.md$/i.test(file)) patch(path, file, books, ids, changes, errors);
      else throw new Error('unsupported override file');
    });
  }
  // Conditions are annotations for the caller. Validate even mutually exclusive replacements.
  const merged = {};
  for (const [base, book] of books) {
    merged[base] = [];
    for (const [anchor, text] of book.steps) {
      const group = changes.get(base + ':' + anchor);
      const step = group?.Replace.length
        ? { ...group.Replace[0], fallback: text }
        : { action: 'Builtin', anchor, text };
      merged[base].push(...(group?.Before ?? []), step, ...(group?.After ?? []));
    }
  }
  return finish(errors, { project, merged });
}

const script = fileURLToPath(import.meta.url);
// An installation link can give argv and the module URL different spellings.
const entry = process.argv[1];
if (entry && existsSync(entry) && realpathSync.native(entry) === realpathSync.native(script)) {
  try {
    let skillDir = resolve(dirname(script), '..'), root, show = false;
    const args = process.argv.slice(2);
    while (args.length) {
      const arg = args.shift();
      if (arg === '--show') show = true;
      else if (arg === '--skill-dir' && args[0] && !args[0].startsWith('--')) skillDir = resolve(args.shift());
      else if (!root && !arg.startsWith('-')) root = resolve(arg);
      else throw new Error('invalid argument: ' + arg);
    }
    const { merged } = checkProjectPlaybooks(skillDir, root);
    console.log(show ? JSON.stringify(merged, null, 2) : 'PASS: ' + Object.keys(merged).length + ' playbooks');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
