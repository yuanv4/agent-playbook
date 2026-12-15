// Offline workflow records. These helpers never authorize, acquire, compile, or execute a query.
const categories = Object.freeze({
  invalid_parameters: ['parameters', 'correct_parameters', false],
  budget_exhausted: ['budget', 'recover_bounded_output', false],
  recipe_available: ['existing_recipe', 'reuse_recipe', false],
  query_required: ['new_query', 'add_minimal_query_recipe', true],
  infrastructure_required: ['infrastructure', 'extend_infrastructure', true],
  disabled: ['disabled', 'return_disabled', false],
});
const states = new Set(['observed', 'missing', 'not_selected', 'not_acquired', 'not_applicable', 'unsupported', 'disabled', 'ambiguous', 'budget_exhausted']);
function invalid(field) { throw new TypeError(`Invalid query gap ${field}`); }
function object(value, field) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(field);
}
function text(value, field) { if (typeof value !== 'string' || !value.trim()) invalid(field); }
function list(value, field) { if (!Array.isArray(value)) invalid(field); }
function copy(value) {
  function check(item) {
    if (item === null || typeof item === 'string' || typeof item === 'boolean') return;
    if (typeof item === 'number' && Number.isFinite(item)) return;
    if (Array.isArray(item)) { for (const child of item) check(child); return; }
    if (item && typeof item === 'object' && Object.getPrototypeOf(item) === Object.prototype) {
      for (const child of Object.values(item)) check(child);
      return;
    }
    invalid('JSON value');
  }
  try { check(value); return structuredClone(value); } catch (error) {
    if (error instanceof TypeError) throw error;
    invalid('JSON value');
  }
}
function checkpointRecord(input) {
  object(input, 'checkpoint');
  for (const field of ['task', 'checkpoint', 'question']) text(input[field], field);
  list(input.missing_facts, 'missing_facts');
  const ids = new Set();
  for (const fact of input.missing_facts) {
    object(fact, 'missing fact'); text(fact.id, 'fact id'); text(fact.question, 'fact question');
    if (ids.has(fact.id)) invalid('duplicate fact id');
    ids.add(fact.id);
  }
  if (!Object.hasOwn(input, 'source')) invalid('source');
  if (input.source !== null) object(input.source, 'source');
  list(input.allowed_io, 'allowed_io');
  for (const permission of input.allowed_io) text(permission, 'allowed_io item');
  return copy(input);
}
export function createGapCheckpoint(input) {
  return checkpointRecord(input);
}
export function classifyQueryGap(checkpoint, assessment) {
  const saved = checkpointRecord(checkpoint);
  object(assessment, 'assessment'); object(assessment.diagnostic, 'diagnostic');
  object(assessment.catalog, 'catalog');
  text(assessment.diagnostic.pointer, 'diagnostic pointer');
  text(assessment.catalog.pointer, 'catalog pointer');
  const branch = categories[assessment.diagnostic.kind];
  if (!branch) invalid('diagnostic kind');
  const [category, action, extension_required] = branch;
  if (category === 'existing_recipe') text(assessment.catalog.recipe, 'catalog recipe');
  return {
    checkpoint: saved,
    category, action, extension_required,
    diagnostic: copy(assessment.diagnostic), catalog: copy(assessment.catalog),
    automatic_retry: false, execute_io: false,
  };
}
export function resumeQueryGap(classification, result) {
  object(classification, 'classification');
  const checkpoint = checkpointRecord(classification.checkpoint);
  const decision = classifyQueryGap(checkpoint, classification);
  if (classification.category !== decision.category) invalid('classification category');
  object(result, 'result'); list(result.facts, 'facts');
  const facts = copy(result.facts), ids = new Set(checkpoint.missing_facts.map(fact => fact.id));
  const supplied = new Set();
  for (const fact of facts) {
    object(fact, 'fact');
    if (!ids.has(fact.id) || supplied.has(fact.id)) invalid('fact id');
    supplied.add(fact.id);
    if (!states.has(fact.state)) invalid('fact state');
    if (!Object.hasOwn(fact, 'source')) invalid('fact source');
    if (fact.source !== null) object(fact.source, 'fact source');
    list(fact.limitations, 'fact limitations');
    if (fact.state === 'observed' && (!Object.hasOwn(fact, 'value') || fact.source === null)) invalid('observed fact evidence');
  }
  const verification = copy(result.verification ?? { status: 'not_run', evidence: [] });
  object(verification, 'verification');
  if (!['passed', 'failed', 'not_run'].includes(verification.status)) invalid('verification status');
  list(verification.evidence, 'verification evidence');
  for (const evidence of verification.evidence) text(evidence, 'verification evidence item');
  if (verification.status === 'passed' && !verification.evidence.length) invalid('verification evidence');
  const remaining_facts = checkpoint.missing_facts.filter(missing => !facts.some(fact => fact.id === missing.id && fact.state === 'observed'));
  const status = decision.category === 'disabled' ? 'disabled'
    : decision.extension_required && verification.status !== 'passed' ? 'awaiting_extension_verification'
    : remaining_facts.length ? 'awaiting_facts' : 'ready_to_continue';
  return {
    ...checkpoint,
    classification: decision,
    verification, facts, remaining_facts, status,
    next_action: ({
      ready_to_continue: 'resume_original_task',
      awaiting_facts: 'acquire_missing_facts',
      awaiting_extension_verification: 'verify_extension',
      disabled: 'return_disabled',
    })[status],
    business_complete: false, automatic_retry: false, execute_io: false,
  };
}
