import { CODES } from '../../src/errors.mjs';
import { AgentToolRegistry } from '@deepseek-ai/dsh-tools/pipeline';
import { createInventoryDirectoryReader } from './dsh-inventory.mjs';
import { registerUe427Skills } from './dsh-skills.mjs';
import { publicRequest } from '../../src/request.mjs';
import { editorRequest as defaultEditorRequest } from '../../src/client.js';
import { manageBridge as defaultManageBridge } from '../../src/bridge-manager.js';
import { workspaceActivation } from './workspace-activation.mjs';
import { createUE427Service, renderToolResult, toolDefinitions, planRead } from './core.js';

export const inject = ['tools', 'approval', 'permissionPresets', 'workingDirectory', 'fs'];

const MAINTENANCE_TOOL = 'ue427_bridge';
const TITLES = {
  ue427_search: '搜索 UE4.27 资产与图节点',
  ue427_read: '读取 UE4.27 资产',
  ue427_inspect_runtime: '检查 UE4.27 运行态与日志',
  ue427_edit: '编辑 UE4.27 资产',
  ue427_play: '控制 UE4.27 PIE 与 Automation',
  ue427_python: '在 UE4.27 编辑器中执行 Python',
  ue427_bridge: 'UE4.27 桥接状态与维护',
  ue427_build: 'UE4.27 C++ 编译与结构化诊断',
};

/** The session permission preset that governs this call. */
export function permissionPreset(ctx, agent) {
  return agent?.session ? ctx.permissionPresets?.current(agent.session) : undefined;
}

/** Writes are refused outright in the read-only preset. */
export function requireWritablePreset(ctx, agent) {
  if (permissionPreset(ctx, agent) === 'read-only') {
    throw Object.assign(new Error('UE4.27 bridge writes are unavailable in the read-only preset.'), { code: CODES.approvalDenied });
  }
}

export function createDshPolicy(ctx, exec) {
  const agent = exec?.agent;
  const callId = exec?.callId;
  return {
    assertWritable() {
      requireWritablePreset(ctx, agent);
      return true;
    },
    async authorize({ toolName, reason, displayReason, denial, effects, viewOnly = false, signal }) {
      const preset = permissionPreset(ctx, agent);
      if (signal?.aborted) throw Object.assign(new Error('UE4.27 bridge operation cancelled'), { code: CODES.cancelled });
      if (preset === 'read-only' && !viewOnly) {
        throw Object.assign(new Error('Asset loading and bridge maintenance are unavailable in the read-only preset.'), { code: CODES.approvalDenied });
      }
      if (preset !== 'danger-full-access' && preset !== 'auto') {
        const decision = await ctx.approval.request({ agent, toolName, callId, signal, reason, effects, displayReason: displayReason ?? { en: reason, zh: reason } });
        if (decision !== 'allowed-once') {
          throw Object.assign(new Error(`${denial}: ${decision}`), { code: CODES.approvalDenied });
        }
      }
      if (signal?.aborted) throw Object.assign(new Error('UE4.27 bridge operation cancelled'), { code: CODES.cancelled });
      return true;
    },
  };
}

/** The DSH call card for one tool. */
export function presentCall(definition, args) {
  if (definition.effect === 'offline') return undefined;
  if (definition.name === 'ue427_search' && args?.action === 'inventory') return undefined;
  if (definition.name === 'ue427_read') {
    if (args?.content === 'data.structure' || args?.content === 'material.structure') {
      return { card: 'generic', title: '读取 UE4.27 资产', kind: 'read', rawInput: args };
    }
    try { if (planRead(args).offline) return undefined; }
    catch (error) { if (error.name === 'QueryError') return undefined; throw error; }
  }
  if (definition.name === 'ue427_build') {
    const readActions = ['plan', 'check', 'diagnose_log'];
    const action = args?.action ?? 'plan';
    return { card: 'generic', title: TITLES.ue427_build, kind: readActions.includes(action) ? 'read' : 'write', rawInput: args };
  }
  if (definition.name === MAINTENANCE_TOOL || definition.name === 'ue427_bridge_manage') {
    const readActions = ['status', 'preflight', 'check', 'verify'];
    const action = args?.action ?? (definition.name === MAINTENANCE_TOOL ? 'status' : 'check');
    return { card: 'generic', title: 'UE4.27 桥接状态与维护', kind: readActions.includes(action) ? 'read' : 'write', rawInput: args };
  }
  return {
    card: 'generic',
    title: definition.name === 'ue427_edit' && args?.action === 'batch' ? '批量编辑 UE4.27 蓝图' : definition.name === 'ue427_search' && args?.action === 'graph' ? '发现 UE4.27 蓝图图节点' : TITLES[definition.name] ?? '读取 UE4.27 资产',
    kind: definition.effect === 'write' || (definition.name === 'ue427_inspect_runtime' && args?.action === 'screenshot') ? 'write' : 'read',
    rawInput: args,
  };
}

