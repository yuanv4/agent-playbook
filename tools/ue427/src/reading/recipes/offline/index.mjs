import { recipe as recipe0 } from './graph-link-index.mjs';
import { recipe as recipe1 } from './widget-tree-index.mjs';
import { recipe as recipe2 } from './widget-event-index.mjs';
import { recipe as recipe3 } from './widget-first-hop.mjs';
import { recipe as recipe4 } from './widget-animation-index.mjs';
import { recipe as recipe5 } from './blueprint-variable-index.mjs';
import { recipe as recipe6 } from './blueprint-variable-diff.mjs';
import { recipe as recipe7 } from './widget-tree-diff.mjs';
import { recipe as recipe8 } from './data-asset-field-index.mjs';
import { recipe as recipe9 } from './data-table-field-index.mjs';
import { recipe as recipe10 } from './niagara-structure-index.mjs';
import { recipe as recipe11 } from './material-parent-evidence.mjs';
import { recipe as recipe12 } from './world-relationships.mjs';
import { recipe as recipe13 } from './world-collision-index.mjs';
import { recipe as recipe14 } from './world-collision-diff.mjs';
import { recipe as recipe15 } from './world-render-diff.mjs';
import { recipe as recipe16 } from './world-scene-visibility-diff.mjs';
import { recipe as recipe17 } from './world-relative-transform-diff.mjs';
import { recipe as recipe18 } from './world-dependencies.mjs';
import { recipe as recipe19 } from './registry-consistency.mjs';
import { recipe as recipe20 } from './registry-metadata-diff.mjs';
import { recipe as recipe21 } from './impact-graph.mjs';

export const OFFLINE_RECIPES = Object.freeze(Object.fromEntries([
  recipe0,
  recipe1,
  recipe2,
  recipe3,
  recipe4,
  recipe5,
  recipe6,
  recipe7,
  recipe8,
  recipe9,
  recipe10,
  recipe11,
  recipe12,
  recipe13,
  recipe14,
  recipe15,
  recipe16,
  recipe17,
  recipe18,
  recipe19,
  recipe20,
  recipe21,
].map(recipe => [recipe.id, recipe])));
