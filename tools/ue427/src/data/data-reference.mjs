const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max && value.trim() === value && !/[\x00-\x1f\x7f-\x9f]/.test(value);
export function dataReferenceValue(value) {
  if (!object(value) || Object.keys(value).length !== 3 || !['type', 'classPath', 'objectPath'].every(key => Object.hasOwn(value, key)) || !['hard_ref', 'soft_ref'].includes(value.type) || !text(value.classPath, 1024) || !value.classPath.startsWith('/') || typeof value.objectPath !== 'string') return false;
  if (value.objectPath === '') return true;
  if (!text(value.objectPath, 1024) || !/^\/(?:Game|Engine)\//.test(value.objectPath) || /[:\\]/.test(value.objectPath)) return false;
  const dot = value.objectPath.lastIndexOf('.'), pkg = value.objectPath.slice(0, dot), name = value.objectPath.slice(dot + 1);
  return dot > 0 && name.length > 0 && !name.includes('/') && !pkg.includes('.') && !pkg.endsWith('/') && !pkg.includes('//');
}
export function sameDataReferenceValue(actual, expected) {
  return dataReferenceValue(actual) && dataReferenceValue(expected) && actual.type === expected.type && actual.classPath === expected.classPath && (actual.type === 'soft_ref' ? actual.objectPath.toLowerCase() === expected.objectPath.toLowerCase() : actual.objectPath === expected.objectPath);
}
export function validReferenceVerification(value, verification, after = false) {
  if (!dataReferenceValue(value)) return false;
  if (value.objectPath === '') return verification === 'null';
  if (!['verified', 'unverified', 'incompatible'].includes(verification)) return false;
  return !after || (verification !== 'incompatible' && (value.type !== 'hard_ref' || verification === 'verified'));
}
