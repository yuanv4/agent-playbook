import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const STRICT_SEMVER_RE = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const IGNORED_ROOT_ENTRIES = new Set(['.git', '.gitattributes']);
const PLUGIN_MANIFEST_REL = join('plugins', 'altair-mode', 'plugin.json');

export function parseStrictSemver(version) {
  if (typeof version !== 'string' || !STRICT_SEMVER_RE.test(version)) return null;
  const rawParts = version.split('.');
  const parsed = rawParts.map(Number);
  if (parsed.some((n, i) => !Number.isSafeInteger(n) || String(n) !== rawParts[i])) return null;
  return parsed;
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

function hasReleaseEntries(dir) {
  for (const name of readdirSync(dir)) {
    if (!IGNORED_ROOT_ENTRIES.has(name)) return true;
  }
  return false;
}

function isRealFile(filePath) {
  try {
    const st = lstatSync(filePath);
    return !st.isSymbolicLink() && st.isFile();
  } catch {
    return false;
  }
}

function isRealDir(dirPath) {
  try {
    const st = lstatSync(dirPath);
    return !st.isSymbolicLink() && st.isDirectory();
  } catch {
    return false;
  }
}

const EXPECTED_PLUGIN_NAME = 'altair-mode';
const LEGACY_FLAT_PACKAGE_NAMES = new Set(['playbook-ue427-mcp', 'agent-playbook', 'altair-mode']);

function matchesLegacyMigration(releaseDir, legacyName) {
  if (typeof legacyName !== 'string' || !legacyName) return false;
  if (legacyName === 'legacy-flat') {
    const pkgPath = join(releaseDir, 'package.json');
    if (!isRealFile(pkgPath) || !isRealDir(join(releaseDir, 'skills'))) return false;
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
      return Boolean(pkg && typeof pkg === 'object' && !Array.isArray(pkg)
        && LEGACY_FLAT_PACKAGE_NAMES.has(pkg.name)
        && parseStrictSemver(pkg.version) !== null);
    } catch {
      return false;
    }
  }
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(legacyName)) return false;
  const pluginsDir = join(releaseDir, 'plugins');
  const legacyDir = join(pluginsDir, legacyName);
  const manifestPath = join(legacyDir, 'plugin.json');
  if (!isRealDir(pluginsDir) || !isRealDir(legacyDir) || !isRealFile(manifestPath)) return false;
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    return Boolean(manifest && typeof manifest === 'object' && !Array.isArray(manifest)
      && manifest.name === legacyName
      && parseStrictSemver(manifest.version) !== null);
  } catch {
    return false;
  }
}

export function evaluateReleaseVersion({ builtDir, releaseDir, allowMigrationFrom } = {}) {
  if (!builtDir) {
    throw new Error('builtDir is required');
  }
  const resolvedBuilt = resolve(builtDir);
  const builtPluginPath = join(resolvedBuilt, PLUGIN_MANIFEST_REL);
  if (!existsSync(builtPluginPath)) {
    throw new Error(`Missing built plugin manifest: ${builtPluginPath}`);
  }
  const builtManifest = JSON.parse(readFileSync(builtPluginPath, 'utf8'));
  if (builtManifest?.name !== EXPECTED_PLUGIN_NAME) {
    throw new Error(`Built plugin.json name must be ${JSON.stringify(EXPECTED_PLUGIN_NAME)}, got ${JSON.stringify(builtManifest?.name)}`);
  }
  const builtVersion = builtManifest?.version;
  if (!parseStrictSemver(builtVersion)) {
    throw new Error(`Built plugin.json version must be strict X.Y.Z semver, got ${JSON.stringify(builtVersion)}`);
  }

  const { digest: builtDigest, files: builtFiles } = computeReleaseTreeDigest(resolvedBuilt);

  const resolvedRelease = releaseDir ? resolve(releaseDir) : null;
  if (!resolvedRelease || !existsSync(resolvedRelease) || !hasReleaseEntries(resolvedRelease)) {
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

  const releasePluginPath = join(resolvedRelease, PLUGIN_MANIFEST_REL);
  if (!existsSync(releasePluginPath)) {
    if (allowMigrationFrom && matchesLegacyMigration(resolvedRelease, allowMigrationFrom)) {
      return {
        ok: true,
        decision: 'publish',
        reason: 'explicit_migration',
        builtVersion,
        releaseVersion: null,
        builtDigest,
        releaseDigest: null,
        changedFiles: [],
      };
    }
    return {
      ok: false,
      decision: 'reject_invalid_release',
      reason: 'missing_release_manifest',
      builtVersion,
      releaseVersion: null,
      builtDigest,
      releaseDigest: null,
      changedFiles: [],
    };
  }

  let releaseVersion = null;
  try {
    if (!isRealFile(releasePluginPath)) throw new Error('release plugin manifest must be a regular file');
    const releaseManifest = JSON.parse(readFileSync(releasePluginPath, 'utf8'));
    if (!releaseManifest || typeof releaseManifest !== 'object' || Array.isArray(releaseManifest) || releaseManifest.name !== EXPECTED_PLUGIN_NAME) {
      throw new Error('release plugin manifest name mismatch');
    }
    releaseVersion = releaseManifest.version ?? null;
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
  let allowMigrationFrom;
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--built-dir') {
      if (!argv[i + 1]) throw new Error('Missing path after --built-dir');
      builtDir = argv[++i];
    } else if (arg === '--release-dir') {
      if (!argv[i + 1]) throw new Error('Missing path after --release-dir');
      releaseDir = argv[++i];
    } else if (arg === '--allow-migration-from') {
      if (!argv[i + 1]) throw new Error('Missing legacy source after --allow-migration-from');
      allowMigrationFrom = argv[++i];
    } else if (arg === '--json') {
      json = true;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  if (!builtDir) {
    throw new Error('Usage: node scripts/check-release-version.mjs --built-dir <dir> [--release-dir <dir>] [--allow-migration-from <legacy>] [--json]');
  }
  return { builtDir, releaseDir, allowMigrationFrom, json };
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
  if (result.reason === 'missing_release_manifest') {
    return `Release rejected (${result.decision}): existing non-empty release directory is missing ${PLUGIN_MANIFEST_REL}. Pass --allow-migration-from <legacy> only for an explicit layout or plugin rename migration.`;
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
