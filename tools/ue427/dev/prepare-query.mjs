import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { localPath, readBytes, utf8 } from '../mcp/ue427/files.mjs';
import { buildNativeModule } from '../src/ops/native-module-builder.mjs';
export { buildNativeModule, buildArguments, hostProject, inspectDump } from '../src/ops/native-module-builder.mjs';
import { APPROVED_UE_POLICY } from '../src/query/policy.mjs';
import { QUERY_BRIDGE_BUILD, QUERY_POLICY, recipeQueryPlan } from '../src/reading/query-contract.mjs';
import { planRead } from '../src/reading/reader.mjs';
import { recipes } from '../src/reading/registry.mjs';
import { generateConstrainedQueryModule, generateRecipeModule, RECIPE_DEFINITIONS } from './generate-query-module.mjs';

const ueRoot = fileURLToPath(new URL('../', import.meta.url));
const json = async file => JSON.parse(utf8(await readBytes(await localPath(file), 1024 * 1024)));

export function selectQuery({ recipe, request }) {
  if ((recipe === undefined) === (request === undefined)) throw new Error('Specify exactly one of --recipe or --request');
  if (request !== undefined) {
    const { args, queryPlan } = planRead(request);
    if (!queryPlan || args.source || !['read', 'validate_query', 'discover'].includes(args.action)) {
      throw new Error('Expected ue427_read arguments for a resident query');
    }
    if (queryPlan.recipeId === 'cpp.query') {
      const { target, expectedRuntime } = queryPlan.spec;
      if (target.objectPath && target.objectPath.split('.')[0] !== args.target) throw new Error('Query object path belongs to a different package');
      if (expectedRuntime?.bridge && expectedRuntime.bridge !== QUERY_BRIDGE_BUILD) throw new Error('Query expects a different bridge build');
      return queryPlan;
    }
    recipe = queryPlan.recipeId;
  }
  if (typeof recipe !== 'string' || !Object.hasOwn(RECIPE_DEFINITIONS, recipe) || recipes[recipe]?.executor !== 'cpp_module') {
    throw new Error('Unknown or disabled native recipe. For cpp.query use --request');
  }
  return recipeQueryPlan(recipe);
}

export async function prepareQuery({ recipe, request, engineRoot, build = false }) {
  const plan = selectQuery({ recipe, request });
  const { version, recipeId, queryHash, spec } = plan;
  const identity = { version, recipeId, queryHash, bridge: QUERY_BRIDGE_BUILD, policy: spec ? APPROVED_UE_POLICY.id : QUERY_POLICY };
  const result = { ...identity, approved: false, runtimeVerified: false, deployed: false };
  if (!build) return { ...result, status: 'planned' };
  const generate = spec ? generateConstrainedQueryModule : generateRecipeModule;
  return buildNativeModule({ engineRoot, plan, identity, generate, entry: 'UE427QueryRun', outputDir: join(ueRoot, 'dist', 'queries'), expectedEngineVersion: spec ? APPROVED_UE_POLICY.engineVersion : undefined, kind: 'query' });
}

async function main() {
  const { values } = parseArgs({ options: { recipe: { type: 'string' }, request: { type: 'string' },
    'engine-root': { type: 'string' }, build: { type: 'boolean' } } });
  if (values.build && !values['engine-root']) throw new Error('--build requires --engine-root with an absolute UE4.27 path');
  const request = values.request === undefined ? undefined : await json(resolve(values.request));
  console.log(JSON.stringify(await prepareQuery({ recipe: values.recipe, request, build: values.build, engineRoot: values['engine-root'] }), null, 2));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
