### Design

Choose the phase at entry. Feature runs Proposal before its existing implementation step and Acceptance during verification. For a direct design request, run Proposal, then either deliver the design or run Implementation and Acceptance if implementation was requested.

**Proposal.** Reuse a relevant existing design brief when it meets the request. Otherwise delegate a proposal with `pstack_spawn` using `role: design`. Give the agent product context, acceptance needs, and an explicit write scope for design artifacts or prototypes. Keep structural architecture with `architect`. Return the design artifacts and acceptance criteria to the caller.

**Implementation.** For a direct request that includes implementation, pass the design artifacts and acceptance criteria to one `feature, refactoring` implementation owner with an explicit production write scope. Feature already has an implementation owner and must not run this phase.

**Acceptance.** Delegate design acceptance to a fresh `design` agent. Give it the artifacts and real screenshots, live interaction, or recordings appropriate to the changes. Report missing evidence as INCONCLUSIVE with the exact missing check. Return substantiated findings to the implementation owner for correction. Engineering verification uses the existing verification route.

The design delegate owns design artifacts and scoped prototypes. The implementation owner owns production code. Do not invoke this Design playbook recursively from a delegate.