function registerTool(ctx, registry, definition, dependencies) {
  ctx.effect(() => registry.register({
    ...definition,
    output: definition.name === 'ue427_inspect_runtime' ? {
      schema: { ...definition.output.schema, properties: { ...definition.output.schema.properties, image: { type: 'object', additionalProperties: true }, imageError: { type: 'string' } } },
      render(args, value) {
        if (args?.action !== 'screenshot') return renderToolResult(definition.name, args, value);
        const { image, ...receipt } = value;
        return [{ type: 'text', text: JSON.stringify(receipt) }, ...(image ? [{ type: 'image', attachment: image }] : [])];
      },
    } : { ...definition.output, render: (args, value) => renderToolResult(definition.name, args, value) },
    async execute(args, exec) {
      const service = createUE427Service({
        editorRequest: dependencies.editorRequest,
        manageBridge: dependencies.manageBridge,
        prepareQuery: dependencies.prepareQuery,
        queryManifestPath: dependencies.queryManifestPath,
        policy: createDshPolicy(ctx, exec),
        listDirectory: createInventoryDirectoryReader(ctx, exec),
        async readReceipt(receiptPath, { signal, maxInputBytes }) {
          const cwd = exec?.agent ? await ctx.workingDirectory.ensure(exec.agent, signal) : undefined;
          const target = await ctx.fs.resolve(receiptPath, { cwd, signal });
          const chunks = await ctx.fs.streamText(target, signal);
          let text = '', size = 0;
          for await (const chunk of chunks) {
            signal?.throwIfAborted();
            size += Buffer.byteLength(chunk, 'utf8');
            if (size > maxInputBytes) throw new RangeError('input byte budget exceeded');
            text += chunk;
          }
          return text;
        },
      });
      const rawAction = args && typeof args === 'object' ? Object.getOwnPropertyDescriptor(args, 'action')?.value : undefined;
      const rawContent = args && typeof args === 'object' ? Object.getOwnPropertyDescriptor(args, 'content')?.value : undefined;
      const isOfflineSearch = definition.name === 'ue427_search' && rawAction === 'inventory';
      const isStructureRead = definition.name === 'ue427_read' && (rawContent === 'data.structure' || rawContent === 'material.structure');
      let readPlan;
      try { readPlan = definition.name === 'ue427_read' && !isStructureRead ? planRead(args) : undefined; }
      catch (error) {
        if (error.name === 'QueryError') return service.execute(definition.name, args, { signal: exec?.signal });
        throw error;
      }
      if (definition.effect !== 'offline' && !isOfflineSearch && !readPlan?.offline && !exec?.agent) {
        if (!readPlan && !isStructureRead && definition.name !== MAINTENANCE_TOOL && definition.name !== 'ue427_bridge_manage' && definition.name !== 'ue427_runtime_preflight') publicRequest(definition.name, args);
        throw new Error(definition.name === MAINTENANCE_TOOL || definition.name === 'ue427_bridge_manage'
          ? 'An initiating DSH agent is required for bridge maintenance approval.'
          : 'An initiating DSH agent is required for mailbox approval.');
      }
      const value = await service.execute(definition.name, args, { signal: exec?.signal });
      if (definition.name !== 'ue427_inspect_runtime' || rawAction !== 'screenshot' || value?.report?.status !== 'ok') return value;
      const part = renderToolResult(definition.name, args, value).find(item => item.type === 'image');
      if (!part) return { ...value, imageError: 'Screenshot file is unavailable, empty, or exceeds the 8 MiB image limit.' };
      const attachments = ctx.get?.('attachments');
      if (!attachments) return { ...value, imageError: 'DSH attachment service is unavailable.' };
      try {
        const image = await attachments.saveImage({ data: Buffer.from(part.data, 'base64'), mediaType: part.mimeType });
        return { ...value, image };
      } catch (error) {
        return { ...value, imageError: `Screenshot attachment registration failed: ${error instanceof Error ? error.message : String(error)}` };
      }
    },
    presentCall: (args) => presentCall(definition, args),
  }));
}


export function apply(ctx, config, dependencies) {
  const registry = typeof ctx.tools.include === 'function' ? new AgentToolRegistry() : ctx.tools;
  const resolved = {
    editorRequest: dependencies?.editorRequest ?? defaultEditorRequest,
    manageBridge: dependencies?.manageBridge ?? defaultManageBridge,
    prepareQuery: dependencies?.prepareQuery,
    queryManifestPath: dependencies?.queryManifestPath ?? config?.queryManifestPath,
  };
  for (const definition of toolDefinitions) {
    registerTool(ctx, registry, definition, resolved);
  }
  if (registry !== ctx.tools) {
    ctx.effect(() => ctx.tools.include(registry));
    workspaceActivation(ctx, registry);
  }
  registerUe427Skills(ctx, { skillsRoot: dependencies?.skillsRoot ?? config?.skillsRoot });
}
