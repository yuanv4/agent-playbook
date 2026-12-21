import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { stageQuery } from '../../tools/ue427/mcp/ue427/query-candidate.mjs';

export { stageQuery };

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { project: { type: 'string' }, session: { type: 'string' },
    candidate: { type: 'string' }, replace: { type: 'boolean' } } });
  stageQuery(values).then(result => console.log(JSON.stringify(result, null, 2)))
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}
