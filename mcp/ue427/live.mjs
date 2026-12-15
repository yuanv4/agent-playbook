import { createUE427Service } from '../../src/core/index.js';
import { lookupEditorRequest } from '../../src/client.js';
import { queryResolver } from './query.mjs';
import { effectPolicy } from './policy.mjs';

function deny(message) { throw Object.assign(new Error(message), { code: 'approval_denied' }); }

export async function executeLive(group, name, args, signal, options) {
  const { action } = args;
  const bridge = group === 'bridge';
  const disk = bridge && action === 'check';
  const liveRead = bridge && ['status', 'preflight', 'verify'].includes(action) ||
    group === 'read' && !['data.structure', 'material.structure', 'blueprint.structure'].includes(args.content) ||
    group === 'inspect' && ['state', 'logs'].includes(action) || group === 'search' && action === 'assets' ||
    group === 'play' && ['pie_status', 'automation_list', 'automation_status'].includes(action) || group === 'lookup';
  const effect = !disk && !liveRead;
  if (!disk && options.ipc !== true) deny('Editor communication requires IPC permission, including writing transport files');
  const approval = effect ? await effectPolicy(group, name, args, signal, options.confirm) : undefined;
  if (!bridge && group !== 'build' && !args.session?.trim()) throw new TypeError('Specify the session from bridge status');
  if (group === 'lookup') {
    if (!args.requestId?.trim()) throw new TypeError('Lookup requires requestId');
    return (options.lookup ?? lookupEditorRequest)(args, { signal });
  }
  const tool = bridge ? { status: 'ue427_editor_status', preflight: 'ue427_runtime_preflight', verify: 'ue427_bridge_manage' }[action] : name;
  const policy = approval ?? {
    authorize: req => liveRead && req.toolName === tool && (req.viewOnly === true ||
      group === 'play' && req.request.play.action === action && req.effects.modify === false),
    assertWritable: () => false,
  };
  const service = createUE427Service({ editorRequest: options.editorRequest, manageBridge: options.manageBridge, policy, buildDependencies: options.buildDependencies,
    prepareQuery: queryResolver(options, args.session) });
  return service.execute(name, args, { signal });
}
