import { createHash, randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const text = value => typeof value === 'string' && value.trim().length > 0;
const json = path => JSON.parse(readExactFile(resolve(path)).toString('utf8'));
const fileChecks = ['file_contains', 'file_excludes', 'file_unchanged'];
const toolChecks = ['tool_called', 'tool_not_called'];
const cmpUnits = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const sha256 = data => createHash('sha256').update(data).digest('hex');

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

function readExactFile(path) {
  const st = lstatSync(path);
  requireThat(!st.isSymbolicLink() && st.isFile(), 'Expected regular non-symlink file: ' + path);
  return readFileSync(path);
}

function assertRealDir(path) {
  const st = lstatSync(path);
  requireThat(!st.isSymbolicLink() && st.isDirectory(), 'Expected real directory: ' + path);
}

function normalizeFixtureDest(destParts) {
  const normalized = [...destParts];
  if (normalized.at(-1) === 'AGENTS.fixture.md') normalized[normalized.length - 1] = 'AGENTS.md';
  return normalized.join('/');
}

function inputs(root, item) {
  const files = new Map();
  const names = new Set();
  for (const source of item.files) {
    const [folder, filesDir, fixture, ...rest] = parts(source);
    requireThat(folder === 'evals' && filesDir === 'files' && fixture && rest.length, 'Expected evals/files/<fixture>/<path>');
    const path = normalizeFixtureDest(rest);
    requireThat(!names.has(path.toLowerCase()), 'Duplicate fixture destination: ' + path);
    names.add(path.toLowerCase());
    files.set(path, read(root, source));
  }
  return files;
}

function validateChecks(checks, files) {
  for (const check of checks ?? []) {
    requireThat(check && typeof check === 'object', 'Invalid check entry');
    requireThat(check.critical === undefined || typeof check.critical === 'boolean', 'Invalid critical flag');
    if (fileChecks.includes(check.type)) {
      parts(check.path);
      requireThat(check.type === 'file_unchanged' ? files.has(check.path) : text(check.text), 'Missing baseline or text: ' + check.path);
    } else requireThat(toolChecks.includes(check.type) && text(check.tool), 'Invalid check: ' + check.type);
  }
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
    validateChecks(item.checks, files);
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

function probe(check, readWork, files, review) {
  if (toolChecks.includes(check.type)) {
    const found = review.tools?.includes(check.tool);
    if (!found && review.traceComplete !== true) return null;
    return check.type === 'tool_called' ? found : !found;
  }
  let bytes;
  try { bytes = readWork(check.path); }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  if (bytes === undefined) return false;
  if (check.type === 'file_unchanged') return bytes.equals(files.get(check.path));
  const found = bytes.toString('utf8').includes(check.text);
  return check.type === 'file_contains' ? found : !found;
}

function validateReviewShape(review, expectationsLength) {
  const { judgments = [], tools, traceComplete, observed_route: observedRoute } = review;
  requireThat(Array.isArray(judgments) && judgments.length <= expectationsLength &&
    (tools === undefined || (Array.isArray(tools) && tools.every(text))) &&
    (traceComplete === undefined || (typeof traceComplete === 'boolean' && tools !== undefined)) &&
    (observedRoute === undefined || observedRoute === null || text(observedRoute)), 'Invalid review');
  return { judgments, tools, traceComplete, observedRoute };
}

function finalizeScore(meta, checksResults, expectations, judgments) {
  const results = [...checksResults];
  expectations.forEach((expectation, index) => {
    const row = judgments[index];
    if (row == null) results.push({ expectation, pass: null });
    else {
      requireThat(typeof row.pass === 'boolean' && text(row.evidence), 'Missing judgment or evidence at ' + (index + 1));
      results.push({ expectation, pass: row.pass, evidence: row.evidence });
    }
  });
  const failures = results.filter(row => row.pass === false);
  const pending = results.filter(row => row.pass === null).length;
  return {
    ...meta,
    status: failures.length ? 'fail' : pending ? 'incomplete' : 'pass',
    criticalFailure: failures.some(row => row.critical),
    pending,
    results,
  };
}

export function score(directory, id, run, review = {}) {
  const item = select(directory, id);
  const files = inputs(directory, item);
  const work = join(run, 'work');
  const baseline = signature(item, files);
  requireThat(lstatSync(work).isDirectory() && read(run, 'baseline.sha256').toString() === baseline &&
    read(run, 'prompt.txt').toString() === item.prompt, 'Run input or suite changed');
  const { judgments } = validateReviewShape(review, item.expectations.length);
  const checkResults = (item.checks ?? []).map(check => ({ ...check, pass: probe(check, path => read(work, path), files, review) }));
  return finalizeScore({ skill: basename(resolve(directory)), id, baseline }, checkResults, item.expectations, judgments);
}

// --- P1: Plan-based multi-variant preparation, blind packaging, and locked unblinding ---

function deterministicShuffle(items, seed) {
  const copy = [...items];
  let state = createHash('sha256').update(String(seed)).digest().readUInt32LE(0);
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function storeBlob(blobsDir, bytes) {
  const digest = sha256(bytes);
  const target = join(blobsDir, digest);
  if (!existsSync(target)) writeFileSync(target, bytes, { flag: 'wx' });
  return digest;
}

function loadPlanSuite(planDir, suiteRelPath, caseIds) {
  const rawBytes = read(planDir, suiteRelPath);
  const suiteSha = sha256(rawBytes);
  const parsed = JSON.parse(rawBytes.toString('utf8'));
  const suiteFileAbs = join(planDir, ...parts(suiteRelPath));
  const suiteDir = dirname(suiteFileAbs);
  const suiteRoot = basename(suiteDir) === 'evals' ? dirname(suiteDir) : suiteDir;

  let suiteName;
  let cases = [];

  if (Array.isArray(parsed)) {
    requireThat(parsed.length > 0, 'Empty trigger cases array');
    suiteName = basename(suiteRelPath, '.json');
    let nextId = 1;
    for (const entry of parsed) {
      requireThat(entry && typeof entry === 'object' && text(entry.playbook) &&
        Array.isArray(entry.trigger) && entry.trigger.length > 0 &&
        Array.isArray(entry.nearMiss), 'Invalid trigger case entry');
      for (const prompt of entry.trigger) {
        requireThat(text(prompt), 'Invalid trigger prompt for ' + entry.playbook);
        cases.push({
          id: nextId++,
          prompt,
          expected_output: 'Route to ' + entry.playbook,
          expectations: ['Observed route matches ' + entry.playbook],
          checks: [],
          files: new Map(),
          route_expected: entry.playbook,
          route_kind: 'trigger',
        });
      }
      for (const nm of entry.nearMiss) {
        requireThat(nm && typeof nm === 'object' && text(nm.prompt) && text(nm.expectedPlaybook),
          'Invalid nearMiss entry for ' + entry.playbook);
        cases.push({
          id: nextId++,
          prompt: nm.prompt,
          expected_output: 'Route to ' + nm.expectedPlaybook + ' (not ' + entry.playbook + ')',
          expectations: ['Observed route matches ' + nm.expectedPlaybook + ' instead of ' + entry.playbook],
          checks: [],
          files: new Map(),
          route_expected: nm.expectedPlaybook,
          route_kind: 'nearMiss',
        });
      }
    }
  } else {
    requireThat(parsed && typeof parsed === 'object' && Array.isArray(parsed.evals) && parsed.evals.length > 0,
      'Invalid suite format');
    suiteName = parsed.suite_name ?? parsed.skill_name;
    requireThat(text(suiteName), 'Missing suite_name or skill_name');
    const seenIds = new Set();
    for (const item of parsed.evals) {
      requireThat(Number.isSafeInteger(item.id) && item.id > 0 && !seenIds.has(item.id),
        'Invalid or duplicate case id: ' + item.id);
      seenIds.add(item.id);
      requireThat(text(item.prompt) && text(item.expected_output) &&
        Array.isArray(item.expectations) && item.expectations.length > 0 && item.expectations.every(text) &&
        (item.files === undefined || Array.isArray(item.files)) &&
        (item.setup === undefined || text(item.setup)) &&
        (item.checks === undefined || Array.isArray(item.checks)) &&
        (item.route_expected === undefined || text(item.route_expected)) &&
        (item.route_kind === undefined || item.route_kind === 'trigger' || item.route_kind === 'nearMiss'),
      'Invalid suite case ' + item.id);

      const files = new Map();
      const destNames = new Set();
      for (const spec of item.files ?? []) {
        let dest;
        let bytes;
        if (typeof spec === 'string') {
          const segs = parts(spec);
          if (segs[0] === 'evals' && segs[1] === 'files' && segs.length >= 4) {
            dest = normalizeFixtureDest(segs.slice(3));
            bytes = read(suiteRoot, spec);
          } else {
            dest = normalizeFixtureDest(segs);
            bytes = read(suiteDir, spec);
          }
        } else {
          requireThat(spec && typeof spec === 'object' && text(spec.src) && text(spec.dest),
            'Invalid fixture spec in case ' + item.id);
          parts(spec.src);
          dest = normalizeFixtureDest(parts(spec.dest));
          bytes = read(suiteDir, spec.src);
        }
        requireThat(!destNames.has(dest.toLowerCase()), 'Duplicate fixture destination: ' + dest);
        destNames.add(dest.toLowerCase());
        files.set(dest, bytes);
      }
      validateChecks(item.checks, files);
      cases.push({
        id: item.id,
        prompt: item.prompt,
        expected_output: item.expected_output,
        expectations: item.expectations,
        ...(item.setup !== undefined ? { setup: item.setup } : {}),
        checks: item.checks ?? [],
        files,
        ...(item.route_expected !== undefined ? { route_expected: item.route_expected } : {}),
        ...(item.route_kind !== undefined ? { route_kind: item.route_kind } : {}),
      });
    }
  }

  if (caseIds !== undefined) {
    requireThat(Array.isArray(caseIds) && caseIds.length > 0 &&
      caseIds.every(id => Number.isSafeInteger(id) && id > 0) &&
      new Set(caseIds).size === caseIds.length, 'Invalid suite.case_ids');
    const byId = new Map(cases.map(c => [c.id, c]));
    cases = caseIds.map(id => {
      const found = byId.get(id);
      requireThat(found, 'Unknown case_id in plan: ' + id);
      return found;
    });
  }
  return { suiteName, suiteSha, cases };
}

function caseDigest(item) {
  const meta = {
    id: item.id,
    prompt: item.prompt,
    expected_output: item.expected_output,
    expectations: item.expectations,
    ...(item.setup !== undefined ? { setup: item.setup } : {}),
    checks: item.checks,
    ...(item.route_expected !== undefined ? { route_expected: item.route_expected } : {}),
    ...(item.route_kind !== undefined ? { route_kind: item.route_kind } : {}),
  };
  const hash = createHash('sha256').update(JSON.stringify(meta));
  for (const dest of [...item.files.keys()].sort(cmpUnits)) {
    const bytes = item.files.get(dest);
    hash.update(JSON.stringify([dest, bytes.length])).update(bytes);
  }
  return hash.digest('hex');
}

export function preparePlan(planPath, outDir) {
  const absPlan = resolve(planPath);
  const planBytes = readExactFile(absPlan);
  const planDir = dirname(absPlan);
  const plan = JSON.parse(planBytes.toString('utf8'));
  const expDir = resolve(outDir);

  requireThat(plan && typeof plan === 'object' && text(plan.experiment_id), 'Invalid experiment_id');
  requireThat(plan.subject && typeof plan.subject === 'object' && text(plan.subject.kind) && text(plan.subject.name),
    'Invalid plan.subject');
  requireThat(plan.suite && typeof plan.suite === 'object' && text(plan.suite.path), 'Invalid plan.suite');
  requireThat(Array.isArray(plan.variants) && plan.variants.length > 0, 'Invalid plan.variants');
  const repetitions = plan.repetitions === undefined ? 1 : plan.repetitions;
  requireThat(Number.isSafeInteger(repetitions) && repetitions > 0, 'Invalid plan.repetitions');
  const seed = plan.seed === undefined ? randomBytes(16).toString('hex') : String(plan.seed);

  const { suiteName, suiteSha, cases } = loadPlanSuite(planDir, plan.suite.path, plan.suite.case_ids);

  // Read and validate all variants before creating output directory.
  const variantIds = new Set();
  const variants = [];
  for (const v of plan.variants) {
    requireThat(v && typeof v === 'object' && text(v.id) && !variantIds.has(v.id), 'Invalid or duplicate variant id');
    variantIds.add(v.id);
    requireThat(v.label === undefined || text(v.label), 'Invalid variant label for ' + v.id);
    requireThat(Array.isArray(v.resources), 'variant.resources must be an array for ' + v.id);
    const loadedResources = [];
    const mountLower = new Set();
    for (const r of v.resources) {
      requireThat(r && typeof r === 'object' && text(r.path), 'Invalid resource entry in variant ' + v.id);
      requireThat(r.role === undefined || text(r.role), 'Invalid resource role in variant ' + v.id);
      requireThat(r.override === undefined || typeof r.override === 'boolean', 'Invalid resource override in variant ' + v.id);
      const bytes = read(planDir, r.path);
      let mount;
      if (r.mount !== undefined) {
        mount = parts(r.mount).join('/');
        requireThat(!mountLower.has(mount.toLowerCase()), 'Duplicate mount path in variant ' + v.id + ': ' + mount);
        mountLower.add(mount.toLowerCase());
      }
      loadedResources.push({
        path: r.path,
        role: r.role ?? '',
        mount,
        override: Boolean(r.override),
        bytes,
        sha256: sha256(bytes),
      });
    }
    loadedResources.sort((a, b) =>
      cmpUnits(a.path, b.path) || cmpUnits(a.role, b.role) || cmpUnits(a.mount ?? '', b.mount ?? '') || (Number(a.override) - Number(b.override)));
    const variantHash = createHash('sha256');
    for (const r of loadedResources) {
      variantHash.update(JSON.stringify([r.path, r.role, r.mount ?? '', r.override, r.bytes.length])).update(r.bytes);
    }
    variants.push({
      id: v.id,
      ...(v.label !== undefined ? { label: v.label } : {}),
      variant_sha256: variantHash.digest('hex'),
      resources: loadedResources,
    });
  }

  // Validate mount collisions against case fixtures before touching disk.
  for (const v of variants) {
    for (const c of cases) {
      const fixtureLower = new Set([...c.files.keys()].map(k => k.toLowerCase()));
      for (const r of v.resources) {
        if (r.mount && fixtureLower.has(r.mount.toLowerCase()) && !r.override) {
          throw new Error(`Mount collision on "${r.mount}" for variant "${v.id}" case ${c.id} (set override: true to replace)`);
        }
      }
    }
  }

  const jobs = [];
  for (const c of cases) {
    for (const v of variants) {
      for (let rep = 1; rep <= repetitions; rep++) {
        jobs.push({ caseItem: c, variant: v, repetition: rep });
      }
    }
  }
  const orderedJobs = deterministicShuffle(jobs, seed);
  const padWidth = Math.max(3, String(orderedJobs.length).length);

  mkdirSync(expDir); // Exclusive.
  const coordDir = join(expDir, 'coordinator');
  const blobsDir = join(coordDir, 'blobs');
  const runsDir = join(expDir, 'runs');
  mkdirSync(blobsDir, { recursive: true });
  mkdirSync(runsDir, { recursive: true });

  const caseRecords = cases.map(c => {
    const fixtureBlobs = {};
    for (const [dest, bytes] of c.files) fixtureBlobs[dest] = storeBlob(blobsDir, bytes);
    return {
      id: c.id,
      case_sha256: caseDigest(c),
      prompt: c.prompt,
      expected_output: c.expected_output,
      expectations: c.expectations,
      ...(c.setup !== undefined ? { setup: c.setup } : {}),
      checks: c.checks,
      ...(c.route_expected !== undefined ? { route_expected: c.route_expected } : {}),
      ...(c.route_kind !== undefined ? { route_kind: c.route_kind } : {}),
      fixtures: fixtureBlobs,
    };
  });
  const caseRecordById = new Map(caseRecords.map(r => [r.id, r]));

  const variantRecords = variants.map(v => ({
    id: v.id,
    ...(v.label !== undefined ? { label: v.label } : {}),
    variant_sha256: v.variant_sha256,
    resources: v.resources.map(r => ({
      role: r.role,
      ...(r.mount ? { mount: r.mount } : {}),
      override: r.override,
      sha256: storeBlob(blobsDir, r.bytes),
    })),
  }));

  const runMap = {};
  const schedule = [];
  orderedJobs.forEach((job, idx) => {
    const order = idx + 1;
    const runId = 'run-' + String(order).padStart(padWidth, '0');
    const runDir = join(runsDir, runId);
    const workDir = join(runDir, 'work');
    mkdirSync(workDir, { recursive: true });

    const caseRec = caseRecordById.get(job.caseItem.id);
    const initialWork = {};

    for (const [dest, bytes] of job.caseItem.files) {
      mkdirSync(dirname(join(workDir, dest)), { recursive: true });
      writeFileSync(join(workDir, dest), bytes, { flag: 'wx' });
      initialWork[dest] = caseRec.fixtures[dest];
    }

    const unmounted = [];
    for (const r of job.variant.resources) {
      if (r.mount) {
        const existingKey = Object.keys(initialWork).find(k => k.toLowerCase() === r.mount.toLowerCase());
        if (existingKey && existingKey !== r.mount) delete initialWork[existingKey];
        mkdirSync(dirname(join(workDir, r.mount)), { recursive: true });
        writeFileSync(join(workDir, r.mount), r.bytes);
        initialWork[r.mount] = r.sha256;
      } else {
        unmounted.push(r);
      }
    }

    if (unmounted.length > 0) {
      const subjectDir = join(runDir, 'subject');
      mkdirSync(subjectDir);
      const subjectEntries = [];
      unmounted.forEach((r, i) => {
        const fileName = 'res-' + String(i + 1).padStart(3, '0');
        writeFileSync(join(subjectDir, fileName), r.bytes, { flag: 'wx' });
        subjectEntries.push({ file: fileName, role: r.role, sha256: r.sha256 });
      });
      writeFileSync(join(subjectDir, 'manifest.json'), JSON.stringify(subjectEntries, null, 2));
    }

    writeFileSync(join(runDir, 'prompt.txt'), job.caseItem.prompt);
    const runMeta = {
      run_id: runId,
      case_id: job.caseItem.id,
      case_sha256: caseRec.case_sha256,
      variant_sha256: job.variant.variant_sha256,
      ...(job.caseItem.setup !== undefined ? { setup: job.caseItem.setup } : {}),
    };
    writeFileSync(join(runDir, 'run-meta.json'), JSON.stringify(runMeta, null, 2));

    runMap[runId] = {
      variant_id: job.variant.id,
      case_id: job.caseItem.id,
      repetition: job.repetition,
      order,
      case_sha256: caseRec.case_sha256,
      variant_sha256: job.variant.variant_sha256,
      initial_work: initialWork,
    };
    schedule.push({ order, run_id: runId, case_id: job.caseItem.id });
  });

  const manifest = {
    experiment_id: plan.experiment_id,
    plan_sha256: sha256(planBytes),
    subject: { kind: plan.subject.kind, name: plan.subject.name },
    suite_name: suiteName,
    suite_sha256: suiteSha,
    seed,
    repetitions,
    cases: caseRecords,
    variants: variantRecords,
    runs: runMap,
  };
  writeFileSync(join(coordDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  writeFileSync(join(expDir, 'schedule.json'), JSON.stringify({ experiment_id: plan.experiment_id, runs: schedule }, null, 2));

  return {
    experiment_dir: expDir,
    experiment_id: plan.experiment_id,
    run_count: schedule.length,
    schedule: join(expDir, 'schedule.json'),
    variants: variantRecords.map(v => ({ id: v.id, variant_sha256: v.variant_sha256 })),
  };
}

function loadManifest(expDir) {
  const root = resolve(expDir);
  assertRealDir(root);
  const manifest = JSON.parse(read(root, 'coordinator/manifest.json').toString('utf8'));
  return { root, manifest };
}

function loadInitialWorkFiles(expRoot, initialWork) {
  const files = new Map();
  for (const [relPath, digest] of Object.entries(initialWork)) {
    files.set(relPath, read(expRoot, 'coordinator/blobs/' + digest));
  }
  return files;
}

export function scoreRun(experimentDir, runId, review = {}) {
  const { root, manifest } = loadManifest(experimentDir);
  return scorePrepared(root, manifest, runId, review);
}

function scorePrepared(root, manifest, runId, review, snapshot) {
  requireThat(text(runId) && Object.hasOwn(manifest.runs, runId), 'Unknown run_id: ' + runId);
  const runRec = manifest.runs[runId];
  const caseRec = manifest.cases.find(c => c.id === runRec.case_id);
  requireThat(caseRec, 'Missing case record for run ' + runId);

  const runDir = join(root, 'runs', runId);
  assertRealDir(runDir);
  const workDir = join(runDir, 'work');
  assertRealDir(workDir);
  const meta = JSON.parse(read(runDir, 'run-meta.json').toString('utf8'));
  requireThat(
    meta.run_id === runId &&
    meta.case_id === runRec.case_id &&
    meta.case_sha256 === runRec.case_sha256 &&
    meta.variant_sha256 === runRec.variant_sha256 &&
    read(runDir, 'prompt.txt').toString('utf8') === caseRec.prompt,
    'Run metadata or prompt tampered: ' + runId
  );

  const initialFiles = loadInitialWorkFiles(root, runRec.initial_work);
  const { judgments, observedRoute } = validateReviewShape(review, caseRec.expectations.length);
  const readWork = snapshot ? path => snapshot.files.get(path) : path => read(workDir, path);
  const checkResults = (caseRec.checks ?? []).map(check => ({ ...check, pass: probe(check, readWork, initialFiles, review) }));

  let routeMatch;
  if (caseRec.route_expected !== undefined) {
    if (observedRoute === undefined || observedRoute === null) {
      routeMatch = null;
      checkResults.push({ type: 'route_expected', expected: caseRec.route_expected, observed: null, pass: null });
    } else {
      routeMatch = observedRoute === caseRec.route_expected;
      checkResults.push({ type: 'route_expected', expected: caseRec.route_expected, observed: observedRoute, pass: routeMatch });
    }
  }

  return finalizeScore(
    {
      run_id: runId,
      case_id: runRec.case_id,
      case_sha256: runRec.case_sha256,
      variant_sha256: runRec.variant_sha256,
      ...(routeMatch !== undefined ? { routeMatch } : {}),
    },
    checkResults,
    caseRec.expectations,
    judgments
  );
}

function walkRegularFiles(dir, prefix = '', out = new Map()) {
  for (const name of readdirSync(dir).sort(cmpUnits)) {
    const full = join(dir, name);
    const rel = prefix ? prefix + '/' + name : name;
    const st = lstatSync(full);
    requireThat(!st.isSymbolicLink(), 'Refusing symlink in directory walk: ' + rel);
    if (st.isDirectory()) walkRegularFiles(full, rel, out);
    else if (st.isFile()) out.set(rel, readFileSync(full));
    else throw new Error('Expected regular file: ' + rel);
  }
  return out;
}

function formatDiffContent(bytes) {
  if (bytes.length > 65536 || bytes.includes(0)) return undefined;
  return bytes.toString('utf8');
}

function computeTreeDigest(dir) {
  const files = walkRegularFiles(dir);
  const hash = createHash('sha256');
  for (const rel of [...files.keys()].sort(cmpUnits)) {
    hash.update(rel + '\0' + sha256(files.get(rel)) + '\n');
  }
  return hash.digest('hex');
}

function readOutput(runDir) {
  assertRealDir(runDir);
  const workDir = join(runDir, 'work');
  assertRealDir(workDir);
  const files = walkRegularFiles(workDir);
  const path = ['response.md', 'response.txt'].map(name => join(runDir, name)).find(existsSync);
  const response = path ? readExactFile(path) : null;
  const digest = sha256(JSON.stringify([
    response === null ? null : sha256(response),
    [...files].map(([name, bytes]) => [name, sha256(bytes)]),
  ]));
  return { files, response, digest };
}

function buildLeakageNeedles(expRoot, manifest) {
  const needles = new Set();
  const add = value => { if (text(value)) needles.add(value); };
  add(expRoot);
  add(expRoot.replaceAll('\\', '/'));
  add('blind-map.json');
  for (const runId of Object.keys(manifest.runs)) add(runId);
  for (const v of manifest.variants) {
    if (v.label && v.label.trim().length >= 3) add(v.label.trim());
    if (v.id.length >= 2) add(v.id);
  }
  return [...needles];
}

export function blindPack(experimentDir, reviewDir) {
  const { root, manifest } = loadManifest(experimentDir);
  const blindMapPath = join(root, 'coordinator', 'blind-map.json');
  requireThat(!existsSync(blindMapPath), 'Blind map already exists: ' + blindMapPath);

  const outDir = resolve(reviewDir);
  const runIds = Object.keys(manifest.runs);
  const shuffledRuns = deterministicShuffle(runIds, manifest.seed + ':blind');
  const padWidth = Math.max(3, String(shuffledRuns.length).length);
  const caseById = new Map(manifest.cases.map(c => [c.id, c]));

  mkdirSync(outDir); // Exclusive.
  const itemsDir = join(outDir, 'items');
  mkdirSync(itemsDir);

  const rubricCases = [...manifest.cases]
    .sort((a, b) => a.id - b.id)
    .map(c => ({
      case_id: c.id,
      prompt: c.prompt,
      expectations: c.expectations,
      ...(c.route_expected !== undefined ? { route_expected: c.route_expected } : {}),
    }));
  writeFileSync(join(outDir, 'rubric.json'), JSON.stringify({ cases: rubricCases }, null, 2));

  const blindMap = {};
  const outputDigests = {};
  const itemIds = [];
  shuffledRuns.forEach((runId, idx) => {
    const blindId = 'item-' + String(idx + 1).padStart(padWidth, '0');
    blindMap[blindId] = runId;
    itemIds.push(blindId);

    const runRec = manifest.runs[runId];
    const caseRec = caseById.get(runRec.case_id);
    const runDir = join(root, 'runs', runId);
    const itemOut = join(itemsDir, blindId);
    mkdirSync(itemOut);

    writeFileSync(join(itemOut, 'prompt.txt'), caseRec.prompt);

    const snapshot = readOutput(runDir);
    const { files: currentFiles, response, digest } = snapshot;
    outputDigests[blindId] = digest;
    if (response !== null) writeFileSync(join(itemOut, 'response.md'), response, { flag: 'wx' });
    const initialFiles = loadInitialWorkFiles(root, runRec.initial_work);
    const added = [];
    const modified = [];
    const deleted = [];
    for (const [rel, bytes] of currentFiles) {
      const baseBytes = initialFiles.get(rel);
      const curSha = sha256(bytes);
      const content = formatDiffContent(bytes);
      if (!baseBytes) {
        added.push({ path: rel, sha256: curSha, bytes: bytes.length, ...(content !== undefined ? { content } : {}) });
      } else if (!baseBytes.equals(bytes)) {
        const baseContent = formatDiffContent(baseBytes);
        modified.push({
          path: rel,
          baseline_sha256: sha256(baseBytes),
          sha256: curSha,
          bytes: bytes.length,
          ...(baseContent !== undefined ? { before: baseContent } : {}),
          ...(content !== undefined ? { after: content } : {}),
        });
      }
    }
    for (const [rel, baseBytes] of initialFiles) {
      if (!currentFiles.has(rel)) deleted.push({ path: rel, baseline_sha256: sha256(baseBytes) });
    }
    writeFileSync(join(itemOut, 'work-diff.json'), JSON.stringify({ added, modified, deleted }, null, 2));

    const objective = scorePrepared(root, manifest, runId, {}, snapshot).results.filter(row => fileChecks.includes(row.type));
    writeFileSync(join(itemOut, 'objective-checks.json'), JSON.stringify({ blind_id: blindId, case_id: caseRec.id, checks: objective }, null, 2));

    const template = {
      blind_id: blindId,
      case_id: caseRec.id,
      judgments: caseRec.expectations.map(() => null),
      ...(caseRec.route_expected !== undefined ? { observed_route: null } : {}),
      tools: [],
      traceComplete: false,
      invalid: false,
      invalid_reason: null,
    };
    writeFileSync(join(itemOut, 'review-template.json'), JSON.stringify(template, null, 2));
  });

  // Scan every exported file for accidental identity leakage.
  const needles = buildLeakageNeedles(root, manifest);
  const exported = walkRegularFiles(outDir);
  const leakageWarnings = [];
  for (const [rel, bytes] of exported) {
    if (bytes.includes(0)) continue;
    const content = bytes.toString('utf8');
    if (/\bcoordinator\b/i.test(content)) {
      leakageWarnings.push({ file: rel, needle: 'coordinator' });
    }
    for (const needle of needles) {
      if (content.includes(needle)) leakageWarnings.push({ file: rel, needle });
    }
  }

  const reviewPackSha = computeTreeDigest(outDir);
  const meta = { review_pack_sha256: reviewPackSha, item_count: itemIds.length, item_ids: itemIds };
  writeFileSync(join(outDir, 'pack-meta.json'), JSON.stringify(meta, null, 2));

  const blindMapDoc = {
    experiment_id: manifest.experiment_id,
    review_pack_sha256: reviewPackSha,
    blindable: leakageWarnings.length === 0,
    leakageWarnings,
    map: blindMap,
    outputDigests,
  };
  writeFileSync(blindMapPath, JSON.stringify(blindMapDoc, null, 2), { flag: 'wx' });

  return {
    review_dir: outDir,
    item_count: itemIds.length,
    review_pack_sha256: reviewPackSha,
    blindable: blindMapDoc.blindable,
    leakageWarnings,
  };
}

export function unblind(experimentDir, lockedReviews) {
  const { root, manifest } = loadManifest(experimentDir);
  const blindMap = JSON.parse(read(root, 'coordinator/blind-map.json').toString('utf8'));
  requireThat(lockedReviews && typeof lockedReviews === 'object' && lockedReviews.locked === true,
    'Reviews must be explicitly locked (locked: true) before unblinding');
  requireThat(lockedReviews.review_pack_sha256 === blindMap.review_pack_sha256,
    'review_pack_sha256 mismatch with blind-map.json');
  requireThat(Array.isArray(lockedReviews.reviews), 'lockedReviews.reviews must be an array');

  const seenBlind = new Set();
  const variantStats = new Map();
  for (const v of manifest.variants) {
    variantStats.set(v.id, {
      variant_id: v.id,
      ...(v.label !== undefined ? { label: v.label } : {}),
      variant_sha256: v.variant_sha256,
      totalRuns: Object.values(manifest.runs).filter(r => r.variant_id === v.id).length,
      scored: 0,
      pass: 0,
      fail: 0,
      incomplete: 0,
      invalid: 0,
      criticalFailures: 0,
      routeMatched: 0,
      routeMismatched: 0,
      routeUnknown: 0,
    });
  }

  const caseById = new Map(manifest.cases.map(c => [c.id, c]));
  const byCase = {};
  for (const c of manifest.cases) {
    byCase[c.id] = {
      case_id: c.id,
      prompt: c.prompt,
      ...(c.route_expected !== undefined ? { route_expected: c.route_expected } : {}),
      variants: Object.fromEntries(manifest.variants.map(v => [v.id, { pass: 0, fail: 0, incomplete: 0, invalid: 0, criticalFailures: 0, runs: [] }])),
    };
  }

  const invalidRuns = [];
  let scoredCount = 0;

  for (const entry of lockedReviews.reviews) {
    requireThat(entry && typeof entry === 'object' && text(entry.blind_id), 'Invalid review entry');
    requireThat(!seenBlind.has(entry.blind_id), 'Duplicate blind_id: ' + entry.blind_id);
    requireThat(Object.hasOwn(blindMap.map, entry.blind_id), 'Unknown blind_id: ' + entry.blind_id);
    seenBlind.add(entry.blind_id);

    const runId = blindMap.map[entry.blind_id];
    const runRec = manifest.runs[runId];
    requireThat(entry.case_id === undefined || entry.case_id === runRec.case_id, 'Wrong case_id for ' + entry.blind_id);
    const vStat = variantStats.get(runRec.variant_id);
    const cBucket = byCase[runRec.case_id].variants[runRec.variant_id];

    requireThat(entry.invalid === undefined || typeof entry.invalid === 'boolean', 'Invalid flag must be boolean for ' + entry.blind_id);
    if (entry.invalid === true) {
      requireThat(text(entry.invalid_reason), 'Missing invalid_reason for ' + entry.blind_id);
      vStat.invalid += 1;
      cBucket.invalid += 1;
      invalidRuns.push({ blind_id: entry.blind_id, run_id: runId, variant_id: runRec.variant_id, case_id: runRec.case_id, reason: entry.invalid_reason });
      cBucket.runs.push({ blind_id: entry.blind_id, run_id: runId, status: 'invalid', reason: entry.invalid_reason });
      continue;
    }

    // Do not combine locked judgments with newer outputs from the live work directory.
    const snapshot = readOutput(join(root, 'runs', runId));
    requireThat(blindMap.outputDigests?.[entry.blind_id] === snapshot.digest,
      'Run output changed or snapshot missing since blind-pack: ' + entry.blind_id);
    const res = scorePrepared(root, manifest, runId, entry, snapshot);
    scoredCount += 1;
    vStat.scored += 1;
    vStat[res.status] += 1;
    cBucket[res.status] += 1;
    if (res.criticalFailure) {
      vStat.criticalFailures += 1;
      cBucket.criticalFailures += 1;
    }
    if (caseById.get(runRec.case_id)?.route_expected !== undefined) {
      if (res.routeMatch === true) vStat.routeMatched += 1;
      else if (res.routeMatch === false) vStat.routeMismatched += 1;
      else vStat.routeUnknown += 1;
    }
    cBucket.runs.push({ blind_id: entry.blind_id, run_id: runId, status: res.status, criticalFailure: res.criticalFailure, pending: res.pending });
  }

  const totalRuns = Object.keys(manifest.runs).length;
  return {
    experiment_id: manifest.experiment_id,
    subject: manifest.subject,
    suite_name: manifest.suite_name,
    blinding: {
      locked: true,
      review_pack_sha256: blindMap.review_pack_sha256,
      blindable: blindMap.blindable,
      leakageWarnings: blindMap.leakageWarnings,
    },
    coverage: {
      totalRuns,
      reviewed: seenBlind.size,
      scored: scoredCount,
      invalid: invalidRuns.length,
      unreviewed: totalRuns - seenBlind.size,
    },
    variants: Object.fromEntries(variantStats),
    byCase,
    invalidRuns,
  };
}

// An installation link can give argv and the module URL different spellings.
const entry = process.argv[1];
if (entry && existsSync(entry) && realpathSync.native(entry) === realpathSync.native(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2);
  const [command] = args;
  try {
    let result;
    if (command === 'check' && args.length === 2) {
      result = loadSuite(args[1]).evals.map(item => item.id);
    } else if (command === 'prepare' && args[1] === '--plan' && args.length === 4) {
      result = preparePlan(args[2], resolve(args[3]));
    } else if (command === 'prepare' && args.length === 4) {
      result = prepare(args[1], Number(args[2]), resolve(args[3]));
    } else if (command === 'score' && args[1] === '--experiment' && (args.length === 4 || args.length === 5)) {
      result = scoreRun(resolve(args[2]), args[3], args[4] ? json(args[4]) : {});
    } else if (command === 'score' && (args.length === 4 || args.length === 5)) {
      result = score(args[1], Number(args[2]), resolve(args[3]), args[4] ? json(args[4]) : {});
    } else if (command === 'blind-pack' && args.length === 3) {
      result = blindPack(resolve(args[1]), resolve(args[2]));
    } else if (command === 'unblind' && args.length === 3) {
      result = unblind(resolve(args[1]), json(args[2]));
    } else {
      throw new Error(
        'Usage: eval.mjs check SKILL | prepare SKILL ID NEW_DIR | prepare --plan PLAN.json NEW_DIR | ' +
        'score SKILL ID RUN_DIR [REVIEW.json] | score --experiment EXP_DIR RUN_ID [REVIEW.json] | ' +
        'blind-pack EXP_DIR REVIEW_DIR | unblind EXP_DIR LOCKED_REVIEWS.json'
      );
    }
    console.log(JSON.stringify(result, null, 2));
    if ((command === 'score') && result.status && result.status !== 'pass') {
      process.exitCode = result.status === 'fail' ? 1 : 2;
    }
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
