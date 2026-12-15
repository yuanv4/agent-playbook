import { createUE427Service } from '../core/index.js';
import { lookupEditorRequest } from '../client.js';
import { queryResolver } from './query.mjs';
import { effectPolicy } from './policy.mjs';

function deny(message) { throw Object.assign(new Error(message), { code: 'approval_denied' }); }

export async function executeLive(command, args, signal, deps) {
  const { group, definition, values } = command;
  const { action } = args;
  const bridge = group === 'bridge';
  const disk = bridge && action === 'check';
  const liveRead = bridge && ['status', 'preflight', 'verify'].includes(action) ||
    group === 'read' && !['data.structure', 'material.structure', 'blueprint.structure'].includes(args.content) ||
    group === 'inspect' && ['state', 'logs'].includes(action) || group === 'search' && action === 'assets' ||
    group === 'play' && ['pie_status', 'automation_list', 'automation_status'].includes(action) || group === 'lookup';
  const effect = !disk && !liveRead;
  const approval = effect ? await effectPolicy(command, args, signal, deps.confirm) : undefined;
  if (liveRead && !values.ipc) deny('Use --ipc to authorize Editor communication for this request, including transport files');
  if (!bridge && group !== 'build' && !args.session?.trim()) throw new TypeError('Specify --session from bridge status');
  if (group === 'lookup') {
    if (!args.requestId?.trim()) throw new TypeError('lookup requires --request-id');
    return (deps.lookup ?? lookupEditorRequest)(args, { signal });
  }
  const tool = bridge ? { status: 'ue427_editor_status', preflight: 'ue427_runtime_preflight', verify: 'ue427_bridge_manage' }[action] : definition.name;
  const policy = approval ?? {
    authorize: req => liveRead && req.toolName === tool && (req.viewOnly === true ||
      group === 'play' && req.request.play.action === action && req.effects.modify === false),
    assertWritable: () => false,
  };
  const service = createUE427Service({ editorRequest: deps.editorRequest, manageBridge: deps.manageBridge, policy, buildDependencies: deps.buildDependencies,
    prepareQuery: queryResolver(values, args.session) });
  return service.execute(definition.name, args, { signal });
}
