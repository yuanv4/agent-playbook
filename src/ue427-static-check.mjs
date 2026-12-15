import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { dirname, extname, join, relative, resolve } from 'node:path';

export const UE5_FORBIDDEN_SYMBOLS = /\b(?:TObjectPtr\s*<|UWorldPartition|UMassEntitySubsystem|UNanite|FLumen|FIris|FTopLevelAssetPath|UAssetRegistrySubsystem|UE::Math::TVector)/;
export const EDITOR_ONLY_MODULES = Object.freeze(['UnrealEd', 'UMGEditor', 'BlueprintGraph', 'EditorStyle', 'Kismet', 'AssetTools']);

const SKIP_DIRS = new Set(['node_modules', '.git', 'Intermediate', 'Binaries', 'Saved', 'DerivedDataCache', '.vs', '.idea']);

function walkFiles(dir, pred, out = [], maxFiles = 5000) {
  if (!existsSync(dir) || out.length >= maxFiles) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (out.length >= maxFiles) break;
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, pred, out, maxFiles);
    else if (pred(full)) out.push(full);
  }
  return out;
}

function stripCommentsPreserveLines(text) {
  let out = '';
  let i = 0;
  let inBlock = false;
  let inLine = false;
  let inString = false;
  let quote = '';
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (inLine) {
      if (ch === '\n') { inLine = false; out += '\n'; }
      else out += ' ';
      i += 1;
      continue;
    }
    if (inBlock) {
      if (ch === '*' && next === '/') { inBlock = false; out += '  '; i += 2; continue; }
      out += ch === '\n' ? '\n' : ' ';
      i += 1;
      continue;
    }
    if (inString) {
      out += ch;
      if (ch === '\\' && i + 1 < text.length) { out += next; i += 2; continue; }
      if (ch === quote) inString = false;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '/') { inLine = true; out += '  '; i += 2; continue; }
    if (ch === '/' && next === '*') { inBlock = true; out += '  '; i += 2; continue; }
    if (ch === '"' || ch === "'") { inString = true; quote = ch; out += ch; i += 1; continue; }
    out += ch;
    i += 1;
  }
  return out;
}

function lineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i += 1) {
    if (text[i] === '\n') line += 1;
  }
  return line;
}

/**
 * Strip if (Target.bBuildEditor) / if (Target.Type == TargetType.Editor) guarded blocks
 * from C# .Build.cs text so legitimate editor-conditional dependencies are not flagged.
 */
function stripEditorGuardedBlocks(csText) {
  const guardRe = /if\s*\([^)]*(?:Target\.bBuildEditor|Target\.Type\s*==\s*TargetType\.Editor)[^)]*\)/g;
  let result = '';
  let cursor = 0;
  for (const match of csText.matchAll(guardRe)) {
    const start = match.index;
    if (start < cursor) continue;
    result += csText.slice(cursor, start);
    let i = start + match[0].length;
    while (i < csText.length && /\s/.test(csText[i])) i += 1;
    if (csText[i] === '{') {
      let depth = 0;
      while (i < csText.length) {
        if (csText[i] === '{') depth += 1;
        else if (csText[i] === '}') {
          depth -= 1;
          if (depth === 0) { i += 1; break; }
        }
        i += 1;
      }
    } else {
      const semi = csText.indexOf(';', i);
      i = semi >= 0 ? semi + 1 : csText.length;
    }
    const skipped = csText.slice(start, i);
    result += skipped.replace(/[^\n]/g, ' ');
    cursor = i;
  }
  result += csText.slice(cursor);
  return result;
}

