import { defineOfflineRecipe } from './recipe.mjs';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { readVerifiedBlueprintObservation } from '../../../blueprint/blueprint-observation-internal.mjs';
import { BLUEPRINT_WIDGET_ANIMATION_STRUCTURE_CAPABILITY } from '../../../contract/wire.mjs';
import { OFFLINE_TRUST_LIMITATION } from '../../../offline-trust.mjs';

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string' && value.length > 0;
const bytes = value => Buffer.byteLength(JSON.stringify(value), 'utf8');

/** Select records from one verified full receipt. Selectors are exact and case-sensitive. */
export function indexWidgetAnimation(input) {
  const { source, animationPath, binding, trackPath, maxRecords, maxOutputBytes } = input;
  if (!['authored', 'generated'].includes(source) || !Number.isSafeInteger(maxRecords) || maxRecords < 0 ||
      !Number.isSafeInteger(maxOutputBytes) || maxOutputBytes < 0 ||
      [animationPath, binding, trackPath].some(x => x !== undefined && !text(x))) throw new TypeError('invalid selector or budget');
  const { receipt: r, input_bytes } = readVerifiedBlueprintObservation(input, ['maxRecords', 'maxOutputBytes']);
  const output = {
    project: input.project, session: input.session, build: input.build, asset: r.asset, source, input_bytes,
    status: 'ok', records: [], limitations: [OFFLINE_TRUST_LIMITATION,
      'Stored records do not establish runtime evaluation or authored/generated agreement.',
      'Oversized tracks are omitted; select a narrower receipt or inspect the receipt directly.'],
  };
  if (bytes(output) > maxOutputBytes) throw new RangeError('output byte budget too small');
  const finish = () => {
    if (output.status === 'ok' && output.records.length === 0) output.status = 'not_found';
    if (bytes(output) > maxOutputBytes) throw new RangeError('output byte budget too small');
    return output;
  };
  const invalid = () => { output.status = 'invalid_structure'; };
  const truncate = () => { if (output.status !== 'invalid_structure') output.status = 'truncated'; };
  const add = (record, fallback) => {
    if (output.records.length >= maxRecords) { truncate(); return; }
    output.records.push(record);
    if (bytes(output) <= maxOutputBytes) return;
    output.records.pop();
    truncate();
    if (fallback) {
      output.records.push(fallback);
      if (bytes(output) > maxOutputBytes) output.records.pop();
    }
  };
  if (!r.capabilities.includes(BLUEPRINT_WIDGET_ANIMATION_STRUCTURE_CAPABILITY)) { output.status = 'unavailable'; return finish(); }
  if (r.umg_applicable === false) { output.status = 'not_applicable'; return finish(); }
  const structure = r.widget_animation_structure;
  if (object(structure) && Number.isInteger(structure.version) && structure.version !== 1) {
    output.status = 'unsupported_version';
    return finish();
  }
  if (!object(structure) || structure.version !== 1 || !Array.isArray(structure.authored) || !Array.isArray(structure.generated)) {
    invalid();
    return finish();
  }
  for (const animation of structure[source]) {
    if (!object(animation) || animation.source !== source || !text(animation.path) || !text(animation.owner) ||
        !Array.isArray(animation.animation_bindings) || !Array.isArray(animation.movie_scene_bindings) || !Array.isArray(animation.master_tracks)) {
      invalid();
      continue;
    }
    if (animationPath !== undefined && animation.path !== animationPath) continue;
    const identity = {
      source, owner: animation.owner, animation_path: animation.path, animation_name: animation.name,
      widget_tree_path: animation.widget_tree_path, tick_resolution: animation.tick_resolution,
      display_rate: animation.display_rate, playback_range: animation.playback_range,
    };
    const validBindings = animation.animation_bindings.every(item => object(item) && text(item.guid) && typeof item.widget_name === 'string');
    const validMovieBindings = animation.movie_scene_bindings.every(item => object(item) && text(item.guid) && Array.isArray(item.tracks));
    if (!validBindings || !validMovieBindings) { invalid(); continue; }
    const matchingBindings = binding === undefined ? animation.animation_bindings : animation.animation_bindings.filter(item => item.guid === binding || item.widget_name === binding);
    const guids = new Set(matchingBindings.map(item => item.guid));
    if (binding !== undefined && animation.movie_scene_bindings.some(item => item.guid === binding)) guids.add(binding);
    if (binding === undefined && trackPath === undefined) {
      add({ ...identity, kind: 'animation', movie_scene_path: animation.movie_scene_path, movie_scene_available: animation.movie_scene_available });
    }
    if (trackPath === undefined) {
      for (const item of matchingBindings) add({ ...identity, kind: 'animation_binding', binding: item });
    }
    const groups = [
      ...animation.movie_scene_bindings.map(item => ({ binding: item, tracks: item.tracks })),
      { binding: null, tracks: animation.master_tracks },
    ];
    for (const group of groups) {
      if (binding !== undefined && (!group.binding || !guids.has(group.binding.guid))) continue;
      const bindingIdentity = group.binding ? {
        guid: group.binding.guid, name: group.binding.name,
        animation_binding_status: group.binding.animation_binding_status, animation_binding_count: group.binding.animation_binding_count,
      } : null;
      if (trackPath === undefined && group.binding) add({ ...identity, kind: 'movie_scene_binding', binding: bindingIdentity });
      for (const track of group.tracks) {
        if (!object(track) || !text(track.path) || !text(track.class) || !Array.isArray(track.sections) ||
            !track.sections.every(section => object(section) && text(section.path) && text(section.class) && text(section.support) && Array.isArray(section.channels) &&
              section.channels.every(channel => object(channel) && text(channel.name) && typeof channel.enabled === 'boolean' && Array.isArray(channel.keys)))) {
          invalid();
          continue;
        }
        if (trackPath !== undefined && track.path !== trackPath) continue;
        const support = track.sections.some(section => !['float', '2d_transform'].includes(section.support)) ? 'contains_unsupported_sections' : 'reported';
        const summary = {
          path: track.path, class: track.class, property_name: track.property_name, property_path: track.property_path,
          sections: track.sections.map(section => ({ path: section.path, class: section.class, support: section.support,
            channels: section.channels.map(channel => ({ name: channel.name, enabled: channel.enabled })) })),
        };
        const base = { ...identity, kind: 'track', binding: bindingIdentity, support };
        if (trackPath === undefined) add({ ...base, track: summary });
        else add({ ...base, track }, { ...base, track: summary, omitted: 'output_byte_budget' });
      }
    }
  }
  return finish();
}

// JSON configuration from a file or stdin. The receipt is supplied as a string in that configuration.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const input = JSON.parse(readFileSync(process.argv[2] ?? 0, 'utf8'));
    process.stdout.write(`${JSON.stringify(indexWidgetAnimation(input))}\n`);
  } catch (error) {
    process.stderr.write(`${error.name}: ${error.message}\n`);
    process.exitCode = 1;
  }
}

export const recipe = defineOfflineRecipe({
  id: 'analysis.widget.animations', view: 'full', operation: 'inspect', mode: 'single',
  budgetKeys: ["maxInputBytes","maxRecords"],
  selectors: {"animationSource":{"type":"string","enum":["authored","generated"],"default":"authored"},"animationPath":{"type":"string","minLength":1},"binding":{"type":"string","minLength":1},"trackPath":{"type":"string","minLength":1}},
  mapInput: ({ args, options, observations }) => ({ ...options, receipt: observations[0].text, source: args.selector?.animationSource ?? 'authored' }),
  execute: indexWidgetAnimation,
});
