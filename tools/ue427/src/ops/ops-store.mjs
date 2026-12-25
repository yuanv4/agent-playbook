import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { localPath, readBytes, utf8 } from '../../mcp/ue427/files.mjs';
import { fail } from '../errors.mjs';
import { OPS_ABI, isEpoch, isSha, isUuid, normalizeImports } from './ops-contract.mjs';

export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
export function safeSegment(value) {
  if (typeof value !== 'string' || !value) throw new TypeError('Missing build identity');
  const bytes = Buffer.from(value);
  const encoded = Array.from(bytes, (byte, index) => {
    const ch = String.fromCharCode(byte);
    return /[A-Za-z0-9_-]/.test(ch) || (ch === '.' && index && index + 1 < bytes.length && bytes[index - 1] !== 46)
      ? ch : '~' + byte.toString(16).padStart(2, '0').toUpperCase();
  }).join('');
  return /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:[.]|$)/i.test(encoded) ? '~' + encoded : encoded;
}
const rootString = root => (/^[a-z]:[\\/]/i.test(root) ? path.win32 : path).resolve(root).replaceAll('\\', '/');
export const engineRootHash16 = root => sha256(rootString(root).replace(/[A-Z]/g, c => c.toLowerCase())).slice(0, 16);
const key = c => [engineRootHash16(c.engineRoot), safeSegment(c.engineBuildId), safeSegment(c.bridgeBuildId)].join('_');
const userPath = (c, folder, ...names) => path.join(c.userRoot, 'UE427EditorBridge', folder, ...names);
export const opsProductRoot = c => path.join(c.engineRoot, 'UE427BridgeOps', safeSegment(c.engineBuildId), safeSegment(c.bridgeBuildId));
export const opsTrustPath = c => userPath(c, 'OpsTrust', key(c) + '.json');
export function opsProvenancePath(c, digest) {
  if (!isSha(digest)) throw new TypeError('Invalid Ops proof key');
  return userPath(c, 'OpsProvenance', key(c), digest + '.json');
}
export function opsTransactionPath(c, id) {
  if (!isUuid(id)) throw new TypeError('Invalid Ops transaction ID');
  return userPath(c, 'OpsTransactions', key(c), id + '.json');
}
export const opsCache = (c, closure) => path.join(c.cacheRoot, 'ops', key(c), closure);
export const identity = c => ({ engineRoot: rootString(c.engineRoot), engineBuildId: c.engineBuildId, bridgeBuildId: c.bridgeBuildId, abiVersion: OPS_ABI });
const matches = (value, fields) => Object.entries(fields).every(([k, v]) => same(value?.[k], v));

// Tokenize strings before JSON.parse can collapse duplicate (including escaped) keys.
export function parseManifestStrict(text) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > 256 * 1024) throw new TypeError('Invalid Ops document size');
  const stack = [];
  for (const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}[\]]/g)) {
    if (token === '{' || token === '[') {
      if (stack.length >= 32) throw new SyntaxError('Ops document nesting limit');
      stack.push(new Set());
    } else if (token === '}' || token === ']') stack.pop();
    else if (token.endsWith(':')) {
      const name = JSON.parse(token.slice(0, -1));
      const keys = stack.at(-1);
      if (!keys || keys.has(name)) throw new SyntaxError('Duplicate Ops key: ' + name);
      keys.add(name);
    }
  }
  const value = JSON.parse(text, (_, v) => {
    if (typeof v === 'number' && !Number.isFinite(v)) throw new SyntaxError('Non-finite Ops number');
    return v;
  });
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new SyntaxError('Expected Ops document');
  return value;
}

const read = async (file, limit = 256 * 1024) => readBytes(await localPath(file), limit);
const document = async file => parseManifestStrict(utf8(await read(file)));
const optional = async (fn, fallback = null) => {
  try { return await fn(); } catch (error) { if (error.code !== 'ENOENT') throw error; return fallback; }
};

async function writeAtomic(file, value, { immutable = false, rename = fs.rename } = {}) {
  const bytes = Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value) + '\n');
  const target = await localPath(file, undefined, { allowMissing: true });
  await fs.mkdir(path.dirname(target), { recursive: true });
  await localPath(path.dirname(target));
  const tmp = target + '.' + randomUUID() + '.tmp';
  const handle = await fs.open(tmp, 'wx', 0o600);
  try {
    try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
    if (immutable) {
      // Atomic create-if-absent. A collision is acceptable only for identical bytes.
      try { await fs.link(tmp, target); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
      if (!(await read(target, bytes.length)).equals(bytes)) fail('ops_artifact_conflict', 'Immutable Ops artifact changed');
    } else await rename(tmp, target);
  } finally { await fs.unlink(tmp).catch(() => {}); }
}

