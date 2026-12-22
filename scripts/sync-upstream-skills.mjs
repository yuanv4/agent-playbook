import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import {
  checkoutCommitPaths,
  DEFAULT_LOCK_PATH,
  fetchCommit,
  getFirstPartySkillNames,
  git,
  initTempGitRepo,
  inspectCommitPaths,
  loadUpstreamSkillsLock,
  parseSourceUrlMap,
  resolveRemoteBranchHead,
  resolveSourceUrl,
  validateSkillDirectory,
} from './upstream-skills.mjs';

const MAX_DIFF_REPORT_BYTES = 20 * 1024;

function resolveObjectId(gitDir, commit, relPath) {
  const result = git(['-C', gitDir, 'rev-parse', '--verify', `${commit}:${relPath}`], { allowFail: true });
  return result.status === 0 ? result.stdout.trim() : null;
}

function truncateUtf8Safe(text, maxBytes) {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) {
    return { snippet: text, truncated: false };
  }
  let used = 0;
  const kept = [];
  for (const line of text.split('\n')) {
    const lineBytes = Buffer.byteLength(line, 'utf8') + (kept.length > 0 ? 1 : 0);
    if (used + lineBytes > maxBytes) {
      if (kept.length === 0) {
        let partial = '';
        for (const ch of line) {
          const chBytes = Buffer.byteLength(ch, 'utf8');
          if (used + chBytes > maxBytes) break;
          partial += ch;
          used += chBytes;
        }
        kept.push(partial);
      }
      return { snippet: kept.join('\n'), truncated: true };
    }
    kept.push(line);
    used += lineBytes;
  }
  return { snippet: kept.join('\n'), truncated: false };
}

