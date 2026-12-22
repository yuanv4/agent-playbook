import { stat } from 'node:fs/promises';
import { createUE427Service } from '../../src/core/index.js';
import { lookupEditorRequest } from '../../src/client.js';
import { manageBridge as defaultManageBridge } from '../../src/bridge-manager.js';
import { isStrictAbsolute, localPath } from './files.mjs';
import { sessionQueries } from './query-approval.mjs';
import { executeAction } from './action.mjs';
import { effectPolicy } from './policy.mjs';

function deny(message) { throw Object.assign(new Error(message), { code: 'approval_denied' }); }

export async function executeLive(route, args, signal, options, policyArgs = args) {
  const { kind, group, coreTool } = route;
  const { action } = policyArgs;
  if (kind !== 'disk' && options.ipc !== true) deny('Editor communication requires IPC permission, including writing transport files');
  if (kind === 'native_action') {
    if (!args.session?.trim()) throw new TypeError('Specify the session from bridge status');
    return executeAction(args, signal, options);
  }
  const approval = kind === 'effect' ? await effectPolicy(group, coreTool, policyArgs) : undefined;
  const needsSession = !['disk', 'bridge', 'bridge_maintain', 'compile'].includes(group);
  if (needsSession && !args.session?.trim()) throw new TypeError('Specify the session from bridge status');
  if (kind === 'lookup') {
    if (!args.requestId?.trim()) throw new TypeError('Lookup requires requestId');
    return (options.lookup ?? lookupEditorRequest)(args, { signal });
  }
  const expectedTool = group === 'bridge' ? { status: 'ue427_editor_status', preflight: 'ue427_runtime_preflight', verify: 'ue427_bridge_manage' }[action] : coreTool;
  const policy = approval ?? {
    authorize: req => {
      if (kind === 'native_query') return req.toolName === 'ue427_read' && req.operation === 'query' && req.viewOnly === true;
      return kind === 'live_read' && req.toolName === expectedTool && (req.viewOnly === true ||
        coreTool === 'ue427_play' && req.request.play.action === action && req.effects.modify === false);
    },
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
  const query = kind === 'native_query' ? sessionQueries(args, options) : { editorRequest: options.editorRequest };
  const service = createUE427Service({ ...query, manageBridge, policy, buildDependencies: options.buildDependencies });
  return service.execute(coreTool, args, { signal });
}
