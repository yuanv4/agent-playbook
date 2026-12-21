import { defineOfflineRecipe } from './recipe.mjs';
// Offline observations over a single already-acquired full Blueprint receipt.
import { readVerifiedBlueprintObservation } from '../../../blueprint/blueprint-observation-internal.mjs';
import { indexGraphLinksFromObservation } from './graph-link-index-internal.mjs';

/** Bounds UTF-8 input and emitted graph/node/pin/directed-link counts, not acquisition or parse heap. */
export function indexGraphLinks({ project, session, build, receipt, maxInputBytes, maxGraphs, maxNodes, maxPins, maxLinks }) {
  const input = { project, session, build, receipt, maxInputBytes, maxGraphs, maxNodes, maxPins, maxLinks };
  return indexGraphLinksFromObservation(readVerifiedBlueprintObservation(input, ['maxGraphs', 'maxNodes', 'maxPins', 'maxLinks']), { maxGraphs, maxNodes, maxPins, maxLinks });
}

export const recipe = defineOfflineRecipe({
  id: 'analysis.graph.links', view: 'full', operation: 'inspect', mode: 'single',
  budgetKeys: ["maxInputBytes","maxGraphs","maxNodes","maxPins","maxLinks"],
  mapInput: ({ args, options, observations }) => ({ ...options, receipt: observations[0].text }),
  execute: indexGraphLinks,
});
