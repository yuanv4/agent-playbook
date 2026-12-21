import test from 'node:test';
import assert from 'node:assert/strict';
import { indexGraphLinks } from '../../tools/ue427/src/reading/recipes/offline/graph-link-index.mjs';
import { BUILD_ID, BLUEPRINT_GRAPH_NODE_SLOTS_CAPABILITY as NS, BLUEPRINT_PIN_RAW_FACTS_CAPABILITY as PS } from '../../tools/ue427/src/contract/wire.mjs';
import { full } from '../fixtures/receipts.mjs';
const id = n => String(n).repeat(32);
const ident = (n,p,name,direction) => ({node_guid:id(n),pin_id:id(p),pin_name:name,direction});
function fixture() {
  const r=structuredClone(full); r.capabilities.push(NS,PS);
  const pin=(i,name,direction,target,raw)=>({id:id(i),name,direction,links:target?[raw]:[],link_identities:target?[target]:[],raw_link_count:target?1:0,is_trashed:false,owner_is_node:true,default_text_is_empty:true,default_object_is_null:true});
  const node=(i,path,p)=>({guid:id(i),path,pins:[p],pin_slot_count:1,null_pin_count:0});
  r.graphs=[{path:'/G1',guid:id(1),node_slot_count:2,null_node_count:0,nodes:[node(2,'/G1.A',pin(3,'Out','output',ident(4,5,'In','input'),'/G1.B:In')),node(4,'/G1.B',pin(5,'In','input',ident(2,3,'Out','output'),'/G1.A:Out'))]}];
  r.graph_count=1;r.node_count=2;r.pin_count=2; return r;
}
function run(r,opts={}) { const c=structuredClone(r); if(c.capabilities.includes(PS)){c.graph_count=c.graphs.length;c.node_count=c.graphs.reduce((s,g)=>s+g.nodes.length,0);c.pin_count=c.graphs.reduce((s,g)=>s+g.nodes.reduce((a,n)=>a+n.pins.length,0),0);} return indexGraphLinks({project:c.project,session:c.session,build:BUILD_ID,receipt:JSON.stringify(c),maxInputBytes:100000,maxGraphs:100,maxNodes:100,maxPins:100,maxLinks:100,...opts}); }
const first = x => x.graphs[0].nodes[0].pins[0].links[0];
test('reciprocal observations preserve raw identities and are stable',()=>{const r=fixture(),o=run(r);assert.deepEqual(o,run(r));assert.equal(first(o).status,'observed_reciprocal');assert.equal(first(o).raw_link,'/G1.B:In');assert.deepEqual(first(o).target,r.graphs[0].nodes[0].pins[0].link_identities[0]);assert.equal(o.complete,true);});
test('a self-link in one pin slot has no distinct reciprocal',()=>{
  const r=fixture(), g=r.graphs[0], node=g.nodes[0], pin=node.pins[0];
  g.nodes=[node]; g.node_slot_count=1;
  pin.links=['/G1.A:Out']; pin.link_identities=[ident(2,3,'Out','output')]; pin.raw_link_count=1;
  const link=first(run(r));
  assert.equal(link.status,'unknown');
  assert.ok(link.issues.includes('self_link_without_distinct_reciprocal'));
});
test('distinct pins on the same node can be reciprocal',()=>{
  const r=fixture(), g=r.graphs[0], node=g.nodes[0], other=g.nodes[1].pins[0];
  g.nodes=[node]; g.node_slot_count=1;
  node.pins.push(other); node.pin_slot_count=2;
  node.pins[0].links=['/G1.A:In']; node.pins[0].link_identities=[ident(2,5,'In','input')];
  const pins=run(r).graphs[0].nodes[0].pins;
  assert.equal(pins[0].links[0].status,'observed_reciprocal');
  assert.equal(pins[1].links[0].status,'observed_reciprocal');
});
test('single-sided, mismatches and duplicates',()=>{let r=fixture(),q=r.graphs[0].nodes[1].pins[0]; q.links=[];q.link_identities=[];q.raw_link_count=0;assert.equal(first(run(r)).status,'single_sided');r=fixture();q=r.graphs[0].nodes[0].pins[0];q.link_identities[0].direction='output';assert.deepEqual(first(run(r)).issues,['direction_mismatch']);r=fixture();const n=r.graphs[0].nodes[1];n.pins.push(structuredClone(n.pins[0]));n.pin_slot_count++;assert.equal(first(run(r)).status,'ambiguous_pin');});
test('cross-graph raw path cannot bind same-identity decoy',()=>{const r=fixture(),g=r.graphs[0];g.nodes[0].pins[0].links[0]='/G2.Real:In';const real=structuredClone(g.nodes[1]);real.path='/G2.Real';real.pins[0].links=[];real.pins[0].link_identities=[];real.pins[0].raw_link_count=0;r.graphs.push({path:'/G2',guid:id(6),nodes:[real],node_slot_count:1,null_node_count:0});assert.equal(first(run(r)).status,'unknown');g.nodes[1].pins[0].links=[];g.nodes[1].pins[0].link_identities=[];g.nodes[1].pins[0].raw_link_count=0;real.pins[0].links=['/G1.A:Out'];real.pins[0].link_identities=[ident(2,3,'Out','output')];real.pins[0].raw_link_count=1;assert.equal(first(run(r)).status,'unknown');});
test('missing facts, slots, incomplete, and output budget do not yield negatives',()=>{let r=fixture(),g=r.graphs[0];g.null_node_count++;g.node_slot_count++;assert.equal(first(run(r)).status,'unknown');assert.ok(run(r).reasons.includes('missing_node_slot'));r=fixture();r.complete_for_scope=false;assert.equal(first(run(r)).status,'unknown');r=fixture();assert.equal(first(run(r,{maxLinks:1})).status,'unknown');r=fixture();const n=r.graphs[0].nodes[1];n.null_pin_count++;n.pin_slot_count++;assert.equal(first(run(r)).status,'unknown');});
test('foreign pin owners never produce reciprocal or single-sided conclusions',()=>{for(const index of [0,1]){const r=fixture();r.graphs[0].nodes[index].pins[0].owner_is_node=false;const out=run(r);assert.equal(first(out).status,'unknown');assert.equal(out.complete,false);}const r=fixture(),q=r.graphs[0].nodes[1].pins[0];q.owner_is_node=false;q.links=[];q.link_identities=[];q.raw_link_count=0;assert.equal(first(run(r)).status,'unknown');});
test('trashed pins or absent raw facts cannot establish links',()=>{for(const index of [0,1]){const r=fixture();r.graphs[0].nodes[index].pins[0].is_trashed=true;assert.equal(first(run(r)).status,'unknown');}const r=fixture();r.capabilities=r.capabilities.filter(x=>x!==PS);for(const n of r.graphs[0].nodes){delete n.pin_slot_count;delete n.null_pin_count;for(const p of n.pins)for(const k of ['is_trashed','owner_is_node','default_text_is_empty','default_object_is_null','raw_link_count'])delete p[k];}assert.equal(first(run(r)).status,'unknown');assert.ok(run(r).reasons.includes('missing_pin_raw_facts_capability'));});
test('invalid source identity is unknown and missing pin needs full output coverage',()=>{let r=fixture();r.graphs[0].nodes[0].pins[0].id='bad';let out=run(r);assert.equal(first(out).status,'unknown');assert.ok(out.reasons.includes('missing_pin_identity'));r=fixture();r.graphs[0].nodes[0].pins[0].link_identities[0].pin_id=id(9);assert.equal(first(run(r)).status,'missing_pin');for(const opt of [{maxGraphs:0},{maxNodes:1},{maxPins:1},{maxLinks:1}]){out=run(r,opt);if(out.emitted_links)assert.equal(first(out).status,'unknown');}});
test('single-sided requires consistent target raw and identity evidence',()=>{let r=fixture(),q=r.graphs[0].nodes[1].pins[0];q.link_identities[0]=ident(8,9,'Out','output');assert.equal(first(run(r)).status,'unknown');r=fixture();q=r.graphs[0].nodes[1].pins[0];q.link_identities[0]=ident(8,9,'Else','input');q.links[0]='/G1.Unknown:Else';assert.equal(first(run(r)).status,'unknown');r=fixture();q=r.graphs[0].nodes[1].pins[0];q.links=[];q.link_identities=[];q.raw_link_count=0;assert.equal(first(run(r)).status,'single_sided');});
test('reciprocal counting respects raw path and rejects contradictory peers',()=>{let r=fixture(),g=r.graphs[0],q=g.nodes[1].pins[0];const other=structuredClone(g.nodes[0]);other.path='/G2.Other';r.graphs.push({path:'/G2',guid:id(6),node_slot_count:1,null_node_count:0,nodes:[other]});q.links.push('/G2.Other:Out');q.link_identities.push(ident(2,3,'Out','output'));q.raw_link_count++;let result=run(r);assert.equal(first(result).status,'observed_reciprocal');assert.notEqual(result.graphs[0].nodes[1].pins[0].links[0].issues.includes('duplicate_link_identity'),true);assert.notEqual(result.graphs[0].nodes[1].pins[0].links[1].issues.includes('duplicate_link_identity'),true);q.links[1]='/G1.A:Out';result=run(r);assert.ok(result.graphs[0].nodes[1].pins[0].links[0].issues.includes('duplicate_link_identity'));assert.equal(result.graphs[0].nodes[1].pins[0].links[0].status,'unknown');r=fixture();q=r.graphs[0].nodes[1].pins[0];q.links.push('/G1.A:Out');q.link_identities.push(ident(8,9,'Out','output'));q.raw_link_count++;assert.equal(first(run(r)).status,'unknown');});
test('duplicate links to another target make backlinks uncertain',()=>{
  const r=fixture(), g=r.graphs[0], b=g.nodes[1].pins[0];
  const c=structuredClone(g.nodes[0]);
  c.guid=id(7); c.path='/G1.C'; c.pins[0].id=id(8);
  g.nodes.push(c); g.node_slot_count++;
  b.links.push('/G1.C:Out','/G1.C:Out');
  b.link_identities.push(ident(7,8,'Out','output'),ident(7,8,'Out','output'));
  b.raw_link_count=3;
  assert.equal(first(run(r)).status,'unknown');
  b.links.shift(); b.link_identities.shift(); b.raw_link_count--;
  assert.equal(first(run(r)).status,'unknown');
});
test('slot counts are independent capability-gated raw observations',()=>{
  for(const ns of [false,true]) for(const ps of [false,true]) {
    const r=fixture(),g=r.graphs[0],n=g.nodes[0];
    g.node_slot_count++;g.null_node_count++;n.pin_slot_count++;n.null_pin_count++;
    if(!ns){r.capabilities=r.capabilities.filter(x=>x!==NS);delete g.node_slot_count;delete g.null_node_count;}
    if(!ps){r.capabilities=r.capabilities.filter(x=>x!==PS);for(const node of g.nodes){delete node.pin_slot_count;delete node.null_pin_count;for(const p of node.pins)for(const k of ['is_trashed','owner_is_node','default_text_is_empty','default_object_is_null','raw_link_count'])delete p[k];}}
    const out=run(r), graph=out.graphs[0], node=graph.nodes[0];
    assert.equal(graph.node_slot_count,ns?3:null);assert.equal(graph.null_node_count,ns?1:null);
    assert.equal(node.pin_slot_count,ps?2:null);assert.equal(node.null_pin_count,ps?1:null);
    if(ps)assert.equal(graph.nodes[1].null_pin_count,0);
  }
  const empty=fixture();empty.graphs[0].nodes=[];empty.graphs[0].node_slot_count=0;
  const graph=run(empty).graphs[0];assert.equal(graph.node_slot_count,0);assert.equal(graph.null_node_count,0);
  const emptyPins=fixture();emptyPins.graphs[0].nodes[0].pins=[];emptyPins.graphs[0].nodes[0].pin_slot_count=0;
  assert.equal(run(emptyPins).graphs[0].nodes[0].pin_slot_count,0);
});
test('incomplete full receipt retains raw slot counts without asserting links',()=>{
  const r=fixture(); r.complete_for_scope=false;
  const out=run(r), graph=out.graphs[0], node=graph.nodes[0];
  assert.equal(out.complete,false); assert.ok(out.reasons.includes('incomplete'));
  assert.equal(graph.node_slot_count,2); assert.equal(graph.null_node_count,0);
  assert.equal(node.pin_slot_count,1); assert.equal(node.null_pin_count,0);
  assert.equal(first(out).status,'unknown');
  r.graphs[0].node_slot_count++; r.graphs[0].null_node_count++;
  r.graphs[0].nodes[0].pin_slot_count++; r.graphs[0].nodes[0].null_pin_count++;
  const partial=run(r), g=partial.graphs[0];
  assert.equal(partial.complete,false); assert.ok(partial.reasons.includes('incomplete'));
  assert.equal(g.node_slot_count,3); assert.equal(g.null_node_count,1);
  assert.equal(g.nodes[0].pin_slot_count,2); assert.equal(g.nodes[0].null_pin_count,1);
  assert.equal(first(partial).status,'unknown');
});
test('budget truncation preserves emitted container raw slot totals',()=>{
  const r=fixture();r.graphs[0].node_slot_count++;r.graphs[0].null_node_count++;r.graphs[0].nodes[0].pin_slot_count++;r.graphs[0].nodes[0].null_pin_count++;
  for(const limits of [{maxNodes:0},{maxNodes:1},{maxPins:0},{maxLinks:0}]){
    const out=run(r,limits),g=out.graphs[0];assert.equal(g.node_slot_count,3);assert.equal(g.null_node_count,1);
    if(g.nodes.length){assert.equal(g.nodes[0].pin_slot_count,2);assert.equal(g.nodes[0].null_pin_count,1);assert.ok(g.nodes[0].issues.includes('missing_pin_slot'));}
    assert.ok(g.issues.includes('missing_node_slot'));
  }
});
test('input and all output budgets plus protocol validation',()=>{const r=fixture(),bytes=Buffer.byteLength(JSON.stringify(r));assert.throws(()=>run(r,{maxInputBytes:bytes-1}),RangeError);assert.equal(run(r,{maxInputBytes:bytes}).input_bytes,bytes);for(const [opt,reason] of [['maxGraphs','budget_graphs'],['maxNodes','budget_nodes'],['maxPins','budget_pins'],['maxLinks','budget_links']])assert.ok(run(r,{[opt]:0}).reasons.includes(reason));for(const opt of [{build:'old'},{session:'bad'},{maxPins:-1},{receipt:'{'},{receipt:{}}])assert.throws(()=>run(r,opt));assert.throws(()=>run({...r,schema:'bad'}));});

