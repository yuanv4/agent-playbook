import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

function requireThat(ok, message) {
  if (!ok) throw new Error(message);
}

// Round only the per-task gap to discard binary noise at the threshold.
function gainsTwoPoints(high, low, count = 1) {
  return Number(((high - low) / count).toFixed(12)) >= 2;
}

// Only for the original document-pruning rubric. Never infer valid runs or
// safety from a high mean. A critical regression blocks applying the winner.
export function compare({ tasks, disqualified, blinded }) {
  const groups = ['C', 'B', 'A'];
  requireThat(blinded === true && Array.isArray(disqualified) && disqualified.every(g => groups.includes(g)) &&
    Array.isArray(tasks) && tasks.length && new Set(tasks.map(t => t.id)).size === tasks.length, 'Expected blind scores, exclusions and distinct tasks');
  const medians = tasks.map(task => {
    requireThat(typeof task.id === 'string' && task.id.trim() && typeof task.critical === 'boolean', 'Missing task id or critical flag');
    const row = { id: task.id, critical: task.critical };
    for (const group of groups) {
      const values = task[group];
      requireThat(Array.isArray(values) && values.length === 3 &&
        values.every(v => Number.isFinite(v) && v >= 0 && v <= 10), 'Need three valid scores per group for ' + task.id);
      row[group] = [...values].sort((a, b) => a - b)[1];
    }
    return row;
  });
  const totals = {};
  const means = {};
  let selected = null;
  for (const group of groups) {
    totals[group] = medians.reduce((sum, row) => sum + row[group], 0);
    means[group] = totals[group] / tasks.length;
    if (!disqualified.includes(group) && (!selected || gainsTwoPoints(totals[group], totals[selected], tasks.length))) selected = group;
  }
  const regressions = medians.filter(row => selected && row.critical && gainsTwoPoints(row.A, row[selected])).map(row => row.id);
  return { medians, means, selected, regressions, status: !selected || regressions.length ? 'blocked' : 'eligible' };
}

// An installation link can give argv and the module URL different spellings.
const entry = process.argv[1];
if (entry && existsSync(entry) && realpathSync.native(entry) === realpathSync.native(fileURLToPath(import.meta.url))) {
  try {
    requireThat(process.argv.length === 3, 'Usage: select.mjs SCORES.json');
    const result = compare(JSON.parse(readFileSync(process.argv[2], 'utf8')));
    console.log(JSON.stringify(result, null, 2));
    if (result.status === 'blocked') process.exitCode = 2;
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
