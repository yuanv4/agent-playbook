import { snapshot } from '../edit-operations.mjs';
import { componentScalar } from '../blueprint/blueprint-batch.mjs';

const identifier = value => typeof value === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(value);
const text = (value, max, allowEmpty = false) => typeof value === 'string' && (allowEmpty || value.length > 0) && value.length <= max && value.trim() === value && !/[\x00-\x1f\x7f-\x9f]/.test(value);
const exact = (value, required, optional = []) => value && typeof value === 'object' && !Array.isArray(value) && required.every(k => Object.hasOwn(value, k)) && Object.keys(value).every(k => required.includes(k) || optional.includes(k));
const exactFloat = value => typeof value === 'number' && Number.isFinite(value) && Number.isFinite(Math.fround(value)) && Math.fround(value) === value && !Object.is(value, -0);
const fail = msg => { throw new TypeError(msg); };

function actorSelector(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  if (keys.length !== 1) return false;
  if (keys[0] === 'objectPath') return text(value.objectPath, 1024) && value.objectPath.startsWith('/') && value.objectPath.includes(':');
  if (keys[0] === 'label') return text(value.label, 256);
  return false;
}

export function actorTransformValue(value) {
  const vec3 = v => Array.isArray(v) && v.length === 3 && v.every(exactFloat);
  return exact(value, ['location', 'rotation', 'scale']) && vec3(value.location) && vec3(value.rotation) && vec3(value.scale);
}

function actorScalar(value) {
  if (!componentScalar(value)) return false;
  if (value.type === 'float') return exactFloat(value.value);
  if (value.type === 'int') return !Object.is(value.value, -0);
  return true;
}

export function parseActorBatch(input) {
  const value = snapshot(input, 0, 'actor batch', 32);
  if (!exact(value, ['expectedDirty', 'operations']) || typeof value.expectedDirty !== 'boolean' || !Array.isArray(value.operations) || value.operations.length < 1 || value.operations.length > 64) fail('invalid actor batch');
  const seen = new Set();
  for (const op of value.operations) {
    if (!op || typeof op !== 'object' || Array.isArray(op) || !identifier(op.opId) || seen.has(op.opId)) fail('invalid actor batch operation');
    seen.add(op.opId);
    if (op.op === 'set_transform') {
      if (!exact(op, ['opId', 'op', 'actor', 'space', 'expected', 'value']) || !actorSelector(op.actor) || !['relative', 'world'].includes(op.space) || !actorTransformValue(op.expected) || !actorTransformValue(op.value)) fail('invalid actor set_transform');
    } else if (op.op === 'set_property') {
      if (!exact(op, ['opId', 'op', 'actor', 'property', 'expected', 'value'], ['component']) || !actorSelector(op.actor) || (op.component !== undefined && !text(op.component, 1024)) || !text(op.property, 256) || !actorScalar(op.expected) || !actorScalar(op.value) || op.expected.type !== op.value.type || op.expected.enumPath !== op.value.enumPath) fail('invalid actor set_property');
    } else if (op.op === 'set_attachment') {
      if (!exact(op, ['opId', 'op', 'actor'], ['expectedParent', 'parent', 'expectedSocket', 'socket', 'keepWorldTransform']) || !actorSelector(op.actor)) fail('invalid actor set_attachment');
      const hasExpParent = op.expectedParent !== undefined && op.expectedParent !== null;
      const hasParent = op.parent !== undefined && op.parent !== null;
      if (hasExpParent && !actorSelector(op.expectedParent)) fail('invalid actor set_attachment');
      if (hasParent && !actorSelector(op.parent)) fail('invalid actor set_attachment');
      if (op.expectedSocket !== undefined && (!text(op.expectedSocket, 256, true) || (!hasExpParent && op.expectedSocket !== ''))) fail('invalid actor set_attachment');
      if (op.socket !== undefined && (!text(op.socket, 256, true) || (!hasParent && op.socket !== ''))) fail('invalid actor set_attachment');
      if (op.keepWorldTransform !== undefined && typeof op.keepWorldTransform !== 'boolean') fail('invalid actor set_attachment');
    } else if (op.op === 'spawn_actor') {
      if (!exact(op, ['opId', 'op', 'classPath'], ['label', 'transform', 'folder'])) fail('invalid spawn_actor');
      if (!text(op.classPath, 1024) || !op.classPath.startsWith('/')) fail('invalid spawn_actor classPath');
      if (op.label !== undefined && !text(op.label, 256)) fail('invalid spawn_actor label');
      if (op.transform !== undefined && !actorTransformValue(op.transform)) fail('invalid spawn_actor transform');
      if (op.folder !== undefined && !text(op.folder, 256)) fail('invalid spawn_actor folder');
    } else if (op.op === 'delete_actor') {
      if (!exact(op, ['opId', 'op', 'actor'], ['expectedClass'])) fail('invalid delete_actor');
      if (!actorSelector(op.actor)) fail('invalid delete_actor selector');
      if (op.expectedClass !== undefined && (!text(op.expectedClass, 1024) || !op.expectedClass.startsWith('/'))) fail('invalid delete_actor expectedClass');
    } else {
      fail('unsupported actor batch operation');
    }
  }
  return value;
}