test('high fan-in reciprocals and a contradictory backlink stay conservative',()=>{
  const r=fixture(), g=r.graphs[0], dest=g.nodes[1], q=dest.pins[0];
  const hex=n=>n.toString(16).padStart(32,'0');
  g.nodes=[dest]; q.links=[]; q.link_identities=[];
  for(let i=0;i<400;i++){
    const node=structuredClone(fixture().graphs[0].nodes[0]);
    node.guid=hex(i+100); node.path=`/G1.N${i}`;
    node.pins[0].id=hex(i+1000);
    g.nodes.push(node);
    q.links.push(`${node.path}:Out`);
    q.link_identities.push({node_guid:node.guid,pin_id:node.pins[0].id,pin_name:'Out',direction:'output'});
  }
  q.raw_link_count=q.links.length; g.node_slot_count=g.nodes.length;
  const opts={maxInputBytes:10000000,maxNodes:1000,maxPins:1000,maxLinks:1000};
  let out=run(r,opts);
  assert.equal(out.complete,true);
  assert.equal(out.emitted_links,800);
  assert.ok(out.graphs[0].nodes.every(n=>n.pins[0].links.every(l=>l.status==='observed_reciprocal')));
  q.links[250]='/G1.Unknown:Out';
  out=run(r,opts);
  for(const n of out.graphs[0].nodes.slice(1)) assert.deepEqual(n.pins[0].links[0].issues,['target_link_identity_or_path_unknown']);
});