function makeCodeFence(content) {
  let longest = 0;
  for (const match of content.matchAll(/`+/g)) {
    if (match[0].length > longest) longest = match[0].length;
  }
  return '`'.repeat(Math.max(3, longest + 1));
}

function buildMarkdownReport(report) {
  const lines = [
    '## Upstream Skills Sync',
    '',
    '此 PR 由每日定时同步任务自动生成，更新 `skills/upstream-skills.json` 中已变更追踪路径的上游 commit SHA。合并到 `main` 后，CI 会自动将最新自研 + 精选外部技能聚合发布到 `release` 分支。',
    '',
    '| Source | Status | Commit | Changed Skills | Compare |',
    '| --- | --- | --- | --- | --- |',
  ];

  for (const s of report.sources) {
    const oldShort = s.oldCommit.slice(0, 7);
    const newShort = s.newCommit.slice(0, 7);
    const commitCell = s.oldCommit === s.newCommit ? `\`${oldShort}\`` : `\`${oldShort}\` → \`${newShort}\``;
    const changedItems = [
      ...s.changedSkills.map(n => `\`${n}\``),
      ...(s.changedLicense ? ['`LICENSE`'] : []),
    ];
    const changedCell = changedItems.length ? changedItems.join(', ') : '—';
    const compareCell = s.compareUrl ? `[compare](${s.compareUrl})` : '—';
    lines.push(`| \`${s.repo}\` | ${s.status} | ${commitCell} | ${changedCell} | ${compareCell} |`);
  }

  let remainingDiffBudget = MAX_DIFF_REPORT_BYTES;
  for (const s of report.sources) {
    if (s.status !== 'updated') continue;
    lines.push('');
    lines.push(`### \`${s.repo}\` (\`${s.oldCommit.slice(0, 7)}\` → \`${s.newCommit.slice(0, 7)}\`)`);
    if (s.diffStat) {
      lines.push('');
      lines.push('```text');
      lines.push(s.diffStat.trimEnd());
      lines.push('```');
    }
    if (s.diffPreview && remainingDiffBudget >= 128) {
      const { snippet: rawSnippet, truncated } = truncateUtf8Safe(s.diffPreview, remainingDiffBudget);
      const snippet = rawSnippet.trimEnd();
      const fence = makeCodeFence(snippet);
      remainingDiffBudget = Math.max(0, remainingDiffBudget - Buffer.byteLength(snippet, 'utf8'));
      lines.push('');
      lines.push('<details><summary>Diff preview</summary>');
      lines.push('');
      lines.push(`${fence}diff`);
      lines.push(snippet);
      if (truncated) lines.push('... (truncated; see upstream compare link for full diff)');
      lines.push(fence);
      lines.push('');
      lines.push('</details>');
    }
  }

  return lines.join('\n') + '\n';
}

export function syncUpstreamSkills({
  lockPath = DEFAULT_LOCK_PATH,
  write = false,
  reportJson,
  reportMd,
  sourceUrlMap = new Map(),
} = {}) {
  const firstPartyNames = getFirstPartySkillNames();
  const lock = loadUpstreamSkillsLock(lockPath, firstPartyNames);
  const updatedLock = structuredClone(lock);
  const workRoot = mkdtempSync(join(tmpdir(), 'playbook-skills-sync-'));
  const results = [];
  let updatedCount = 0;

  try {
    for (let i = 0; i < lock.sources.length; i++) {
      const source = lock.sources[i];
      const url = resolveSourceUrl(source, sourceUrlMap);
      const headSha = resolveRemoteBranchHead(url, source.branch);

      if (headSha === source.commit) {
        results.push({
          id: source.id,
          repo: source.repo,
          branch: source.branch,
          status: 'unchanged',
          oldCommit: source.commit,
          newCommit: headSha,
          changedSkills: [],
          changedLicense: false,
          changedPaths: [],
          compareUrl: null,
          diffStat: '',
          diffPreview: '',
        });
        continue;
      }

      const oldShort = source.commit.slice(0, 7);
      const newShort = headSha.slice(0, 7);
      const compareUrl = `https://github.com/${source.repo}/compare/${oldShort}...${newShort}`;
      const gitDir = join(workRoot, source.id);
      initTempGitRepo(gitDir);
      fetchCommit(gitDir, url, source.branch, source.commit);
      fetchCommit(gitDir, url, source.branch, headSha);

      const trackedPaths = [source.license, ...source.skills.map(s => s.path)];
      const missingPaths = [];
      const changedPaths = [];
      const changedSkills = [];
      let changedLicense = false;

      for (const relPath of trackedPaths) {
        const oldOid = resolveObjectId(gitDir, source.commit, relPath);
        const newOid = resolveObjectId(gitDir, headSha, relPath);
        if (!newOid) {
          missingPaths.push(relPath);
          continue;
        }
        if (oldOid !== newOid) {
          changedPaths.push(relPath);
          if (relPath === source.license) changedLicense = true;
          else {
            const skill = source.skills.find(s => s.path === relPath);
            if (skill) changedSkills.push(skill.name);
          }
        }
      }

      if (missingPaths.length > 0) {
        throw new Error(
          `Upstream ${source.repo} removed or renamed tracked path(s) between ${oldShort} and ${newShort}: ${missingPaths.join(', ')} (compare: ${compareUrl})`
        );
      }

      if (changedPaths.length === 0) {
        results.push({
          id: source.id,
          repo: source.repo,
          branch: source.branch,
          status: 'no_tracked_changes',
          oldCommit: source.commit,
          newCommit: headSha,
          changedSkills: [],
          changedLicense: false,
          changedPaths: [],
          compareUrl,
          diffStat: '',
          diffPreview: '',
        });
        continue;
      }

      // Fail-closed validation of all tracked paths at the candidate HEAD before accepting the bump.
      inspectCommitPaths(gitDir, headSha, source.license, source.skills);
      checkoutCommitPaths(gitDir, headSha, trackedPaths);
      for (const skill of source.skills) {
        validateSkillDirectory(join(gitDir, skill.path), skill.name, { external: true });
      }

      const diffStat = git(['-C', gitDir, 'diff', '--no-ext-diff', '--stat', source.commit, headSha, '--', ...changedPaths]).stdout;
      const diffPreview = git(['-C', gitDir, 'diff', '--no-ext-diff', source.commit, headSha, '--', ...changedPaths]).stdout;

      updatedLock.sources[i].commit = headSha;
      updatedCount++;
      results.push({
        id: source.id,
        repo: source.repo,
        branch: source.branch,
        status: 'updated',
        oldCommit: source.commit,
        newCommit: headSha,
        changedSkills: changedSkills.sort(),
        changedLicense,
        changedPaths,
        compareUrl,
        diffStat,
        diffPreview,
      });
    }

    const report = {
      updated: updatedCount > 0,
      updatedCount,
      sources: results,
    };

    if (write && updatedCount > 0) {
      writeFileSync(lockPath, JSON.stringify(updatedLock, null, 2) + '\n');
    }
    if (reportJson) {
      mkdirSync(dirname(resolve(reportJson)), { recursive: true });
      writeFileSync(resolve(reportJson), JSON.stringify(report, null, 2) + '\n');
    }
    if (reportMd) {
      mkdirSync(dirname(resolve(reportMd)), { recursive: true });
      writeFileSync(resolve(reportMd), buildMarkdownReport(report));
    }

    return report;
  } finally {
    rmSync(workRoot, { recursive: true, force: true });
  }
}

function parseCliArgs(argv) {
  let lockPath = DEFAULT_LOCK_PATH;
  let write = false;
  let reportJson;
  let reportMd;
  const sourceUrls = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--lock') {
      if (!argv[i + 1]) throw new Error('Missing path after --lock');
      lockPath = resolve(argv[++i]);
    } else if (arg === '--write') {
      write = true;
    } else if (arg === '--report-json') {
      if (!argv[i + 1]) throw new Error('Missing path after --report-json');
      reportJson = argv[++i];
    } else if (arg === '--report-md') {
      if (!argv[i + 1]) throw new Error('Missing path after --report-md');
      reportMd = argv[++i];
    } else if (arg === '--source-url') {
      if (!argv[i + 1]) throw new Error('Missing <id>=<url> after --source-url');
      sourceUrls.push(argv[++i]);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return { lockPath, write, reportJson, reportMd, sourceUrlMap: parseSourceUrlMap(sourceUrls) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const opts = parseCliArgs(process.argv.slice(2));
  const report = syncUpstreamSkills(opts);
  for (const s of report.sources) {
    console.log(`${s.id}: ${s.status} (${s.oldCommit.slice(0, 7)} -> ${s.newCommit.slice(0, 7)})`);
  }
}
