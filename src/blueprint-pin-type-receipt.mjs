const text = value => typeof value === 'string';
export function validBlueprintPinType(t) {
  if (!t || !text(t.category) || !text(t.subcategory) || !['none', 'array', 'set', 'map'].includes(t.container) || !['isReference', 'isConst', 'isWeakPointer', 'isUObjectWrapper'].every(key => typeof t[key] === 'boolean') || (t.object !== undefined && !text(t.object))) return false;
  if (t.member !== undefined && (!t.member || typeof t.member !== 'object' || ['parent', 'name', 'guid'].some(key => t.member[key] !== undefined && !text(t.member[key])))) return false;
  if (t.container !== 'map') return t.valueType === undefined;
  const v = t.valueType; return !!v && text(v.category) && text(v.subcategory) && ['isConst', 'isWeakPointer', 'isUObjectWrapper'].every(key => typeof v[key] === 'boolean') && (v.object === undefined || text(v.object));
}
