/**
 * Standard Schema v1 Config. Loader validates before apply.
 * Avoids a hard schemastery import so the package still typechecks without DSH.
 */

import { PLUGIN_ID } from './model.ts'

export interface Config {
  /** In-process subagent provider name. Default `spawn`. */
  spawnProvider?: string
  agentPreset?: string
  allowedAgentPresets?: string[]
}

export const Config = {
  '~standard': {
    version: 1 as const,
    vendor: PLUGIN_ID,
    validate(value: unknown) {
      if (value === undefined || value === null) {
        return { value: { spawnProvider: 'spawn' } }
      }
      if (typeof value !== 'object' || Array.isArray(value)) {
        return { issues: [{ message: 'config must be an object' }] }
      }
      const spawnProvider = (value as { spawnProvider?: unknown }).spawnProvider
      if (spawnProvider !== undefined && (typeof spawnProvider !== 'string' || spawnProvider.length === 0)) {
        return { issues: [{ message: 'spawnProvider must be a non-empty string' }] }
      }
      const { agentPreset, allowedAgentPresets } = value as { agentPreset?: unknown; allowedAgentPresets?: unknown }
      if (agentPreset !== undefined && (typeof agentPreset !== 'string' || !agentPreset.trim() || agentPreset !== agentPreset.trim())) {
        return { issues: [{ message: 'agentPreset must be a non-empty preset id' }] }
      }
      if (allowedAgentPresets !== undefined && (!Array.isArray(allowedAgentPresets) || allowedAgentPresets.length === 0 || allowedAgentPresets.some(id => typeof id !== 'string' || !id.trim() || id !== id.trim()) || new Set(allowedAgentPresets).size !== allowedAgentPresets.length)) {
        return { issues: [{ message: 'allowedAgentPresets must be a non-empty list of unique preset ids' }] }
      }
      if (agentPreset !== undefined && allowedAgentPresets !== undefined && !allowedAgentPresets.includes(agentPreset)) {
        return { issues: [{ message: 'allowedAgentPresets must include agentPreset' }] }
      }
      return { value: { spawnProvider: spawnProvider ?? 'spawn', ...(agentPreset === undefined ? {} : { agentPreset }), ...(allowedAgentPresets === undefined ? {} : { allowedAgentPresets }) } }
    },
  },
}
