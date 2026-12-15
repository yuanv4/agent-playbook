import { isDeepStrictEqual } from 'node:util';
import { materialScalarObservation } from './material-batch.mjs';
const same=(a,b)=>isDeepStrictEqual(JSON.parse(JSON.stringify(a)),JSON.parse(JSON.stringify(b)));
function fail() { throw new Error('material receipt invalid; inspect before further action'); }
const identityMatches=(value,expected)=>materialScalarObservation(value) && ['kind','name','association','index'].every(k=>value[k]===expected[k]);
function finalExpected(index, request, items) {
  const after=items[index].value_after; if (!after || after.kind!=='static_switch') return after;
  const wanted=structuredClone(after);
  for (let j=index+1;j<items.length;j++) {
    const op=request.batch.operations[j], item=items[j];
    if (item.status!=='ok' || op.expected.kind!=='static_switch' || op.expected.name.toLowerCase()===wanted.name.toLowerCase()) continue;
    const level=item.value_after.levels[0], entry={name:op.expected.name,association:2,index:-1,guid:level.guid,override:level.local,value:level.value};
    const existing=wanted.preserved_switches.findIndex(v=>v.name.toLowerCase()===entry.name.toLowerCase() && v.association===entry.association && v.index===entry.index);
    if (existing<0) wanted.preserved_switches.push(entry); else wanted.preserved_switches[existing]=entry;
  }
  return wanted;
}
export function assertMaterialReceipt(value, request) {
  if (typeof value.target_was_resident!=='boolean' || typeof value.target_load_attempted!=='boolean' || typeof value.target_loaded_by_request!=='boolean' || (value.target_was_resident && value.target_load_attempted) || (value.target_loaded_by_request && !value.target_load_attempted) || value.load_may_modify_other_assets!==(value.target_load_attempted || value.dependency_load_attempted===true) || value.dependency_load_possible!==(value.target_load_attempted || value.dependency_load_attempted===true) || value.postload_may_run!==(value.target_load_attempted || value.dependency_load_attempted===true) || value.saved!==false) fail();
  if (request.operation==='read_material_structure') { if (value.status==='ok' && (typeof value.dirty!=='boolean' || !materialScalarObservation(value.parameter) || value.parameter.name!==request.name || value.parameter.kind!==request.kind || value.parameter.association!==request.association || value.parameter.index!==request.index || value.asset!==request.asset+'.'+request.asset.split('/').at(-1))) fail(); return; }
  if (value.asset!==request.asset+'.'+request.asset.split('/').at(-1)) fail();
  if (!Array.isArray(value.operation_results) || value.operation_results.length!==request.batch.operations.length || typeof value.possibly_modified!=='boolean' || typeof value.callbacks_may_modify_other_state!=='boolean' || !['single_group_not_rollback','no_group_guaranteed'].includes(value.undo)) fail();
  if (typeof value.dependency_load_attempted!=='boolean') fail();
  let stopped=false, wrote=false, loaded=false, changed=value.target_load_attempted;
  for (let i=0;i<value.operation_results.length;i++) { const item=value.operation_results[i], op=request.batch.operations[i]; if (!item || item.op_id!==op.opId || !['ok','failed','not_executed'].includes(item.status) || !['modify_attempted','pre_notification','write_attempted','post_notification'].every(k=>typeof item[k]==='boolean')) fail();
    if (stopped && item.status!=='not_executed') fail(); if (item.status==='failed' || item.status==='not_executed') stopped=true;
    if ('dependency_path' in item) { if (op.expected.kind!=='texture' || item.dependency_path!==op.value || !['dependency_was_resident','dependency_load_attempted','dependency_loaded_by_request'].every(k=>typeof item[k]==='boolean') || item.dependency_was_resident && item.dependency_load_attempted || item.dependency_loaded_by_request && !item.dependency_load_attempted) fail(); loaded ||= item.dependency_load_attempted; } else if (['dependency_was_resident','dependency_load_attempted','dependency_loaded_by_request'].some(k=>k in item) || item.status==='ok' && op.expected.kind==='texture') fail();
    if (item.status==='not_executed' && ('dependency_path' in item || item.modify_attempted || item.pre_notification || item.write_attempted || item.post_notification || 'value_before' in item || 'value_after' in item)) fail();
    if ('value_before' in item && !identityMatches(item.value_before,op.expected) || 'value_after' in item && !identityMatches(item.value_after,op.expected)) fail();
    if (item.status==='ok') { const desired=structuredClone(op.expected); desired.effective=op.value; desired.levels[0]={path:desired.levels[0].path,local:true,value:op.value,guid:desired.levels[0].local ? desired.levels[0].guid : desired.kind==='static_switch' ? desired.resolved_guid : '0'.repeat(32)}; if (desired.kind==='static_switch') desired.effective_guid=desired.levels[0].guid; if (!item.value_before || !same(item.value_before,op.expected) || !item.value_after || !same(item.value_after,desired) || !item.modify_attempted || !item.pre_notification || !item.write_attempted || !item.post_notification) fail(); }
    wrote ||= item.write_attempted; changed ||= item.dependency_load_attempted===true || item.modify_attempted || item.pre_notification || item.write_attempted || item.post_notification;
  }
  const final=value.finalization; if (!final || !['not_started','completed','transaction_changed','observation_changed'].includes(final.status) || !Array.isArray(final.values)) fail();
  const last=new Map(); for (let i=0;i<request.batch.operations.length;i++) { const op=request.batch.operations[i], item=value.operation_results[i]; if (item.write_attempted) last.set(JSON.stringify([op.expected.kind,op.expected.name.toLowerCase(),op.expected.association,op.expected.index]),i); }
  const indices=[...last.values()].sort((a,b)=>a-b); let mismatch=false;
  if (final.status==='completed' || final.status==='observation_changed') { if (final.values.length!==indices.length) fail(); for (let n=0;n<indices.length;n++) { const i=indices[n], entry=final.values[n], item=value.operation_results[i]; if (!entry || entry.op_id!==item.op_id || Object.keys(entry).some(k=>!['op_id','value'].includes(k)) || 'value' in entry && !identityMatches(entry.value,request.batch.operations[i].expected)) fail(); const wanted=finalExpected(i,request,value.operation_results); if (!('value' in entry) || !wanted || !same(entry.value,wanted)) mismatch=true; } if ((final.status==='observation_changed')!==mismatch) fail(); } else if (final.values.length || final.status==='not_started' && wrote) fail();
  if (value.dependency_load_attempted!==loaded || (value.status==='ok')!==(!stopped && final.status==='completed') || value.possibly_modified!==changed || value.callbacks_may_modify_other_state!==changed || (value.undo==='single_group_not_rollback' && (!wrote || final.status==='transaction_changed' || final.status==='not_started'))) fail();
}
