import { MAX_DELETE_NODES, UNLUA_MODULE_MAX_LENGTH, UNLUA_MODULE_PATTERN } from '../contract/wire.mjs';

const object = (properties, required) => ({ type: 'object', properties, required, additionalProperties: false });
const text = { type: 'string', minLength: 1, maxLength: 256 };
const creationName = { ...text, maxLength: 100 };
export const opId = { type: 'string', pattern: '^[A-Za-z_][A-Za-z0-9_]{0,99}$' };
const deletionGuid = { type: 'string', pattern: '^(?=.*[1-9a-fA-F])(?:[a-fA-F0-9]{32}|[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12})$' };
const reference = field => object({ $ref: object({ opId, field: { type: 'string', enum: [field] } }, ['opId', 'field']) }, ['$ref']);
const selector = field => ({ oneOf: [object({ name: text }, ['name']), object({ guid: text }, ['guid']), reference(field)] });
const widgetSelector = { oneOf: [object({ name: text }, ['name']), object({ path: { ...text, maxLength: 1024 } }, ['path']), reference('widget')] };
const widgetAnimationSelector = { oneOf: [object({ name: text }, ['name']), object({ path: { ...text, maxLength: 1024 } }, ['path'])] };
const int32 = { type: 'integer', minimum: -2147483648, maximum: 2147483647 };
const closedFrameBound = object({ type: { type: 'string', enum: ['inclusive', 'exclusive'] }, frame: int32 }, ['type', 'frame']);
const inclusiveFrameBound = object({ type: { type: 'string', enum: ['inclusive'] }, frame: int32 }, ['type', 'frame']);
const exclusiveFrameBound = object({ type: { type: 'string', enum: ['exclusive'] }, frame: int32 }, ['type', 'frame']);
const expectedFrameBound = { oneOf: [object({ type: { type: 'string', enum: ['open'] } }, ['type']), closedFrameBound] };
const expectedFrameRange = object({ lower: expectedFrameBound, upper: expectedFrameBound }, ['lower', 'upper']);
const valueFrameRange = object({ lower: inclusiveFrameBound, upper: exclusiveFrameBound }, ['lower', 'upper']);
const margin = object({ left: { type: 'number' }, top: { type: 'number' }, right: { type: 'number' }, bottom: { type: 'number' } }, ['left', 'top', 'right', 'bottom']);
const componentSelector = { oneOf: [object({ guid: text }, ['guid']), reference('component')] };
const pin = object({ node: selector('node'), name: text, direction: { type: 'string', enum: ['input', 'output'] } }, ['node', 'name', 'direction']);
const terminalProperties = { category: text, subcategory: { type: 'string', maxLength: 1024 }, object: { ...text, maxLength: 1024 }, isConst: { type: 'boolean', enum: [false] }, isWeakPointer: { type: 'boolean', enum: [false] }, isUObjectWrapper: { type: 'boolean', enum: [false] } };
const terminal = object(terminalProperties, ['category']);
const variableType = {
  ...object({ ...terminalProperties, container: { enum: ['none', 'array', 'set', 'map'] },
    valueType: terminal, isReference: { type: 'boolean', enum: [false] } }, ['category', 'container']),
  if: { properties: { container: { const: 'map' } } },
  then: { required: ['valueType'] },
  else: { properties: { valueType: false } },
  not: { properties: { category: { const: 'bool' }, container: { enum: ['set', 'map'] } } },
};
const position = { type: 'integer', minimum: -1000000, maximum: 1000000 };
export const scalar = { oneOf: [
  object({ type: { enum: ['bool'] }, value: { type: 'boolean' } }, ['type', 'value']),
  object({ type: { enum: ['int'] }, value: { type: 'integer', minimum: -2147483648, maximum: 2147483647 } }, ['type', 'value']),
  object({ type: { enum: ['float'] }, value: { type: 'number' } }, ['type', 'value']),
  object({ type: { enum: ['name', 'string'] }, value: { type: 'string', maxLength: 1024 } }, ['type', 'value']),
  object({ type: { enum: ['enum'] }, enumPath: { ...text, maxLength: 1024 }, value: text }, ['type', 'enumPath', 'value']),
] };
const common = op => ({ opId, op: { type: 'string', enum: [op] } });
const placed = { graph: selector('graph'), x: position, y: position };
const unluaModule = { type: 'string', minLength: 1, maxLength: UNLUA_MODULE_MAX_LENGTH, pattern: UNLUA_MODULE_PATTERN };
export const batchSchema = object({
  expectedDirty: { type: 'boolean' }, compileAfter: { type: 'boolean', default: true },
  operations: { type: 'array', minItems: 1, maxItems: 64, items: { discriminator: { propertyName: 'op' }, oneOf: [
    object({ ...common('unlua_bind'), expectedModule: { anyOf: [{ type: 'string', enum: [''] }, unluaModule], description: 'Current module. Use an empty string for a missing interface or an empty literal.' }, module: { ...unluaModule, description: 'New UnLua module name, distinct from expectedModule. Use dot-separated ASCII identifiers, up to 256 characters. Changes the Blueprint binding without generating a Lua file or loading the module.' } }, ['opId', 'op', 'expectedModule', 'module']),
    object({ ...common('add_variable'), name: creationName, type: variableType }, ['opId', 'op', 'name', 'type']),
    object({ ...common('add_function'), name: creationName }, ['opId', 'op', 'name']),
    object({ ...common('add_getter'), ...placed, variable: selector('variable') }, ['opId', 'op', 'graph', 'variable', 'x', 'y']),
    object({ ...common('add_call'), ...placed, function: { oneOf: [object({ local: selector('graph') }, ['local']), object({ external: object({ owner: text, name: text }, ['owner', 'name']) }, ['external'])] } }, ['opId', 'op', 'graph', 'function', 'x', 'y']),
    object({ ...common('connect'), graph: selector('graph'), a: pin, b: pin }, ['opId', 'op', 'graph', 'a', 'b']),
    object({ ...common('delete_nodes'),
      graph: { oneOf: [object({ name: text }, ['name']), object({ guid: deletionGuid }, ['guid'])], description: 'One editable top-level K2 event graph. Function and nested graphs are excluded.' },
      expectedNodeCount: { type: 'integer', minimum: 1, maximum: MAX_DELETE_NODES, description: 'Total nodes in this graph before deletion, including comments.' },
      nodeGuids: { type: 'array', minItems: 1, maxItems: MAX_DELETE_NODES, uniqueItems: true, items: deletionGuid,
        description: 'Unique nonzero node GUIDs from blueprint.structure. Deletes these nodes and their links. Supply all GUIDs to empty the graph. Requires compileAfter=true.' },
    }, ['opId', 'op', 'graph', 'expectedNodeCount', 'nodeGuids']),
    object({ ...common('widget_add'), name: creationName, class: { ...text, maxLength: 1024 }, parent: widgetSelector, index: { type: 'integer', minimum: 0, maximum: 1024 } }, ['opId', 'op', 'name', 'class']),
    object({ ...common('widget_detach'), widget: widgetSelector, expectedParent: widgetSelector }, ['opId', 'op', 'widget']),
    object({ ...common('widget_slot_add'), host: widgetSelector, slot: text, name: creationName, class: { ...text, maxLength: 1024 }, expectedContent: widgetSelector }, ['opId', 'op', 'host', 'slot', 'name', 'class']),
    object({ ...common('widget_slot_clear'), host: widgetSelector, slot: text, expectedContent: widgetSelector }, ['opId', 'op', 'host', 'slot', 'expectedContent']),
    object({ ...common('widget_set_variable'), widget: widgetSelector, expected: { type: 'boolean' }, value: { type: 'boolean', description: 'Distinct from expected. Clearing rejects Blueprint variable/binding references. Requires compileAfter=true.' } }, ['opId', 'op', 'widget', 'expected', 'value']),
    object({ ...common('widget_animation_playback_range'), animation: widgetAnimationSelector, expected: expectedFrameRange, value: { ...valueFrameRange, description: 'Canonical [inclusive, exclusive) range with lower.frame < upper.frame, distinct from expected. Requires compileAfter=true and unlocked MovieScene.' } }, ['opId', 'op', 'animation', 'expected', 'value']),
    object({ ...common('component_set'), component: componentSelector, property: text, expected: scalar, value: scalar }, ['opId', 'op', 'component', 'property', 'expected', 'value']),
    object({ ...common('component_add'), name: creationName, class: { ...text, maxLength: 1024 }, parent: componentSelector }, ['opId', 'op', 'name', 'class']),
    object({ ...common('widget_slot_padding'), widget: widgetSelector, expectedParent: widgetSelector, expected: margin, value: margin }, ['opId', 'op', 'widget', 'expectedParent', 'expected', 'value']),
    object({ ...common('widget_move'), widget: widgetSelector, expectedParent: widgetSelector, parent: widgetSelector, index: { type: 'integer', minimum: 0, maximum: 1024 } }, ['opId', 'op', 'widget', 'expectedParent', 'parent', 'index']),
  ] } },
}, ['expectedDirty', 'operations']);
