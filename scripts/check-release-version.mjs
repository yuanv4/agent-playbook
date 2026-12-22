import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const STRICT_SEMVER_RE = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const IGNORED_ROOT_ENTRIES = new Set(['.git', '.gitattributes']);
const PLUGIN_MANIFEST_REL = join('plugins', 'agent-playbook', 'plugin.json');

export function parseStrictSemver(version) {
  if (typeof version !== 'string' || !STRICT_SEMVER_RE.test(version)) return null;
  return version.split('.').map(Number);
}

export function compareSemver(a, b) {
  const pa = parseStrictSemver(a);
  const pb = parseStrictSemver(b);
  if (!pa) throw new Error(`Invalid strict X.Y.Z semver: ${JSON.stringify(a)}`);
  if (!pb) throw new Error(`Invalid strict X.Y.Z semver: ${JSON.stringify(b)}`);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1;
  }
  return 0;
}

function compareCodeUnits(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function computeReleaseTreeDigest(rootDir) {
  const root = resolve(rootDir);
  if (!existsSync(root) || !lstatSync(root).isDirectory()) {
    throw new Error(`Release tree directory does not exist: ${root}`);
  }
  const files = new Map();

  const walk = (dir, relPrefix) => {
    const entries = readdirSync(dir).sort(compareCodeUnits);
    for (const name of entries) {
      if (!relPrefix && IGNORED_ROOT_ENTRIES.has(name)) continue;
      const fullPath = join(dir, name);
      const relPath = relPrefix ? `${relPrefix}/${name}` : name;
      const stat = lstatSync(fullPath);
      if (stat.isSymbolicLink()) {
        throw new Error(`Refusing symlink in release tree: ${relPath}`);
      }
      if (stat.isDirectory()) {
        walk(fullPath, relPath);
      } else if (stat.isFile()) {
        const fileHash = createHash('sha256').update(readFileSync(fullPath)).digest('hex');
        const mode = process.platform !== 'win32' && (stat.mode & 0o111) !== 0 ? 'x' : '-';
        files.set(relPath, { fileHash, mode });
      } else {
        throw new Error(`Unsupported file type in release tree: ${relPath}`);
      }
    }
  };

  walk(root, '');

  const hasher = createHash('sha256');
  for (const relPath of [...files.keys()].sort(compareCodeUnits)) {
    const { fileHash, mode } = files.get(relPath);
    hasher.update(`${relPath}\0${mode}\0${fileHash}\n`);
  }
  return { digest: hasher.digest('hex'), files };
}

function diffTreeFiles(builtFiles, releaseFiles) {
  const allPaths = new Set([...builtFiles.keys(), ...releaseFiles.keys()]);
  const changed = [];
  for (const relPath of [...allPaths].sort(compareCodeUnits)) {
    const a = builtFiles.get(relPath);
    const b = releaseFiles.get(relPath);
    if (!a || !b || a.fileHash !== b.fileHash || a.mode !== b.mode) {
      changed.push(relPath);
    }
  }
  return changed;
}

export function evaluateReleaseVersion({ builtDir, releaseDir } = {}) {
  if (!builtDir) {
    throw new Error('builtDir is required');
  }
  const resolvedBuilt = resolve(builtDir);
  const builtPluginPath = join(resolvedBuilt, PLUGIN_MANIFEST_REL);
  if (!existsSync(builtPluginPath)) {
    throw new Error(`Missing built plugin manifest: ${builtPluginPath}`);
  }
  const builtManifest = JSON.parse(readFileSync(builtPluginPath, 'utf8'));
  const builtVersion = builtManifest?.version;
  if (!parseStrictSemver(builtVersion)) {
    throw new Error(`Built plugin.json version must be strict X.Y.Z semver, got ${JSON.stringify(builtVersion)}`);
  }

  const { digest: builtDigest, files: builtFiles } = computeReleaseTreeDigest(resolvedBuilt);

  const releasePluginPath = releaseDir ? join(resolve(releaseDir), PLUGIN_MANIFEST_REL) : null;
  if (!releaseDir || !existsSync(resolve(releaseDir)) || !existsSync(releasePluginPath)) {
    return {
      ok: true,
      decision: 'publish',
      reason: 'first_release',
      builtVersion,
      releaseVersion: null,
      builtDigest,
      releaseDigest: null,
      changedFiles: [],
    };
  }

  let releaseVersion = null;
  try {
    const releaseManifest = JSON.parse(readFileSync(releasePluginPath, 'utf8'));
    releaseVersion = releaseManifest?.version ?? null;
  } catch {
    return {
      ok: false,
      decision: 'reject_invalid_release',
      reason: 'invalid_release_manifest',
      builtVersion,
      releaseVersion: null,
      builtDigest,
      releaseDigest: null,
      changedFiles: [],
    };
  }

  if (!parseStrictSemver(releaseVersion)) {
    return {
      ok: false,
      decision: 'reject_invalid_release',
      reason: 'invalid_release_semver',
      builtVersion,
      releaseVersion: typeof releaseVersion === 'string' ? releaseVersion : null,
      builtDigest,
      releaseDigest: null,
      changedFiles: [],
    };
  }

  const cmp = compareSemver(builtVersion, releaseVersion);
  if (cmp < 0) {
    return {
      ok: false,
      decision: 'reject_downgrade',
      reason: 'version_downgrade',
      builtVersion,
      releaseVersion,
      builtDigest,
      releaseDigest: null,
      changedFiles: [],
    };
  }
  if (cmp > 0) {
    return {
      ok: true,
      decision: 'publish',
      reason: 'version_bump',
      builtVersion,
      releaseVersion,
      builtDigest,
      releaseDigest: null,
      changedFiles: [],
    };
  }

  const { digest: releaseDigest, files: releaseFiles } = computeReleaseTreeDigest(resolve(releaseDir));
  if (builtDigest === releaseDigest) {
    return {
      ok: true,
      decision: 'skip',
      reason: 'unchanged',
      builtVersion,
      releaseVersion,
      builtDigest,
      releaseDigest,
      changedFiles: [],
    };
  }

  return {
    ok: false,
    decision: 'reject_same_version_drift',
    reason: 'content_changed_without_version_bump',
    builtVersion,
    releaseVersion,
    builtDigest,
    releaseDigest,
    changedFiles: diffTreeFiles(builtFiles, releaseFiles),
  };
}

function parseCliArgs(argv) {
  let builtDir;
  let releaseDir;
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--built-dir') {
      if (!argv[i + 1]) throw new Error('Missing path after --built-dir');
      builtDir = argv[++i];
    } else if (arg === '--release-dir') {
      if (!argv[i + 1]) throw new Error('Missing path after --release-dir');
      releaseDir = argv[++i];
    } else if (arg === '--json') {
      json = true;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  if (!builtDir) {
    throw new Error('Usage: node scripts/check-release-version.mjs --built-dir <dir> [--release-dir <dir>] [--json]');
  }
  return { builtDir, releaseDir, json };
}

function formatFailure(result) {
  if (result.decision === 'reject_same_version_drift') {
    const preview = result.changedFiles.slice(0, 20).map(f => `  - ${f}`).join('\n');
    const extra = result.changedFiles.length > 20
      ? `\n  ... and ${result.changedFiles.length - 20} more`
      : '';
    return [
      `Release rejected: content changed at version ${result.builtVersion} without a manual version bump.`,
      'Bump "version" in config/plugin/plugin.json before publishing to release.',
      'Changed files:',
      preview + extra,
    ].join('\n');
  }
  if (result.decision === 'reject_downgrade') {
    return `Release rejected: built version ${result.builtVersion} is lower than existing release version ${result.releaseVersion}.`;
  }
  return `Release rejected (${result.decision}): existing release manifest is invalid (version=${JSON.stringify(result.releaseVersion)}).`;
}

const samePath = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
if (process.argv[1] && samePath(resolve(process.argv[1]), fileURLToPath(import.meta.url))) {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    const result = evaluateReleaseVersion(opts);
    if (opts.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`${result.decision}: ${result.reason} (built=${result.builtVersion}, release=${result.releaseVersion ?? 'none'})`);
    }
    if (!result.ok) {
      console.error(formatFailure(result));
      process.exit(1);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
