const TOTAL_BYTES = 64 * 1024 * 1024;
const budgets = {
  maxInputBytes: TOTAL_BYTES, maxVariables: 4096, maxNodes: 20000, maxGraphs: 1024,
  maxPins: 80000, maxLinks: 80000, maxWidgets: 5000, maxEdges: 20000,
  maxActors: 10000, maxComponents: 40000, maxChanges: 4096, maxFields: 4096,
  maxRecords: 2048, maxDepth: 16, maxPairs: 10000, maxQueries: 128,
  maxQueuedNodes: 1024, maxReceipts: 32, maxAssets: 2048,
};

/** A recipe owns its source requirements, selectors, input mapping and algorithm. */
export function defineOfflineRecipe({ id, view, operation = 'inspect', mode = 'single', relatedViews = [view], maxPerView = {}, budgetKeys, selectors = {}, required = [], mapInput, execute }) {
  const properties = Object.freeze({
    ...Object.fromEntries(budgetKeys.map(key => [key, Object.freeze({ type: 'integer', minimum: 0, maximum: key === 'maxInputBytes' ? TOTAL_BYTES : 1000000, default: budgets[key] })])),
    ...selectors,
  });
  return Object.freeze({
    id, analysis: true, view, operation, mode, relatedSources: mode !== 'single',
    ...(required.length ? { requiredSelectors: Object.freeze([...required]) } : {}),
    sources: Object.freeze({
      primary: Object.freeze({ views: Object.freeze([view]), operation }),
      related: Object.freeze({ views: Object.freeze([...relatedViews]), operation: 'inspect', minimum: mode === 'pair' ? 1 : 0, maximum: mode === 'single' ? 0 : mode === 'pair' ? 1 : 31 }),
      maxPerView: Object.freeze({ ...maxPerView }),
    }),
    selector: Object.freeze({ type: 'object', properties, additionalProperties: false, ...(required.length ? { required: Object.freeze([...required]) } : {}) }),
    mapInput, execute,
  });
}

export function executeOfflineRecipe(recipe, { args, observations }) {
  const options = {
    project: args.source.project, session: args.source.session, build: args.source.build,
    asset: args.source.asset, requestId: args.source.requestId,
    ...Object.fromEntries(Object.entries(recipe.selector.properties).filter(([, schema]) => schema.default !== undefined).map(([key, schema]) => [key, schema.default])),
    ...args.selector, maxOutputBytes: args.maxOutputBytes,
  };
  return recipe.execute(recipe.mapInput({ args, observations, options }));
}
