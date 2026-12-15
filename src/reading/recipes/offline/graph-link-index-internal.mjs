// Private graph-link index over one already validated full receipt. Not a
// package export; public wrappers own identity, budget and receipt validation.
import { OFFLINE_TRUST_LIMITATION } from '../../../offline-trust.mjs';
import { BLUEPRINT_GRAPH_NODE_SLOTS_CAPABILITY, BLUEPRINT_PIN_RAW_FACTS_CAPABILITY } from '../../../contract/wire.mjs';

const obj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const text = x => typeof x === 'string' && x.trim().length > 0;
const name = x => text(x) && x !== 'None';
const guid = x => typeof x === 'string' && /^(?:[0-9a-f]{32}|[0-9a-f]{8}(?:-[0-9a-f]{8}){3})$/i.test(x) && /[1-9a-f]/i.test(x);
const dir = x => x === 'input' || x === 'output';
const key = x => guid(x) ? x.replaceAll('-', '').toLowerCase() : null;
const add = (map, k, v) => { const a = map.get(k) ?? []; a.push(v); map.set(k, a); };
const identity = (graph, node, pin) => ({ graph_path: graph?.path ?? null, graph_guid: graph?.guid ?? null, node_guid: node?.guid ?? null, pin_id: pin?.id ?? null, pin_name: pin?.name ?? null, direction: pin?.direction ?? null });