export async function readOpsTrust(c) {
  const trust = await optional(() => document(opsTrustPath(c)));
  if (!trust) return null;
  if (!matches(trust, { schema: 'ue427-ops-trust-v1', ...identity(c) }) || !isSha(trust.activeManifestSha256) ||
      !(trust.previousManifestSha256 === '' || isSha(trust.previousManifestSha256)) ||
      !same(normalizeImports(trust.approvedImports), trust.approvedImports)) fail('ops_trust_invalid', 'Invalid OpsTrust identity or imports');
  return trust;
}

export async function commitOpsTrust(c, transaction) {
  const current = await readOpsTrust(c);
  const previous = current?.activeManifestSha256 ?? '';
  if (previous !== transaction.expectedDiskManifestSha256) fail('ops_stale_transaction', 'OpsTrust changed since this transaction began');
  if (!isSha(transaction.candidateManifestSha256)) throw new TypeError('Invalid Ops Trust digest');
  const trust = { schema: 'ue427-ops-trust-v1', ...identity(c),
    previousManifestSha256: previous === transaction.candidateManifestSha256 ? current.previousManifestSha256 : previous,
    activeManifestSha256: transaction.candidateManifestSha256, approvedImports: normalizeImports(transaction.approvedImports) };
  await writeAtomic(opsTrustPath(c), trust, { rename: c.renameTrust });
  return trust;
}

const transitions = {
  prepared: ['staged', 'failed'], staged: ['activating', 'committed', 'failed'],
  activating: ['active', 'unknown', 'failed'], active: ['activated_not_committed', 'committed'],
  activated_not_committed: ['committed'], committed: [], failed: [], unknown: [],
};
export async function readOpsTransaction(c, transactionId) {
  const tx = await document(opsTransactionPath(c, transactionId));
  if (!matches(tx, { schema: 'ue427-ops-transaction-v1', ...identity(c), transactionId }) ||
      !Object.hasOwn(transitions, tx.state) || !isSha(tx.candidateManifestSha256) ||
      !(tx.expectedDiskManifestSha256 === '' || isSha(tx.expectedDiskManifestSha256))) fail('ops_transaction_invalid', 'Invalid Ops transaction');
  return tx;
}

export async function prepareOpsTransaction(c, facts) {
  const tx = { ...facts, schema: 'ue427-ops-transaction-v1', ...identity(c), state: 'prepared' };
  await writeAtomic(opsTransactionPath(c, tx.transactionId), tx, { immutable: true });
  return tx;
}
export async function transitionOpsTransaction(c, tx, state, facts = {}) {
  const allowed = state === 'activating' ? ['requestId'] : state === 'active' ? ['activatedEpoch', 'activatedGenerations'] : [];
  if (state === 'active' && (!isEpoch(facts.activatedEpoch) || facts.activatedEpoch === tx.epoch ||
      !facts.activatedGenerations || !Object.keys(facts.activatedGenerations).length ||
      Object.values(facts.activatedGenerations).some(value => !Number.isSafeInteger(value) || value <= 0)))
    fail('ops_transition_invalid', 'Activation requires a rotated epoch and positive generations');
  if (Object.keys(facts).some(k => !allowed.includes(k)) || !transitions[tx.state]?.includes(state) || (state === 'activating' && !isUuid(facts.requestId)) ||
      !same(await readOpsTransaction(c, tx.transactionId), tx)) fail('ops_transition_invalid', 'Illegal or stale Ops transition to ' + state);
  const next = { ...tx, ...facts, state };
  await writeAtomic(opsTransactionPath(c, tx.transactionId), next);
  return next;
}

export const dllName = m => m.domain + '_' + m.dllSha256 + '.dll';
export const approvedOf = modules => normalizeImports(Object.fromEntries(modules.map(m => [m.domain, m.imports])));
function proof(c, manifest, digest) {
  return { schema: 'ue427-ops-provenance-v1', ...identity(c), candidateManifestSha256: digest,
    sourceClosureSha256: manifest.sourceClosureSha256, approvedImports: approvedOf(manifest.modules),
    modules: manifest.modules.map(({ domain, dllSha256, toolchain, sourceClosureSha256 }) => ({ domain, dllSha256, toolchain, sourceClosureSha256 })) };
}
export const readOpsProvenance = (c, digest) => document(opsProvenancePath(c, digest));
export async function publishOpsCandidate(c, manifest, images) {
  const bytes = Buffer.from(JSON.stringify(manifest) + '\n');
  const digest = sha256(bytes);
  const folder = opsCache(c, manifest.sourceClosureSha256);
  for (const m of manifest.modules) {
    const image = images.get(m.domain);
    if (sha256(image) !== m.dllSha256) fail('ops_provenance_invalid', 'Build output changed before publication');
    await writeAtomic(path.join(folder, 'modules', dllName(m)), image, { immutable: true });
  }
  await writeAtomic(opsProvenancePath(c, digest), proof(c, manifest, digest), { immutable: true });
  await writeAtomic(path.join(folder, 'manifest.json'), bytes);
  return digest;
}

