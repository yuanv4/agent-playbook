export const ALLOWED_FUNCTIONS = Object.freeze([
  '/Script/WiiSportK2Nodes.SeaplaneFlightSpeedLibrary:ReadNormalMaxSpeed',
  '/Script/WiiSportK2Nodes.SeaplaneFlightSpeedLibrary:SaveNormalMaxSpeed',
  '/Script/UMG.SpinBox:GetValue',
  '/Script/UMG.SpinBox:SetValue',
  '/Script/UMG.TextBlock:SetText',
  '/Script/Engine.KismetTextLibrary:Conv_StringToText',
]);

export const editCapability = (op) => op === 'stage_float_variable_default' ? 'blueprint_float_default_edit_v1' : op === 'stage_bool_variable_default' ? 'blueprint_bool_default_edit_v1' : op === 'stage_int_variable_default' ? 'blueprint_int_default_edit_v1' : op === 'widget_add' ? 'widget_tree_edit_v1' : op === 'graph_add_widget_click' ? 'widget_click_event_v1' : 'blueprint_edit_v1';

const stringField = { type: 'string' };
const integerField = { type: 'integer' };
export const pinFields = Object.freeze(['node_guid', 'pin_name', 'direction', 'id', 'category', 'subcategory', 'subcategory_object', 'container', 'is_reference', 'is_const']);
const pinField = { type: 'object', properties: Object.fromEntries(pinFields.map((key) => [key, ['is_reference', 'is_const'].includes(key) ? { type: 'boolean' } : key === 'container' ? integerField : stringField])), required: pinFields, additionalProperties: false };
export const linkFields = Object.freeze(['node_guid', 'pin_id', 'pin_name', 'direction']);
const linkField = { type: 'object', properties: Object.fromEntries(linkFields.map((key) => [key, stringField])), required: linkFields, additionalProperties: false };
const graphSchemas = Object.entries({
  graph_add_node: ['node_kind', 'x', 'y', 'expected_node_count'],
  graph_add_variable_node: ['access', 'variable_guid', 'expected_name', 'expected_type', 'x', 'y', 'expected_node_count'],
  graph_add_call_node: ['function_name', 'expected_function_path', 'expected_flags_hex', 'expected_parameters', 'function_graph_path', 'function_graph_guid', 'x', 'y', 'expected_node_count'],
  graph_add_widget_click: ['widget_path', 'widget_name', 'x', 'y', 'expected_node_count'],
  graph_add_widget_variable_node: ['widget_name', 'x', 'y', 'expected_node_count'],
  graph_add_library_call: ['function_path', 'x', 'y', 'expected_node_count'],
  graph_move_node: ['node_guid', 'expected_x', 'expected_y', 'x', 'y'],
  graph_delete_node: ['node_guid', 'expected_class', 'expected_x', 'expected_y'],
  graph_connect: ['a', 'b', 'expected_a_links', 'expected_b_links'],
  graph_disconnect: ['a', 'b', 'expected_a_links', 'expected_b_links'],
  graph_set_pin: ['pin', 'expected_default_value', 'value'],
}).map(([op, extra]) => {
  const fields = ['graph_path', 'graph_guid', ...extra];
  const properties = Object.fromEntries(fields.map((key) => [key,
    ['x', 'y', 'expected_x', 'expected_y', 'expected_node_count'].includes(key) ? integerField :
      ['a', 'b', 'pin'].includes(key) ? pinField : key.endsWith('_links') ? { type: 'array', items: linkField, maxItems: 128 } : key === 'expected_parameters' ? { type: 'array', items: {}, maxItems: 0 } :
        key === 'access' ? { type: 'string', enum: ['get', 'set'] } : key === 'expected_type' ? { type: 'string', enum: ['bool', 'int', 'int64', 'float', 'name', 'string'] } : key === 'function_path' ? { type: 'string', enum: [...ALLOWED_FUNCTIONS] } : stringField]));
  return { type: 'object', properties: { op: { type: 'string', enum: [op] }, expected_dirty: { type: 'boolean' }, ...properties }, required: ['op', 'expected_dirty', ...fields], additionalProperties: false };
});
const schemas = [
        { type: 'object', properties: { op: { type: 'string', enum: ['add_variable'] }, name: { type: 'string' }, type: { type: 'string', enum: ['bool', 'int', 'int64', 'float', 'name', 'string', 'text'] }, expected_dirty: { type: 'boolean' } }, required: ['op', 'name', 'type', 'expected_dirty'], additionalProperties: false },
        { type: 'object', properties: { op: { type: 'string', enum: ['add_function_graph', 'add_macro_graph'] }, name: { type: 'string' }, expected_dirty: { type: 'boolean' } }, required: ['op', 'name', 'expected_dirty'], additionalProperties: false },
        { type: 'object', properties: { op: { type: 'string', enum: ['add_component'] }, name: { type: 'string' }, class: { type: 'string', enum: ['ActorComponent', 'SceneComponent', 'StaticMeshComponent'] }, expected_dirty: { type: 'boolean' } }, required: ['op', 'name', 'class', 'expected_dirty'], additionalProperties: false },
        { type: 'object', properties: { op: { type: 'string', enum: ['compile'] }, expected_dirty: { type: 'boolean' } }, required: ['op', 'expected_dirty'], additionalProperties: false },
        ...Object.entries({ rename_variable: ['guid', 'expected_name', 'expected_type', 'expected_default', 'new_name'], rename_graph: ['guid', 'expected_name', 'new_name'] }).map(([op, fields]) => ({ type: 'object', properties: { op: { type: 'string', enum: [op] }, expected_dirty: { type: 'boolean' }, ...Object.fromEntries(fields.map((key) => [key, stringField])) }, required: ['op', 'expected_dirty', ...fields], additionalProperties: false })),
        { type: 'object', properties: { op: { type: 'string', enum: ['widget_add'] }, expected_dirty: { type: 'boolean' }, parent_path: { type: 'string', description: 'Exact CanvasPanel object path from widgets[].path in the latest full inspection.' }, expected_parent_class: { type: 'string', enum: ['/Script/UMG.CanvasPanel'] }, expected_children: { type: 'array', items: stringField, maxItems: 10000, description: 'Exact ordered object paths of direct children: resolve each name in the parent children list against widgets[].path from the same inspection.' }, name: stringField, widget_class: { type: 'string', enum: ['TextBlock', 'SpinBox', 'Button'] }, is_variable: { type: 'boolean' }, text: stringField, spin_value: { type: 'number' }, x: { type: 'number' }, y: { type: 'number' }, width: { type: 'number' }, height: { type: 'number' } }, required: ['op', 'expected_dirty', 'parent_path', 'expected_parent_class', 'expected_children', 'name', 'widget_class', 'is_variable', 'text', 'spin_value', 'x', 'y', 'width', 'height'], additionalProperties: false },
        { type: 'object', properties: { op: { type: 'string', enum: ['stage_int_variable_default'] }, expected_dirty: { type: 'boolean' }, guid: stringField, expected_name: stringField, expected_type: { type: 'string', enum: ['int'] }, expected_pending_default: { type: 'string', description: 'Exact raw authored variable default text from full inspection, including empty text.' }, expected_generated_class: { type: 'string', description: 'Exact generated_class path from defaults inspection.' }, expected_cdo_value: { type: 'integer', minimum: -2147483648, maximum: 2147483647 }, value: { type: 'integer', minimum: -2147483648, maximum: 2147483647 } }, required: ['op', 'expected_dirty', 'guid', 'expected_name', 'expected_type', 'expected_pending_default', 'expected_generated_class', 'expected_cdo_value', 'value'], additionalProperties: false },
        { type: 'object', properties: { op: { type: 'string', enum: ['stage_bool_variable_default'] }, expected_dirty: { type: 'boolean' }, guid: stringField, expected_name: stringField, expected_type: { type: 'string', enum: ['bool'] }, expected_pending_default: { type: 'string', description: 'Exact raw authored variable default text from full inspection, including empty text.' }, expected_generated_class: { type: 'string', description: 'Exact generated_class path from defaults inspection.' }, expected_cdo_value: { type: 'boolean' }, value: { type: 'boolean' } }, required: ['op', 'expected_dirty', 'guid', 'expected_name', 'expected_type', 'expected_pending_default', 'expected_generated_class', 'expected_cdo_value', 'value'], additionalProperties: false },
        { type: 'object', properties: { op: { type: 'string', enum: ['stage_float_variable_default'] }, expected_dirty: { type: 'boolean' }, guid: stringField, expected_name: stringField, expected_type: { type: 'string', enum: ['float'] }, expected_pending_default: { type: 'string', description: 'Exact raw authored variable default text from full inspection, including empty text.' }, expected_generated_class: { type: 'string', description: 'Exact generated_class path from defaults inspection.' }, expected_cdo_value: { type: 'number', minimum: -3.4028234663852886e38, maximum: 3.4028234663852886e38, description: 'Exact finite binary32 value from defaults inspection, not a rounded display value. Positive and negative zero are numerically equivalent.' }, value: { type: 'number', minimum: -3.4028234663852886e38, maximum: 3.4028234663852886e38, description: 'Finite target; rounds to binary32. Nonzero values that round to zero are rejected.' } }, required: ['op', 'expected_dirty', 'guid', 'expected_name', 'expected_type', 'expected_pending_default', 'expected_generated_class', 'expected_cdo_value', 'value'], additionalProperties: false },
        ...graphSchemas,
];

for (const schema of schemas) Object.freeze(schema.required);
const catalog = new Map(schemas.flatMap(schema => schema.properties.op.enum.map(op => [op, schema])));
export const operationNames = [...catalog.keys()];
// Field order is part of normalization and graph validation error precedence.
export const operationFields = (op) => catalog.get(op)?.required;
export function operationSchema(op) {
  const schema = catalog.get(op);
  if (!schema) throw new TypeError(`Unknown edit operation: ${String(op)}`);
  const result = structuredClone(schema);
  result.properties.op.enum = [op];
  return result;
}