test('duplicate keys keep raw paths and corrupt slots distinct',()=>{
  let r=fixture(), p=r.graphs[0].nodes[0].pins[0];
  p.links.push('/Other:In'); p.link_identities.push(structuredClone(p.link_identities[0])); p.raw_link_count++;
  let links=run(r).graphs[0].nodes[0].pins[0].links;
  assert.equal(links[0].status,'observed_reciprocal');
  assert.deepEqual(links[1].issues,['target_path_mismatch_or_ambiguous']);
  p.links[1]=p.links[0]; links=run(r).graphs[0].nodes[0].pins[0].links;
  assert.ok(links.every(l=>l.issues.includes('duplicate_link_identity')));
  r=fixture(); p=r.graphs[0].nodes[0].pins[0];
  p.links=[null,null]; p.link_identities=[structuredClone(p.link_identities[0]),null]; p.raw_link_count=2;
  links=run(r).graphs[0].nodes[0].pins[0].links;
  assert.deepEqual(links.map(l=>l.issues),[['missing_link_identity'],['missing_link_identity']]);
  r=fixture(); const dest=r.graphs[0].nodes[1];
  dest.pins[0].id='a'.repeat(32); r.graphs[0].nodes[0].pins[0].link_identities[0].pin_id='a'.repeat(32);
  dest.pins.push({...structuredClone(dest.pins[0]),id:'A'.repeat(32)}); dest.pin_slot_count++;
  assert.equal(first(run(r)).status,'ambiguous_pin');
});

test('missing raw slots do not count as explicit null duplicate slots',()=>{
  const r=fixture(); r.capabilities=r.capabilities.filter(x=>x!==PS);
  for(const n of r.graphs[0].nodes){delete n.pin_slot_count;delete n.null_pin_count;for(const p of n.pins)for(const k of ['is_trashed','owner_is_node','default_text_is_empty','default_object_is_null','raw_link_count'])delete p[k];}
  const p=r.graphs[0].nodes[0].pins[0];
  p.links=[null]; p.link_identities.push(structuredClone(p.link_identities[0]));
  let links=run(r).graphs[0].nodes[0].pins[0].links;
  assert.deepEqual(links.map(l=>l.issues),[['missing_link_identity','source_identity_or_slots_uncertain'],['missing_link_identity','source_identity_or_slots_uncertain']]);
  p.links.push(null); links=run(r).graphs[0].nodes[0].pins[0].links;
  assert.ok(links.every(l=>l.issues.includes('duplicate_link_identity')));
});
