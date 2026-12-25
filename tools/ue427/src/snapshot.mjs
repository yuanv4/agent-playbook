export const snapshot = (value, depth = 0, path = 'request', maxDepth = 5) => {
  if (value === null || ['undefined', 'string', 'boolean', 'number'].includes(typeof value)) return value;
  if (typeof value !== 'object') throw new TypeError('invalid request data value');
  if (depth > maxDepth) throw new TypeError('invalid request data depth');
  const array = Array.isArray(value);
  const prototype = Object.getPrototypeOf(value);
  if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) throw new TypeError('invalid edit data prototype');
  for (let p = value; p; p = Object.getPrototypeOf(p)) {
    if (Object.getOwnPropertyDescriptor(p, 'toJSON')) throw new TypeError('invalid edit data toJSON');
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = Reflect.ownKeys(descriptors);
  if (array) {
    const length = descriptors.length.value;
    if (keys.length !== length + 1) throw new TypeError(`invalid ${path} array`);
    const result = [];
    for (let i = 0; i < length; i++) {
      const descriptor = descriptors[String(i)];
      if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) throw new TypeError(`invalid ${path} array`);
      Object.defineProperty(result, String(i), { value: snapshot(descriptor.value, depth + 1, `${path}[${i}]`, maxDepth), enumerable: true, configurable: true, writable: true });
    }
    return Object.freeze(result);
  }
  const result = Object.create(null);
  for (const key of keys) {
    const descriptor = descriptors[key];
    if (typeof key !== 'string' || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) throw new TypeError('invalid edit data property');
    Object.defineProperty(result, key, { value: snapshot(descriptor.value, depth + 1, `${path}.${key}`, maxDepth), enumerable: true });
  }
  return Object.freeze(result);
};
