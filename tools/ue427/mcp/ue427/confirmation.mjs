import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { ElicitResultSchema } from '@modelcontextprotocol/sdk/types.js';

function display(value) {
  return JSON.stringify(value).replace(/[\p{Cf}\u007f-\u009f\u2028\u2029]/gu, char =>
    char.split('').map(unit => '\\u' + unit.charCodeAt(0).toString(16).padStart(4, '0')).join(''));
}

function queryMessage(scope) {
  const source = scope.source;
  return [
    '允许在当前 UE4.27 会话中运行' + (scope.replacing ? '替换后的' : '新的') + '原生查询 ' + display(scope.recipeId) + ' 吗？',
    'DLL 拥有编辑器进程的权限。仅在信任代码来源时允许。' + (scope.staging ? '确认后将写入项目 Saved 目录。' : ''),
    '同一编辑器会话可重复使用这份代码，包括其他已连接的宿主。更换代码或清单需重新确认。',
    '项目 ' + display(scope.project), '本次目标 ' + display(scope.target),
    ...(source ? [(source.length > 400 ? '请求的查询片段 ' : '请求的查询代码 ') + display(source.slice(0, 400))] : []),
    'DLL ' + display(scope.image), 'DLL SHA-256 ' + scope.sha256, '清单 SHA-256 ' + scope.manifestSha256,
  ].join('\n');
}

// Only the fixed script is executable. User-controlled text is passed as data.
const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
$decision = [System.Windows.Forms.MessageBox]::Show($env:UE427_PROMPT, 'UE4.27 MCP', 'YesNo', 'Warning', 'Button2')
[Console]::WriteLine($decision.ToString())
`;

export async function windowsQueryDialog(message, signal) {
  if (process.platform !== 'win32' || !process.env.SystemRoot || message.length > 8000) return false;
  const exe = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const { stdout } = await promisify(execFile)(exe,
    ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    { windowsHide: true, shell: false, signal, env: { ...process.env, UE427_PROMPT: message } });
  return stdout.trim() === 'Yes';
}

export async function confirmStep(server, scope, signal, requestId, fallback) {
  signal.throwIfAborted();
  const native = scope.phase === 'query.native';
  const message = native ? queryMessage(scope)
    : scope.phase === 'action.native' ? '允许当前编辑器会话信任这份原生动作 DLL 吗？所有连接的宿主均可使用，执行时仍需单独确认。DLL 拥有编辑器进程的全部权限。只允许已审查的代码。\n' + display(scope)
    : scope.phase === 'action.execute' ? '仅允许本次执行吗？将按需暂存并运行原生 DLL。它可修改资产、写磁盘或控制运行，无法保证撤销。请核对目标和全部参数。\n' + display(scope)
    : 'Approve this UE4.27 step only? ' + display(scope);
  const mode = server.getClientCapabilities()?.elicitation;
  // MCP also defines an empty elicitation capability as legacy form support.
  const legacy = mode && Object.keys(mode).length === 0;
  if (!mode?.form && !legacy) {
    if (native && fallback) {
      const decision = await fallback(message, signal);
      signal.throwIfAborted();
      return decision === true;
    }
    if (native) throw Object.assign(new Error('This client did not advertise MCP form support. Use a form-capable host or enable UE427_QUERY_DIALOG=windows for native queries.'), { code: 'approval_denied' });
    return false;
  }
  const params = { message, requestedSchema: { type: 'object',
    properties: { approve: { type: 'boolean', title: native ? '允许当前会话使用此原生查询' : 'Approve this step', default: false } },
    required: ['approve'] } };
  const options = { signal, relatedRequestId: requestId };
  const answer = legacy
    ? await server.request({ method: 'elicitation/create', params }, ElicitResultSchema, options)
    : await server.elicitInput({ mode: 'form', ...params }, options);
  signal.throwIfAborted();
  return answer.action === 'accept' && answer.content?.approve === true;
}