/** Emitted graph/node/pin/directed-link counts, not acquisition or parse heap. */
export function indexGraphLinksFromObservation({ project, session, build, receipt: r, input_bytes }, { maxGraphs, maxNodes, maxPins, maxLinks }) {
  const reasons = new Set();
  const nodeSlots = r.capabilities.includes(BLUEPRINT_GRAPH_NODE_SLOTS_CAPABILITY);
  const pinSlots = r.capabilities.includes(BLUEPRINT_PIN_RAW_FACTS_CAPABILITY);
  if (!r.complete_for_scope) reasons.add('incomplete');
  if (!nodeSlots) reasons.add('missing_node_slots_capability');
  if (!pinSlots) reasons.add('missing_pin_raw_facts_capability');
  if (!Array.isArray(r.graphs)) reasons.add('missing_graphs');
  const graphs = Array.isArray(r.graphs) ? r.graphs : [];
  const paths = new Map(), graphGuids = new Map();
  for (const g of graphs) {
    if (!obj(g)) { reasons.add('missing_graph_slot'); continue; }
    if (text(g.path)) add(paths, g.path, g);
    if (key(g.guid)) add(graphGuids, key(g.guid), g);
  }
  const allNodesByPath = new Map();
  let totalNodes = 0, totalPins = 0, totalLinks = 0;
  for (const graph of graphs) if (obj(graph) && Array.isArray(graph.nodes)) for (const node of graph.nodes) {
    totalNodes++;
    if (obj(node) && text(node.path)) add(allNodesByPath, node.path, node);
    if (obj(node) && Array.isArray(node.pins)) for (const pin of node.pins) {
      totalPins++;
      if (obj(pin)) totalLinks += Math.max(Array.isArray(pin.links) ? pin.links.length : 0, Array.isArray(pin.link_identities) ? pin.link_identities.length : 0);
    }
  }
  // Cache multi-value observations without collapsing duplicate identities or raw paths.
  const pinsByNode = new WeakMap(), validPinsByNode = new WeakMap(), linksByPin = new WeakMap(), consistentByPin = new WeakMap();
  const validPins = node => {
    if (!validPinsByNode.has(node)) validPinsByNode.set(node, Array.isArray(node.pins) && node.pins.every(x => obj(x) && key(x.id)));
    return validPinsByNode.get(node);
  };
  const nodePins = node => {
    if (!pinsByNode.has(node)) {
      const byId = new Map();
      if (Array.isArray(node.pins)) for (const pin of node.pins) if (obj(pin) && key(pin.id)) add(byId, key(pin.id), pin);
      pinsByNode.set(node, byId);
    }
    return pinsByNode.get(node);
  };
  const linkCounts = pin => {
    if (!linksByPin.has(pin)) {
      const byNode = new Map();
      if (Array.isArray(pin.link_identities)) pin.link_identities.forEach((x, i) => {
        if (!obj(x)) return;
        const nk = key(x.node_guid), pk = key(x.pin_id);
        let byPin = byNode.get(nk); if (!byPin) byNode.set(nk, byPin = new Map());
        let byRaw = byPin.get(pk); if (!byRaw) byPin.set(pk, byRaw = new Map());
        const raw = pin.links?.[i], entries = byRaw.get(raw) ?? [];
        entries.push(x); byRaw.set(raw, entries);
      });
      linksByPin.set(pin, byNode);
    }
    return linksByPin.get(pin);
  };
  const matchingLinks = (pin, nk, pk, raw) => linkCounts(pin).get(nk)?.get(pk)?.get(raw) ?? [];
  const consistentLinks = pin => {
    if (!consistentByPin.has(pin)) consistentByPin.set(pin, pin.link_identities.every((x, index) => {
      if (!obj(x) || !key(x.node_guid) || !key(x.pin_id) || !name(x.pin_name) || !dir(x.direction) || !text(pin.links[index])) return false;
      if (matchingLinks(pin, key(x.node_guid), key(x.pin_id), pin.links[index]).length !== 1) return false;
      const suffix = `:${x.pin_name}`;
      if (!pin.links[index].endsWith(suffix)) return false;
      const path = pin.links[index].slice(0, -suffix.length);
      const owners = allNodesByPath.get(path) ?? [];
      if (owners.length !== 1 || key(owners[0].guid) !== key(x.node_guid) || !Array.isArray(owners[0].pins)) return false;
      const candidates = nodePins(owners[0]).get(key(x.pin_id)) ?? [];
      return candidates.length === 1 && candidates[0].name === x.pin_name && candidates[0].direction === x.direction && candidates[0].owner_is_node === true && candidates[0].is_trashed === false;
    }));
    return consistentByPin.get(pin);
  };
  const budgetCoverage = graphs.length <= maxGraphs && totalNodes <= maxNodes && totalPins <= maxPins && totalLinks <= maxLinks;
  const snapshotCoverage = r.complete_for_scope && nodeSlots && pinSlots && Array.isArray(r.graphs) && graphs.every(g => obj(g) && text(g.path) && key(g.guid) && paths.get(g.path)?.length === 1 && graphGuids.get(key(g.guid))?.length === 1 && !g.null_node_count && Array.isArray(g.nodes) && g.nodes.every(n => obj(n) && key(n.guid) && text(n.path) && allNodesByPath.get(n.path)?.length === 1 && Array.isArray(n.pins) && !n.null_pin_count && n.pins.every(p => obj(p) && key(p.id) && name(p.name) && dir(p.direction))));
  let ng = 0, nn = 0, np = 0, nl = 0;
  const output = [];
  for (const g of graphs) {
    if (ng >= maxGraphs) { reasons.add('budget_graphs'); break; }
    ng++;
    if (!obj(g)) { output.push({ graph_path: null, graph_guid: null, node_slot_count: null, null_node_count: null, issues: ['missing_graph_slot'], nodes: [] }); continue; }
    const gi = [];
    if (!text(g.path) || !key(g.guid)) gi.push('missing_graph_identity');
    else if (paths.get(g.path).length !== 1 || graphGuids.get(key(g.guid)).length !== 1) gi.push('duplicate_graph_identity');
    if (!Array.isArray(g.nodes)) gi.push('missing_nodes');
    if (nodeSlots && g.null_node_count > 0) gi.push('missing_node_slot');
    const nodes = Array.isArray(g.nodes) ? g.nodes : [], nodeMap = new Map();
    for (const n of nodes) if (obj(n) && key(n.guid)) add(nodeMap, key(n.guid), n);
    const gout = { graph_path: g.path ?? null, graph_guid: g.guid ?? null, node_slot_count: nodeSlots ? g.node_slot_count : null, null_node_count: nodeSlots ? g.null_node_count : null, issues: gi, nodes: [] }; output.push(gout);
    for (const issue of gi) reasons.add(issue);
    for (const n of nodes) {
      if (nn >= maxNodes) { reasons.add('budget_nodes'); break; }
      nn++;
      if (!obj(n)) { reasons.add('missing_node_slot'); gout.nodes.push({ node_guid: null, pin_slot_count: null, null_pin_count: null, issues: ['missing_node_slot'], pins: [] }); continue; }
      const ni = [];
      if (!key(n.guid)) ni.push('missing_node_identity');
      else if (nodeMap.get(key(n.guid)).length !== 1) ni.push('duplicate_node_identity');
      if (!Array.isArray(n.pins)) ni.push('missing_pins');
      if (pinSlots && n.null_pin_count > 0) ni.push('missing_pin_slot');
      const pins = Array.isArray(n.pins) ? n.pins : [], pinMap = nodePins(n);
      const nout = { node_guid: n.guid ?? null, pin_slot_count: pinSlots ? n.pin_slot_count : null, null_pin_count: pinSlots ? n.null_pin_count : null, issues: ni, pins: [] }; gout.nodes.push(nout);
      for (const issue of ni) reasons.add(issue);
      for (const p of pins) {
        if (np >= maxPins) { reasons.add('budget_pins'); break; }
        np++;
        if (!obj(p)) { reasons.add('missing_pin_slot'); nout.pins.push({ pin_id: null, issues: ['missing_pin_slot'], links: [] }); continue; }
        const pi = [];
        if (!key(p.id) || !name(p.name) || !dir(p.direction)) pi.push('missing_pin_identity');
        if (key(p.id) && pinMap.get(key(p.id)).length !== 1) pi.push('duplicate_pin_identity');
        if (pinSlots && p.owner_is_node !== true) pi.push('pin_owner_mismatch');
        if (pinSlots && p.is_trashed !== false) pi.push('pin_trashed');
        if (!Array.isArray(p.links) || !Array.isArray(p.link_identities) || p.links.length !== p.link_identities.length) pi.push('missing_link_slots');
        const pout = { pin_id: p.id ?? null, pin_name: p.name ?? null, direction: p.direction ?? null, issues: pi, links: [] }; nout.pins.push(pout);
        for (const issue of pi) reasons.add(issue);
        const count = Math.max(Array.isArray(p.links) ? p.links.length : 0, Array.isArray(p.link_identities) ? p.link_identities.length : 0);
        for (let i = 0; i < count; i++) {
          if (nl >= maxLinks) { reasons.add('budget_links'); break; }
          nl++;
          const target = p.link_identities?.[i] ?? null, raw = p.links?.[i] ?? null;
          let status = 'unknown'; const issues = [];
          if (!text(raw) || !obj(target) || !key(target.node_guid) || !key(target.pin_id) || !name(target.pin_name) || !dir(target.direction)) issues.push('missing_link_identity');
          if (gi.length || ni.length || pi.length) issues.push('source_identity_or_slots_uncertain');
          if (obj(target) && key(target.node_guid) && key(target.pin_id) && Array.isArray(p.link_identities) && matchingLinks(p, key(target.node_guid), key(target.pin_id), raw).length > 1) issues.push('duplicate_link_identity');
          if (!issues.length) {
            const candidates = nodeMap.get(key(target.node_guid)) ?? [];
            if (candidates.length > 1) status = 'ambiguous_node';
            else if (!candidates.length) { issues.push('target_not_resolved_in_graph'); }
            else {
              const dest = candidates[0];
              const matches = nodePins(dest).get(key(target.pin_id)) ?? [];
              if (!text(dest.path) || raw !== `${dest.path}:${target.pin_name}` || allNodesByPath.get(dest.path)?.length !== 1) issues.push('target_path_mismatch_or_ambiguous');
              if (issues.length) status = 'unknown';
              else if (matches.length > 1) status = 'ambiguous_pin';
              else if (!matches.length) status = snapshotCoverage && budgetCoverage && Array.isArray(dest.pins) && !dest.null_pin_count && validPins(dest) ? 'missing_pin' : 'unknown';
              else {
                const q = matches[0];
                if (pinSlots && q.owner_is_node !== true) { issues.push('target_pin_owner_mismatch'); }
                else if (pinSlots && q.is_trashed !== false) { issues.push('target_pin_trashed'); }
                else if (target.pin_name !== q.name || target.direction !== q.direction) {
                  status = 'identity_mismatch';
                  if (target.pin_name !== q.name) issues.push('name_mismatch');
                  if (target.direction !== q.direction) issues.push('direction_mismatch');
                } else if (!name(q.name) || !dir(q.direction) || !Array.isArray(q.links) || !Array.isArray(q.link_identities) || q.links.length !== q.link_identities.length) issues.push('target_facts_missing');
                else {
                  const back = text(n.path) ? matchingLinks(q, key(n.guid), key(p.id), `${n.path}:${p.name}`) : [];
                  const consistentBackLinks = consistentLinks(q);
                  if (!consistentBackLinks) issues.push('target_link_identity_or_path_unknown');
                  else if (q === p) issues.push('self_link_without_distinct_reciprocal');
                  else if (back.length > 1) status = 'ambiguous_reciprocal';
                  else if (back.length === 1 && (back[0].pin_name !== p.name || back[0].direction !== p.direction)) { status = 'reciprocal_identity_mismatch'; if (back[0].pin_name !== p.name) issues.push('name_mismatch'); if (back[0].direction !== p.direction) issues.push('direction_mismatch'); }
                  else if (back.length === 1 && text(n.path) && allNodesByPath.get(n.path)?.length === 1 && snapshotCoverage && budgetCoverage) status = 'observed_reciprocal';
                  else if (back.length === 1) issues.push('reciprocal_path_or_coverage_unknown');
                  else if (snapshotCoverage && budgetCoverage && consistentBackLinks) status = 'single_sided';
                  else if (!consistentBackLinks) issues.push('target_link_identity_or_path_unknown');
                }
              }
            }
          }
          if (status !== 'observed_reciprocal') reasons.add(status);
          for (const issue of issues) reasons.add(issue);
          pout.links.push({ source: identity(g, n, p), raw_link: raw, target, status, issues });
        }
      }
    }
  }
  return { project, session, build, asset: r.asset, complete: reasons.size === 0, reasons: [...reasons], graphs: output, input_bytes, emitted_graphs: ng, emitted_nodes: nn, emitted_pins: np, emitted_links: nl, limitations: [OFFLINE_TRUST_LIMITATION,
    'Directed identities are observations within the containing graph, not proof of execution, schema validity, runtime behavior, or that cross-graph links are illegal. Missing targets are snapshot observations, not proof of a broken link.',
    'Missing capabilities, null slots and incomplete receipts prevent negative conclusions. Raw identities and paths are retained without inventing target graph identity.',
    'Budgets bound input UTF-8 bytes and emitted graph, node, pin and link counts; they do not bound already allocated input, JSON.parse heap or UE collection.',
  ] };
}