export function checkUe427CppDirectory(rootDir, { baseDir = rootDir, maxFiles = 5000, maxIssues = 200 } = {}) {
  const files = walkFiles(rootDir, (p) => /\.(?:h|hpp|cpp|inl)$/i.test(p), [], maxFiles);
  const issues = [];
  let truncated = false;

  const pushIssue = (issue) => {
    if (issues.length >= maxIssues) { truncated = true; return; }
    issues.push(issue);
  };

  for (const file of files) {
    const rel = relative(baseDir, file).replace(/\\/g, '/');
    const text = readFileSync(file, 'utf8');
    const lines = text.split(/\r?\n/);

    const includeLines = [];
    for (let idx = 0; idx < lines.length; idx += 1) {
      if (/^\s*#include\s+/.test(lines[idx])) {
        includeLines.push({ line: idx + 1, text: lines[idx] });
      }
    }
    const genIdx = includeLines.findIndex((item) => item.text.includes('.generated.h'));
    if (genIdx >= 0 && genIdx !== includeLines.length - 1) {
      pushIssue({
        rule: 'generated_header_order',
        severity: 'error',
        file: rel,
        line: includeLines[genIdx].line,
        message: `${rel}: *.generated.h must be the last #include`,
      });
    }

    const stripped = stripCommentsPreserveLines(text);
    const ue5Match = UE5_FORBIDDEN_SYMBOLS.exec(stripped);
    if (ue5Match) {
      pushIssue({
        rule: 'ue5_forbidden_symbol',
        severity: 'error',
        file: rel,
        line: lineNumberAt(stripped, ue5Match.index),
        message: `${rel}: contains forbidden UE5-only symbol (${ue5Match[0].trim()})`,
      });
    }

    const fgcMatch = /\b(?:class|struct)\s+[A-Za-z_][A-Za-z0-9_]*\s*:[^{;]*\bFGCObject\b/.exec(stripped);
    if (fgcMatch && !/\bAddReferencedObjects\s*\(/.test(stripped)) {
      pushIssue({
        rule: 'fgcobject_missing_add_referenced_objects',
        severity: 'error',
        file: rel,
        line: lineNumberAt(stripped, fgcMatch.index),
        message: `${rel}: FGCObject subclass must declare AddReferencedObjects`,
      });
    }
  }

  return { checkedFiles: files.length, issues, truncated };
}

export function checkUe427ModuleBoundaries(rootDir, { baseDir = rootDir, allowEditorGuards = true, maxIssues = 200 } = {}) {
  const manifests = walkFiles(rootDir, (p) => p.endsWith('.uplugin') || p.endsWith('.uproject'));
  const issues = [];
  let checkedBuildFiles = 0;
  let truncated = false;

  const pushIssue = (issue) => {
    if (issues.length >= maxIssues) { truncated = true; return; }
    issues.push(issue);
  };

  for (const manifestPath of manifests) {
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    } catch {
      continue;
    }
    const manifestDir = dirname(manifestPath);
    for (const mod of manifest.Modules ?? []) {
      if (mod?.Type !== 'Runtime' || typeof mod.Name !== 'string') continue;
      const buildCs = join(manifestDir, 'Source', mod.Name, `${mod.Name}.Build.cs`);
      if (!existsSync(buildCs)) continue;
      checkedBuildFiles += 1;
      const rel = relative(baseDir, buildCs).replace(/\\/g, '/');
      const raw = readFileSync(buildCs, 'utf8');
      let stripped = stripCommentsPreserveLines(raw);
      if (allowEditorGuards) stripped = stripEditorGuardedBlocks(stripped);
      for (const edMod of EDITOR_ONLY_MODULES) {
        const modMatch = new RegExp(`["']${edMod}["']`).exec(stripped);
        if (modMatch) {
          pushIssue({
            rule: 'runtime_depends_on_editor_module',
            severity: 'error',
            file: rel,
            line: lineNumberAt(stripped, modMatch.index),
            message: `${rel}: Runtime module depends on Editor-only ${edMod}`,
          });
        }
      }
    }
  }

  return { checkedManifests: manifests.length, checkedBuildFiles, issues, truncated };
}

export function checkUe427Project(projectPath, { maxFiles = 5000, maxIssues = 200 } = {}) {
  if (typeof projectPath !== 'string' || !projectPath || extname(projectPath).toLowerCase() !== '.uproject') {
    throw new TypeError('projectPath must point to a .uproject file');
  }
  const resolved = resolve(projectPath);
  if (!existsSync(resolved)) {
    throw new Error(`Project file not found: ${resolved}`);
  }
  const projectDir = dirname(resolved);
  const issues = [];
  let checkedFiles = 0;
  let truncated = false;

  for (const sub of ['Source', 'Plugins']) {
    const dir = join(projectDir, sub);
    if (!existsSync(dir)) continue;
    const remaining = Math.max(0, maxIssues - issues.length);
    const res = checkUe427CppDirectory(dir, { baseDir: projectDir, maxFiles, maxIssues: remaining });
    checkedFiles += res.checkedFiles;
    issues.push(...res.issues);
    if (res.truncated) truncated = true;
  }

  const modRes = checkUe427ModuleBoundaries(projectDir, {
    baseDir: projectDir,
    allowEditorGuards: true,
    maxIssues: Math.max(0, maxIssues - issues.length),
  });
  issues.push(...modRes.issues);
  if (modRes.truncated) truncated = true;

  return {
    ok: issues.length === 0,
    project: resolved,
    checkedFiles,
    checkedManifests: modRes.checkedManifests,
    checkedBuildFiles: modRes.checkedBuildFiles,
    issues,
    truncated,
  };
}
