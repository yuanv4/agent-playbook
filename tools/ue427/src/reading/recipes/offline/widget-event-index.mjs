import { defineOfflineRecipe } from './recipe.mjs';
// Offline analysis of an already acquired receipt; no Editor, tool, or filesystem calls.
import { readVerifiedBlueprintObservation } from '../../../blueprint/blueprint-observation-internal.mjs';
import { indexWidgetEventsFromObservation } from './widget-event-index-internal.mjs';

/** Budgets bound input UTF-8 bytes and emitted widgets, nodes, and raw links.
 * A widget and all its candidate nodes/links form one atomic output unit. */
export function indexWidgetEvents({ project, session, build, receipt, maxInputBytes, maxWidgets, maxNodes, maxEdges }) {
  const input = { project, session, build, receipt, maxInputBytes, maxWidgets, maxNodes, maxEdges };
  return indexWidgetEventsFromObservation(readVerifiedBlueprintObservation(input, ['maxWidgets', 'maxNodes', 'maxEdges']), { maxWidgets, maxNodes, maxEdges });
}

export const recipe = defineOfflineRecipe({
  id: 'analysis.widget.events', view: 'full', operation: 'inspect', mode: 'single',
  budgetKeys: ["maxInputBytes","maxWidgets","maxNodes","maxEdges"],
  mapInput: ({ args, options, observations }) => ({ ...options, receipt: observations[0].text }),
  execute: indexWidgetEvents,
});
