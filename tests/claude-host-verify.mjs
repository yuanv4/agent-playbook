import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { parseSkillMarkdown } from '../skills/catalog.mjs';
import { agentSkills as allSkills, manualSkills, agentUeSkills as ueSkills } from './fixtures/bundled-skills.mjs';

const claude = process.argv[2];
assert(process.argv.length === 3 && isAbsolute(claude), '用法 node tests/claude-host-verify.mjs (Get-Command claude.exe).Source');
const run = promisify(execFile);
const model = 'claude-sonnet-4-6';
const fakeKey = 'local-test-only';

function reply(res) {
  const usage = { input_tokens: 1, output_tokens: 1 };
  const message = { id: 'msg_local', type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage };
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const event of [
    { type: 'message_start', message },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage },
    { type: 'message_stop' },
  ]) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  res.end();
}

const server = createServer();
const root = mkdtempSync(join(tmpdir(), 'claude-host-verify-'));
const project = join(root, 'project');
const home = join(root, 'home');
let stage = '隔离环境';
try {
  mkdirSync(home);
  await once(server.listen(0, '127.0.0.1'), 'listening');
  const url = `http://127.0.0.1:${server.address().port}`;
  const env = {
    ...(process.platform === 'win32' && { SystemRoot: process.env.SystemRoot, PATH: join(process.env.SystemRoot, 'System32') }),
    HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, CLAUDE_CONFIG_DIR: join(home, '.claude'),
    TEMP: root, TMP: root, TMPDIR: root, ANTHROPIC_BASE_URL: url, ANTHROPIC_API_KEY: fakeKey,
    HTTP_PROXY: url, HTTPS_PROXY: url, ALL_PROXY: url, NO_PROXY: '127.0.0.1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1', DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1',
  };
  const options = { env, timeout: 15_000, windowsHide: true };
  stage = '导出技能';
  await run(process.execPath, [join(import.meta.dirname, '../skills/export.mjs'), 'claude', project, 'all'], { ...options, cwd: root });
  const skills = new Map(allSkills.map(name => {
    const skill = parseSkillMarkdown(readFileSync(join(project, '.claude/skills', name, 'SKILL.md'), 'utf8'));
    assert(skill?.content && skill.frontmatter.modelInvocable === ueSkills.includes(name), `${name} 正文或调用设置不符`);
    return [name, skill];
  }));

  let unexpected = false;
  let observation;
  server.on('connect', (_, socket) => { unexpected = true; socket.destroy(); });
  server.on('request', async (req, res) => {
    try {
      assert(!observation && req.method === 'POST' && req.url.split('?')[0] === '/v1/messages');
      assert(req.headers['x-api-key'] === fakeKey && !req.headers.authorization);
      let raw = '';
      for await (const part of req.setEncoding('utf8')) {
        raw += part;
        assert(raw.length < 1_000_000);
      }
      const body = JSON.parse(raw);
      assert(body.stream && body.tools.length === 0);
      const text = blocks => [blocks].flat().map(b => typeof b === 'string' ? b : b?.text).join('\n').replaceAll('\r\n', '\n');
      const userText = text(body.messages.filter(m => m.role === 'user').flatMap(m => m.content));
      const context = `${text(body.system)}\n${userText}`;
      const visible = names => names.filter(name => context.includes(skills.get(name).frontmatter.description)).length;
      observation = { how: userText.includes(skills.get('how').content), manual: visible(manualSkills), ue: visible(ueSkills) };
      reply(res);
    } catch {
      unexpected = true;
      res.writeHead(400).end();
    }
  });

  async function check(prompt, addProject) {
    observation = undefined;
    stage = addProject ? `显式添加项目目录，输入 ${prompt}` : '仅在项目目录启动';
    const { stdout } = await run(claude, [
      '--bare', '--strict-mcp-config', '--no-session-persistence', '--tools', '', '--setting-sources', 'project',
      '--permission-mode', 'dontAsk', '--permission-prompts', 'none', '--model', model,
      ...(addProject ? ['--add-dir', project] : []), '--print', '--verbose', '--output-format', 'stream-json', prompt,
    ], { ...options, cwd: project });
    const events = stdout.trim().split('\n').map(line => JSON.parse(line));
    const init = events.find(event => event.type === 'system' && event.subtype === 'init');
    assert(init?.cwd === project && !init.tools.length && !init.mcp_servers.length, '项目、工具或 MCP 隔离失败');
    assert(!unexpected && observation && events.at(-1)?.result === 'ok', '未得到唯一的回环模拟响应');
    const count = names => allSkills.filter(name => names.includes(name)).length;
    const skills = count(init.skills);
    const commands = count(init.slash_commands);
    if (addProject) assert(skills === allSkills.length && commands === allSkills.length, '未发现全部项目技能和斜杠命令');
    return { version: init.claude_code_version, skills, commands, ...observation };
  }

  const bare = await check('/how', false);
  const normal = await check('offline probe', true);
  const slash = await check('/how', true);
  assert(!normal.how && slash.how, '/how 正文与普通输入对照失败');
  assert(!normal.manual, '普通输入中出现手动技能的描述');
  console.log(`Claude Code ${slash.version}（本机模拟模型，工具和 MCP 已禁用）`);
  console.log(`--bare 仅设工作目录时发现 ${bare.skills} 项项目技能，/how 正文${bare.how ? '已' : '未'}注入`);
  console.log(`加 --add-dir 后发现 ${slash.skills} 项项目技能和 ${slash.commands} 项斜杠命令，/how 全文已注入，普通输入未注入`);
  console.log(`普通请求含手动技能完整描述 ${normal.manual}/${manualSkills.length}，UE ${normal.ue}/${ueSkills.length}。手动限定仅核对元数据和请求，未验证真实模型选择。`);
} catch (error) {
  // Child errors can include the entire model request or a host log.
  console.error(`Claude 验证失败（${stage}）`, error.code === 'ERR_ASSERTION' ? error.message : error.signal ?? error.code ?? error.name);
  process.exitCode = 1;
} finally {
  server.close();
  server.closeAllConnections();
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
