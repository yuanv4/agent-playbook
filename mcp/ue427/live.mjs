import { stat } from 'node:fs/promises';
import { createUE427Service } from '../../src/core/index.js';
import { lookupEditorRequest } from '../../src/client.js';
import { manageBridge as defaultManageBridge } from '../../src/bridge-manager.js';
import { isStrictAbsolute, localPath } from './files.mjs';
import { sessionQueries } from './query-approval.mjs';
import { executeAction } from './action.mjs';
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
  if (action === 'native' && (group === 'edit' || group === 'play')) return executeAction(group, args, signal, options);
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
  const baseManageBridge = options.manageBridge ?? defaultManageBridge;
  const manageBridge = options.engineRoot
    ? async (bridgeArgs, bridgeOpts) => {
      if (bridgeArgs.engineRoot !== undefined) return baseManageBridge(bridgeArgs, bridgeOpts);
      if (!isStrictAbsolute(options.engineRoot)) throw new TypeError('engineRoot must be an absolute local drive path');
      const resolvedEngine = await localPath(options.engineRoot);
      if (!(await stat(resolvedEngine)).isDirectory()) throw new TypeError('engineRoot must be a directory');
      return baseManageBridge({ ...bridgeArgs, engineRoot: resolvedEngine }, bridgeOpts);
    }
    : options.manageBridge;
  const query = group === 'read' ? sessionQueries(args, options) : { editorRequest: options.editorRequest };
  const service = createUE427Service({ ...query, manageBridge, policy, buildDependencies: options.buildDependencies });
  return service.execute(name, args, { signal });
}
