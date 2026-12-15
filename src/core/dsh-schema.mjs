const CONSTRAINT_KEYS = new Set(['type', 'oneOf', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const']);
const ANNOTATION_KEYS = new Set(['description', 'title', 'default', 'examples']);
const SCALAR_TYPES = new Set(['string', 'number', 'integer', 'boolean', 'null']);
const SCHEMA_TYPES = Object.freeze(['string', 'number', 'integer', 'boolean', 'null', 'array', 'object']);
const ONE_OF_FORBIDDEN_SIBLINGS = Object.freeze(['properties', 'required', 'additionalProperties', 'items', 'enum', 'const']);

function scalarMatches(type, value) {
  switch (type) {
    case 'string': return typeof value === 'string';
    case 'number': return typeof value === 'number' && Number.isFinite(value);
    case 'integer': return typeof value === 'number' && Number.isInteger(value);
    case 'boolean': return typeof value === 'boolean';
    case 'null': return value === null;
    default: return false;
  }
}

function inferScalarType(values) {
  if (!Array.isArray(values) || values.length === 0) return undefined;
  for (const candidate of ['string', 'boolean', 'integer', 'number', 'null']) {
    if (values.every((v) => scalarMatches(candidate, v))) return candidate;
  }
  return undefined;
}

/**
 * Project a JSON Schema node into DSH's supported PTC JSON Schema subset
 * (type/oneOf/properties/required/additionalProperties(boolean)/items/enum/const + annotations)
 * so DSH's run_code SDK generator emits concrete TypeScript/Python types instead of unknown.
 */
export function toDshSupportedSchema(node, inheritedType) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return node;
  const out = {};
  for (const [key, value] of Object.entries(node)) {
    if (CONSTRAINT_KEYS.has(key) || ANNOTATION_KEYS.has(key)) out[key] = value;
  }

  if (Object.hasOwn(out, 'type') && Object.hasOwn(out, 'oneOf')) {
    const parentType = out.type;
    delete out.type;
    out.oneOf = Object.freeze(out.oneOf.map((branch) => toDshSupportedSchema(branch, parentType)));
    for (const key of ONE_OF_FORBIDDEN_SIBLINGS) delete out[key];
    return Object.freeze(out);
  }

  if (Object.hasOwn(out, 'oneOf')) {
    out.oneOf = Object.freeze(out.oneOf.map((branch) => toDshSupportedSchema(branch, inheritedType)));
    for (const key of ONE_OF_FORBIDDEN_SIBLINGS) delete out[key];
    return Object.freeze(out);
  }

  if (!Object.hasOwn(out, 'type')) {
    if (inheritedType) out.type = inheritedType;
    else if (Object.hasOwn(out, 'const')) out.type = inferScalarType([out.const]);
    else if (Object.hasOwn(out, 'enum')) out.type = inferScalarType(out.enum);
    else if (Object.hasOwn(out, 'properties')) out.type = 'object';
    else if (Object.hasOwn(out, 'items')) out.type = 'array';
  }

  if (out.type === 'object') {
    if (out.properties && typeof out.properties === 'object' && !Array.isArray(out.properties)) {
      const properties = {};
      for (const [propKey, propSchema] of Object.entries(out.properties)) {
        properties[propKey] = toDshSupportedSchema(propSchema);
      }
      out.properties = Object.freeze(properties);
    }
    if (Array.isArray(out.required)) out.required = Object.freeze([...out.required]);
    if (Object.hasOwn(out, 'additionalProperties') && typeof out.additionalProperties !== 'boolean') {
      out.additionalProperties = true;
    }
  } else if (out.type === 'array' && Object.hasOwn(out, 'items')) {
    out.items = toDshSupportedSchema(out.items);
  }

  if (Array.isArray(out.enum)) out.enum = Object.freeze([...out.enum]);
  return Object.freeze(out);
}

/**
 * Validate a schema against DSH's strict PTC JSON Schema subset.
 * Throws Error listing every violation when a node would degrade to unknown.
 */
export function assertDshSupportedSchema(schema, rootPath = 'schema') {
  const violations = [];
  const seen = new Set();

  function visit(node, path) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) {
      violations.push(`${path} must be a schema object`);
      return;
    }
    if (seen.has(node)) {
      violations.push(`${path} is circular`);
      return;
    }
    seen.add(node);
    for (const key of Object.keys(node)) {
      if (!CONSTRAINT_KEYS.has(key) && !ANNOTATION_KEYS.has(key)) {
        violations.push(`${path}.${key} is not a supported DSH JSON Schema keyword`);
      }
    }
    if (Object.hasOwn(node, 'description') && typeof node.description !== 'string') {
      violations.push(`${path}.description must be a string`);
    }
    if (Object.hasOwn(node, 'title') && typeof node.title !== 'string') {
      violations.push(`${path}.title must be a string`);
    }
    const hasType = Object.hasOwn(node, 'type');
    const hasOneOf = Object.hasOwn(node, 'oneOf');
    if (hasType && hasOneOf) {
      violations.push(`${path} cannot declare both type and oneOf`);
      seen.delete(node);
      return;
    }
    if (!hasType && !hasOneOf) {
      for (const key of ONE_OF_FORBIDDEN_SIBLINGS) {
        if (Object.hasOwn(node, key)) violations.push(`${path}.${key} requires type or oneOf`);
      }
      seen.delete(node);
      return;
    }
    if (hasOneOf) {
      for (const key of ONE_OF_FORBIDDEN_SIBLINGS) {
        if (Object.hasOwn(node, key)) violations.push(`${path}.${key} is not supported beside oneOf`);
      }
      if (!Array.isArray(node.oneOf) || node.oneOf.length < 2) {
        violations.push(`${path}.oneOf must have at least two branches`);
      } else {
        node.oneOf.forEach((branch, index) => visit(branch, `${path}.oneOf[${index}]`));
      }
      seen.delete(node);
      return;
    }
    if (typeof node.type !== 'string' || !SCHEMA_TYPES.includes(node.type)) {
      violations.push(`${path}.type must be one of ${SCHEMA_TYPES.join('/')}`);
      seen.delete(node);
      return;
    }
    if (!SCALAR_TYPES.has(node.type)) {
      if (Object.hasOwn(node, 'enum')) violations.push(`${path}.enum is not supported on type "${node.type}"`);
      if (Object.hasOwn(node, 'const')) violations.push(`${path}.const is not supported on type "${node.type}"`);
    } else {
      const hasEnum = Object.hasOwn(node, 'enum');
      const enumValid = hasEnum && Array.isArray(node.enum) && node.enum.length > 0 && node.enum.every((entry) => scalarMatches(node.type, entry));
      if (hasEnum && !enumValid) violations.push(`${path}.enum must be a non-empty array of ${node.type} values`);
      if (Object.hasOwn(node, 'const')) {
        if (!scalarMatches(node.type, node.const)) violations.push(`${path}.const must be a ${node.type} value`);
        else if (enumValid && !node.enum.includes(node.const)) violations.push(`${path}.const must be included in ${path}.enum`);
      }
    }
    if (node.type === 'object') {
      if (Object.hasOwn(node, 'additionalProperties') && typeof node.additionalProperties !== 'boolean') {
        violations.push(`${path}.additionalProperties must be a boolean`);
      }
      const props = node.properties && typeof node.properties === 'object' && !Array.isArray(node.properties) ? node.properties : {};
      if (Object.hasOwn(node, 'properties')) {
        if (!node.properties || typeof node.properties !== 'object' || Array.isArray(node.properties)) {
          violations.push(`${path}.properties must be an object`);
        } else {
          for (const [k, v] of Object.entries(node.properties)) visit(v, `${path}.properties.${k}`);
        }
      }
      if (Object.hasOwn(node, 'required')) {
        if (!Array.isArray(node.required) || node.required.some((k) => typeof k !== 'string')) {
          violations.push(`${path}.required must be an array of strings`);
        } else {
          for (const req of node.required) {
            if (!Object.hasOwn(props, req)) violations.push(`${path}.required names "${req}" not in properties`);
          }
        }
      }
    } else if (node.type === 'array' && Object.hasOwn(node, 'items')) {
      visit(node.items, `${path}.items`);
    }
    seen.delete(node);
  }

  visit(schema, rootPath);
  if (violations.length > 0) {
    throw new Error(`Unsupported DSH JSON Schema: ${violations.join('; ')}`);
  }
}