export async function verifyOpsCandidate(c, sources, { installed, expected } = {}) {
  if (!sources.modules.length) fail('ops_source_missing', 'No bundled Ops domains');
  const root = installed ? opsProductRoot(c) : opsCache(c, sources.sourceClosureSha256);
  const file = installed ? path.join(root, 'manifests', installed + '.json') : path.join(root, 'manifest.json');
  const bytes = await read(file);
  const digest = sha256(bytes);
  const manifest = parseManifestStrict(utf8(bytes));
  const reject = () => fail('ops_provenance_invalid', 'Ops candidate differs from reviewed build evidence or bundled sources');
  if ((expected && digest !== expected) || (installed && digest !== installed) ||
      !matches(manifest, { schema: 'ue427-ops-pack-v1', ...identity(c), sourceClosureSha256: sources.sourceClosureSha256 }) ||
      !Array.isArray(manifest.modules) || manifest.modules.length !== sources.modules.length) reject();
  for (const [index, m] of manifest.modules.entries()) {
    const { domain, sourceClosureSha256, operations, capabilities } = sources.modules[index];
    if (!matches(m, { domain, sourceClosureSha256, operations, capabilities, abiVersion: OPS_ABI, delayImports: false }) ||
        !isSha(m.dllSha256) || typeof m.toolchain !== 'string' || !/^Visual Studio 2019 [\d.]+ \/ Windows [\d.]+ SDK$/.test(m.toolchain)) reject();
  }
  const evidence = proof(c, manifest, digest);
  if (!same(await optional(() => readOpsProvenance(c, digest)), evidence)) reject();
  for (const m of manifest.modules) {
    if (sha256(await read(path.join(root, 'modules', dllName(m)), 128 * 1024 * 1024)) !== m.dllSha256) reject();
  }
  return { ...evidence, manifest, root, bytes };
}

export async function stageOpsCandidate(c, verified) {
  const product = opsProductRoot(c);
  for (const m of verified.manifest.modules) {
    const file = path.join('modules', dllName(m));
    const image = await read(path.join(verified.root, file), 128 * 1024 * 1024);
    if (sha256(image) !== m.dllSha256) fail('ops_cache_changed', 'Ops image changed during staging');
    await writeAtomic(path.join(product, file), image, { immutable: true });
  }
  await writeAtomic(path.join(product, 'manifests', verified.candidateManifestSha256 + '.json'), verified.bytes, { immutable: true });
}

// Dry run only. Even an unreferenced image may still be mapped by another Editor.
export async function planOpsCleanup(c, trust, candidate) {
  const product = opsProductRoot(c);
  const retained = new Map();
  const keep = (digest, reason) => {
    if (isSha(digest)) retained.set(digest, [...(retained.get(digest) ?? []), reason]);
  };
  keep(trust?.activeManifestSha256, 'active');
  keep(trust?.previousManifestSha256, 'previous');
  keep(candidate, 'candidate');
  const list = dir => optional(async () => fs.readdir(await localPath(dir)), []);
  const transactions = userPath(c, 'OpsTransactions', key(c));
  for (const name of await list(transactions)) {
    const id = name.slice(0, -5);
    if (!name.endsWith('.json') || !isUuid(id)) continue;
    const tx = await readOpsTransaction(c, id);
    if (!['committed', 'failed'].includes(tx.state)) keep(tx.candidateManifestSha256, tx.state);
  }
  const images = new Map();
  const plan = [];
  for (const file of await list(path.join(product, 'manifests'))) {
    const digest = file.slice(0, -5);
    if (!file.endsWith('.json') || !isSha(digest)) continue;
    const reasons = retained.get(digest) ?? [];
    plan.push({ file, reasons, candidate: !reasons.length });
    if (reasons.length) {
      const data = await read(path.join(product, 'manifests', file));
      if (sha256(data) !== digest) fail('ops_manifest_invalid', 'Retained manifest changed');
      for (const m of parseManifestStrict(utf8(data)).modules) {
        const name = dllName(m);
        images.set(name, [...(images.get(name) ?? []), ...reasons]);
      }
    }
  }
  for (const file of await list(path.join(product, 'modules'))) {
    if (!/^\w+Ops_[a-f0-9]{64}\.dll$/.test(file)) continue;
    plan.push({ file, reasons: images.get(file) ?? ['possibly_resident'], candidate: !images.has(file) });
  }
  return plan;
}
