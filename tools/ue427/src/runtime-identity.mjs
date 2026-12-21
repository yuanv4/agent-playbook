import path from 'node:path';
import { BUILD_ID, RUNTIME_IDENTITY_CAPABILITY } from './contract/wire.mjs';

function comparablePath(value) {
  if (typeof value !== 'string' || value.length > 32767 || !/^[a-z]:[\\/]/i.test(value) || /[\x00-\x1f<>"|?*]/.test(value)) return;
  const parts = value.slice(3).split(/[\\/]/);
  if (parts.some(part => part === '.' || part === '..' || /~\d|[. ]$|:/.test(part))) return;
  return path.win32.normalize(value).replace(/[\\/]+$/, '').toLowerCase();
}

export function assessRuntimeIdentity(report, { pluginPath } = {}) {
  const result = (state, ...reasons) => ({ state, assurance: 'path_strings_only', reasons });
  if (report?.status !== 'ready' || report.build_id !== BUILD_ID || typeof report.session !== 'string' || !report.session) return result('unknown', 'handshake_identity_missing');
  if (!Array.isArray(report.capabilities) || !report.capabilities.includes(RUNTIME_IDENTITY_CAPABILITY)) return result('unknown', 'runtime_identity_capability_missing');
  const identity = report.runtime_identity;
  if (!identity || typeof identity !== 'object' || Array.isArray(identity) ||
      !Array.isArray(identity.unavailable) || identity.unavailable.length > 8 ||
      !identity.unavailable.every(reason => typeof reason === 'string' && /^[a-z_]{1,64}$/.test(reason)) ||
      !['module_path', 'module_manager_path', 'plugin_root'].every(key => identity[key] === null || (typeof identity[key] === 'string' && identity[key].length > 0 && identity[key].length <= 32767))) {
    return result('unknown', 'runtime_identity_invalid');
  }
  if (identity.unavailable.length || [identity.module_path, identity.module_manager_path, identity.plugin_root].includes(null)) return result('unknown', 'runtime_evidence_unavailable', ...identity.unavailable);
  const loaded = comparablePath(identity.module_path);
  const recorded = comparablePath(identity.module_manager_path);
  const root = comparablePath(identity.plugin_root);
  const expected = comparablePath(pluginPath);
  if (!loaded || !recorded || !root) return result('unknown', 'noncomparable_runtime_path');
  if (!expected) return result('unknown', 'expected_plugin_path_unavailable');
  if (!/^ue4editor-ue427editorbridge(?:-\d+)?\.dll$/.test(path.win32.basename(loaded))) return result('unknown', 'module_filename_unrecognized');
  if (loaded !== recorded) return result('conflict', 'module_records_disagree');
  if (root !== expected) return result('conflict', 'plugin_record_differs_from_check');
  if (path.win32.dirname(loaded) !== path.win32.join(expected, 'Binaries', 'Win64').toLowerCase()) return result('conflict', 'loaded_module_outside_checked_plugin');
  return result('matched');
}
