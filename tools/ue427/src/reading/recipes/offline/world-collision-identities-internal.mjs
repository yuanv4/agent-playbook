// Internal bookkeeping, not a security boundary against code in the same process.
const identities = new WeakMap();

export function registerWorldCollisionIdentities(result, maps) {
  if (identities.has(result)) throw new TypeError('collision index already registered');
  identities.set(result, maps);
}

export function getWorldCollisionIdentities(result) {
  const maps = identities.get(result);
  if (!maps) throw new TypeError('invalid collision index');
  return Object.fromEntries(Object.entries(maps).map(([kind, map]) => [kind, [...map].map(([folded, names]) => [folded, [...names]])]));
}
