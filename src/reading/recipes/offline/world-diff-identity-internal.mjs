import { WORLD_COMPONENTS_CAPABILITY } from '../../../contract/wire.mjs';

export function scanWorldIdentity(r, caps, values) {
  const identityIssues = new Set();
  const spellings = { object_path: new Map(), package_name: new Map(), class_path: new Map() };
  const identity = value => { if (/[^\x00-\x7f]/.test(value)) identityIssues.add('non_ascii_identity'); };
  const collect = (kind, value) => {
    identity(value);
    const folded = value.replace(/[A-Z]/g, c => c.toLowerCase());
    const variants = spellings[kind].get(folded) ?? new Set();
    if (kind === 'object_path' && variants.size) identityIssues.add('casefold_path_conflict');
    if (kind !== 'object_path' && variants.size && !variants.has(value)) identityIssues.add(`casefold_${kind}_conflict`);
    variants.add(value);
    spellings[kind].set(folded, variants);
  };
  for (const value of values) identity(value);
  collect('object_path', r.world.object_path); collect('package_name', r.world.package_name);
  for (const level of r.world.levels) {
    collect('object_path', level.object_path); collect('package_name', level.package_name);
    for (const actor of level.actors) {
      collect('object_path', actor.object_path); collect('class_path', actor.class_path);
      if (caps.has(WORLD_COMPONENTS_CAPABILITY)) for (const component of actor.components) {
        collect('object_path', component.object_path); collect('class_path', component.class_path);
      }
    }
  }
  return { identityIssues, spellings };
}

export function compareWorldIdentity(left, right) {
  const identityIssues = new Set([...left.identityIssues, ...right.identityIssues]);
  for (const kind of Object.keys(left.spellings)) for (const [folded, variants] of left.spellings[kind]) {
    const other = right.spellings[kind].get(folded);
    if (other && [...variants].some(value => [...other].some(peer => value !== peer))) identityIssues.add(kind === 'object_path' ? 'casefold_path_conflict' : `casefold_${kind}_conflict`);
  }
  const rightLevels = new Map(right.r.world.levels.map(level => [level.object_path, level.package_name]));
  if (left.r.world.levels.some(level => rightLevels.has(level.object_path) && rightLevels.get(level.object_path) !== level.package_name)) identityIssues.add('level_package_conflict');
  if (left.r.world.object_path !== right.r.world.object_path || left.r.world.package_name !== right.r.world.package_name) identityIssues.add('world_identity_conflict');
  return identityIssues;
}
