import { createHash } from 'node:crypto'

const SOURCE_LINES = [
  ["recall-history-location","recall/SKILL.md","Transcripts live at `~/.cursor/projects/<slug>/agent-transcripts/<uuid>/<uuid>.jsonl`, where `<slug>` is the workspace path with the leading slash dropped and each \"/\" turned into \"-\" (so `/Users/you/proj` becomes `Users-you-proj`). Every line is one chat message.","Use `session_search` to find prior sessions in the active workspace, then `session_event_search`, `session_event_read`, `session_trace`, or `session_event_trace` to inspect relevant events and lineage. Do not search another workspace without authorization."],
  ["recall-history-order","recall/SKILL.md","Tell every subagent to order candidates by real modification time (`ls -t`) and never by UUID name, grep the topic first and then read only the matching chats and only their relevant regions","Tell every subagent to use time filters to order candidates by actual time, search the topic first with `session_search` and then read only matching events with `session_event_search` and `session_event_read`"],
  ["automate-history-location","automate-me/SKILL.md","Locate the active workspace's transcripts before fanning out. The system prompt names the workspace's `agent-transcripts/` directory. Use only that path. Don't glob across `~/.cursor/projects/*/`. That crosses workspace boundaries and reads private chats from unrelated projects.","Search only the active workspace with `session_search`. Use `session_event_search` and `session_event_read` for relevant evidence. Do not access unrelated workspaces."],
  ["automate-history-search","automate-me/SKILL.md","reads transcripts from the workspace-scoped path the parent provides","searches the active workspace with `session_search` and reads relevant events with `session_event_search` and `session_event_read`"],
  ["work-log-history","show-me-your-work/SKILL.md","Read this run's transcript under the active workspace's `agent-transcripts/` directory (the system prompt names the path). Don't glob across `~/.cursor/projects/*/`. That reads unrelated private chats.","Read this run's events with `session_event_search` and `session_event_read` in the active workspace."],
  ["eval-candidate-history","poteto-mode/playbooks/eval.md","**Verify the chain from transcripts, not self-report.** Read each candidate's local transcript under the active workspace's `agent-transcripts/` directory (the system prompt names this path). Do not glob across `~/.cursor/projects/*/`. That crosses workspace boundaries and reads private chats from unrelated projects.","**Verify the chain from events, not self-report.** Use `session_trace` to identify each candidate session, then `session_event_search` and `session_event_read` to inspect its events within the active workspace."],
  ["pickup-history-location","poteto-mode/playbooks/session-pickup.md","A local transcript under the active workspace's `agent-transcripts/` directory (the system prompt names the path. Do not glob across `~/.cursor/projects/*/`, that crosses workspace boundaries and reads private chats from unrelated projects), a cloud-agent URL, or a pushed branch.","Search the active workspace with `session_search`, inspect events with `session_event_search` and `session_event_read`, and use `session_trace` or `session_event_trace` for lineage. A cloud-agent URL or a pushed branch can also provide evidence."],
  ["arena-temp-location","arena/SKILL.md","`/tmp/arena-<slug>/candidate-<n>/`","a unique directory under the OS-provided temporary directory"],
  ["pause-temp-location","poteto-mode/playbooks/pause-safely.md","write it to a file like `/tmp/<slug>-resume.md`","write it to a unique file in the OS-provided temporary directory"],
  ["verification-temp-location","create-verification-skill/references/feature-map-example/README.md","- Set `NOTES_DATA_DIR=/tmp/notes-verify-$RUN_ID` so concurrent runs do not share state.","- Set `NOTES_DATA_DIR` to a unique directory under the OS-provided temporary directory so concurrent runs do not share state."],
]

const REWRITES = [
  // Paths.
  [/~\/\.cursor\/rules\/pstack-models\.mdc/g, '$DSH_HOME/pstack-dsh.json'],
  [/~\/\.cursor\/skills\//g, '~/.dsh/skills/'],
  [/\.cursor\/skills\//g, '<workspace>/skills/'],
  [/`\.cursor\/worktrees\/[^`]*`/g, '`a sibling path`'],
  [/`?~\/\.cursor\/plugins\/`?/g, '`~/.dsh/skills/`'],
  // Subagent fields.
  [/subagent_type: "general-purpose"/g, 'agent_type: poteto-agent'],
  [/subagent_type: generalPurpose/g, 'agent_type: poteto-agent'],
  [/subagent_type: "([a-z0-9-]+)"/g, 'agent_type: $1'],
  [/subagent_type: ([a-z0-9-]+)/g, 'agent_type: $1'],
  [/^model: .*\n/m, ''],
  [/^is_background: true\n/m, ''],
  // Tools.
  [/`Task`/g, '`pstack_spawn`'],
  [/\bTask spawns?\b/g, '`pstack_spawn`'],
  [/\bTask subagents?\b/g, '`pstack_spawn` child'],
  [/\bTask calls?\b/g, '`pstack_spawn` call'],
  [/\bTask tool\b/g, '`pstack_spawn`'],
  [/\bAskQuestion\b/g, '`ask_user_question`'],
  [/\bTodoWrite\b/g, '`todo_write`'],
  [/\bGrep\b/g, '`grep`'],
  [/\bGlob\b/g, '`glob`'],
  [/\bBash\b/g, '`pwsh`'],
  [/\bthe `Skill` tool\b/g, 'the `skill` tool'],
  [/\bcreate-skill\b/g, 'the skill-authoring flow'],
  [/`plugins\/cache\/`/g, 'an installed plugin package'],
]

/** Short prose fixes that a word swap cannot express. */
const LITERALS = [
  ['using your configured feature model (default `claude-opus-5-5-xhigh-fast`)', 'using the `feature, refactoring` role from `$DSH_HOME/pstack-dsh.json`'],
  ['using your configured refactoring model (default `claude-opus-5-5-xhigh-fast`)', 'using the `feature, refactoring` role from `$DSH_HOME/pstack-dsh.json`'],
  ['using your configured bug-fix model (default `claude-opus-5-5-xhigh-fast`)', 'using the `bug-fix` role from `$DSH_HOME/pstack-dsh.json`'],
  ['using your configured perf-issue model (default `claude-opus-5-5-xhigh-fast`)', 'using the `perf-issue` role from `$DSH_HOME/pstack-dsh.json`'],
  ['using your configured hillclimb model (default `claude-opus-5-5-xhigh-fast`)', 'using the `hillclimb` role from `$DSH_HOME/pstack-dsh.json`'],
  ["Pick each subagent's reasoning level for the job, per the Subagents section.", "Pick each subagent's reasoning effort for the job, per the Subagents section. Use a supported per-call effort when needed."],
  ['one readonly judge', 'one read-only judge'],
  [' and `readonly: true`', ' with a brief that forbids edits'],
  ['agent mode (readonly strips MCP), ', 'a brief that forbids edits when the job must not write, '],
  ['`/deslop` from `cursor-team-kit` over the diff before commit.', '**unslop** over the diff before commit.'],
  ['the slop-strip (the `deslop` skill from the `cursor-team-kit` plugin (`/deslop`))', 'the slop-strip (**unslop**)'],
  ['- `/deslop`, `control-cli`, and `control-ui` ship in the `cursor-team-kit` plugin.', '- Slop-stripping and UI/CLI control come from a Cursor plugin DSH does not ship; use **unslop**, and drive the surface yourself.'],
  ['`control-ui` or `control-cli` from `cursor-team-kit`', 'drive the real surface yourself'],
  ['set their own `subagent_type`', 'set their own `role` and `agent_type`'],
  ['**Use `agent_type: poteto-agent` for any subagent you spawn directly inside a playbook step.**', '**Use `agent_type: poteto-agent` as the default task profile.** Honor an explicit `agent_type` from a task trigger or workflow skill. Select the model `role` independently.'],
  ['`generalPurpose`', '`poteto-agent`'],
  ['`agent_type: comment-sicko`', '`agent_type: comment-sicko` and `role: judgment and prose`'],
  ['child with `agent_type: poteto-agent`', 'child with `agent_type: poteto-agent` and `role: judgment and prose`'],
  ['spawn it with `agent_type: poteto-agent`', 'spawn it with `agent_type: poteto-agent` and the model `role` suited to the task'],
  [', `environment: "cloud"`', ''],
  ['Use `environment: "local"` only when the worker needs its own tree.', 'The parent creates a worktree when workers must not share a tree.'],
  [' An agent that only dispatches, polls, or packs results runs on `claude-opus-5-5-medium-fast`.', ' An agent that only dispatches, polls, or packs results keeps the parent route.'],
  ["Don't glob across `~/.cursor/projects/*/`.", "Don't glob across other workspaces' session folders."],
  [
    'pstack is built for Cursor, and it also installs in Claude Code with `/plugin marketplace add cursor/plugins`, then `/plugin install pstack@cursor-plugins`. There, each command takes a `pstack:` prefix, such as `/pstack:poteto-mode`. The [Claude Code adapter](../../docs/harness/claude-code.md) maps the Cursor names, and a step that needs a Cursor-only feature, such as Bugbot or Automations, is skipped with a one-line note.',
    'pstack runs here as a DSH plugin: the skills load through the `skill` tool or the `/` menu. [HARNESS.md](../../HARNESS.md) maps the Cursor names, and a step that needs a Cursor-only feature, such as Bugbot or Automations, is skipped with a one-line note.',
  ],
]

/** Whole-line rewrites, where the sentence itself is harness-specific. */
const LINE_RULES = [
  ["arena-runners", "arena/SKILL.md", "3229264c4576c574cbc0bbc6c9c742f02c5b7868d383033e8804b105a36d7ad5",
    /^3\. Pick the runners from the `arena runners` line.*$/m,
    "3. Pick the runners from the `arena runners` line in `$DSH_HOME/pstack-dsh.json`. Use `route_index` for each mapped seat. A missing line inherits this conversation; spawn at least two independent candidates. If a mapped route is unavailable or launch is rejected, use the nearest authorized catalog route of the same family or drop the seat and say so. Keep at least two runners or report the gap. Families use prefixes after dropping a leading `cursor-`; the longest match wins: `claude-fable-*`, `claude-*`, and `gemini-*`. Other families use the text before the first hyphen. Spawn more for multiple design directions, and repeat one route for generation-bound work. Pick each subagent's reasoning effort for the job, per the Subagents section, using catalog-supported overrides when needed.",
    [/^3\. Pick the runners from the `arena runners` line.*$/m, "f8646ed85c8a159678221a48aa4ada79960c948d461fe74a49ab32c2f67d5a26"]],
  ["arena-judge", "arena/SKILL.md", "74ac901335af8a7e5f64f21c5084c2a2d7da5efb43d956dcd22192abd4919966",
    /^After all Phase B candidates complete, spawn one read-only judge.*$/m,
    "After all Phase B candidates complete, spawn one read-only judge from the `arena cross-judge pool` line in `$DSH_HOME/pstack-dsh.json`. The judge is never from the parent's vendor when the vendor is known. Fable is a separate family but counts as Claude for vendor selection. A provider adapter id is not necessarily the model vendor; establish vendor from reliable model information, not the provider string. Use the first known other-vendor mapped route with its `route_index`. If the parent vendor is unknown, use the first known explicit mapped route and disclose that the vendor check did not run. An inherited route is not a cross-vendor check. If no explicit suitable route exists, skip the judge and say why. Catalog listing does not guarantee authorization. If launch rejects a route, try an authorized catalog-listed route of the same family and suitable vendor, then the next suitable entry, or skip the judge and disclose why. While you read in Phase D, the judge scores each candidate by path label on each rubric criterion and recommends a base.",
    [/^After all Phase B candidates complete, spawn one readonly judge.*$/m, "e0065a2510cb09f33599ec73e68c9a8d797d5a1a6aa9f43ae93bfbff446256a0"]],
  ["swarm-worker-route", "swarm/SKILL.md", "cfce1833a56ccc23e0c13e8a344029957374c8c817b0ddb33d0efa540ce1ea3f",
    /^3\. Pick the worker model from the `swarm workers` line.*$/m,
    "3. Pick the worker route from the `swarm workers` line in `$DSH_HOME/pstack-dsh.json`. A role with no routes inherits this conversation. Use `route_index` for mapped seats. If a route is unavailable or launch is rejected, choose the closest authorized catalog-listed route of the same family or report the gap. For a model race, name each arm's route up front. Pick each subagent's reasoning effort for the job, per the Subagents section, using catalog-supported overrides when needed.",
    [/^3\. Pick the worker model from the `swarm workers` line.*$/m, "38caa6e05f80f50985f1372af2f415ac3d35b57b7eec73708df563056528cf65"]],
  ["swarm-worker-launch", "swarm/SKILL.md", "3019d3b84207fda35d5a62f0aff5a85e632d9357b62dba488161b7e16adf29f8",
    /^Spawn all N workers in one message with `agent_type: poteto-agent`.*$/m,
    'Spawn all N workers in one message with `agent_type: poteto-agent`, `role: swarm workers`, and `run_in_background: true`. Use the selected route from step 3. The parent prepares separate worktrees when isolation is needed and passes each path in the brief.',
    [/^Spawn all N workers in one message with `subagent_type: generalPurpose`.*$/m, "9799476dbb2c7a1e03e808ec0ceea4b1771d806cf137c6d07be1693eb61168af"]],
  ["swarm-branch", "swarm/SKILL.md", "98b9f25736b88a9fb76b01acda66c4d3408294f37b08ccef2c916f07e95c6624",
    /^When a worker must start from a non-default pushed branch, pass `cloud_base_branch`\.$/m,
    'When a worker must start from a non-default branch, the parent prepares a worktree at that branch and passes its path in the brief.',
  ],
  ["poteto-model-routing", "poteto-mode/SKILL.md", "94791d41891a8a0172b24c280434ea776933d7d5684f65ebdecbc35025b1babc",
    /^\*\*Defaults for every `pstack_spawn` call\.\*\*[\s\S]*?Say so\.$/m,
    "**Defaults for every `pstack_spawn` call.** `run_in_background: true`, a brief that forbids edits when the job must not write, file pointers rather than inlined context, and one role name per delegate. `/setup-pstack` writes `$DSH_HOME/pstack-dsh.json`, whose ten role lines hold each role's starting route and effort. Each code playbook reads its own line (`feature, refactoring`, `bug-fix`, `perf-issue`, or `hillclimb`), prose and judgment read `judgment and prose`, design reads `design`, and trivial mechanical edits read `swarm workers`. A role with no line inherits this conversation.\n\n**Match the model to the job.** The role line is the starting route, not a fence. Pass `model` or `reasoning_effort` only when the job needs a different route than its line. Raise the effort one step for the hardest or subtlest work, lower it one step for judgment, and two or more steps for routine work, such as read-only tracing, mechanical sweeps, or summarising a known diff. Stay in the role's model family when the catalog offers a family mate, because another family changes the character of the answer, not only its strength. Panel seats keep their listed level, and engineering verification runs on the `swarm workers` route, while design acceptance uses `design`. An unlisted model or an unsupported effort fails the call with the listed choices; read them, take the nearest route that exists, and say what you changed.",
    [/^\*\*Defaults for every `Task` call\.\*\*[\s\S]*?Say so\.$/m, "9cd9cbf07d32cbdd088cd9c77c35322773a23296b329e4115a69eacf9005972a"]],
  ["poteto-unslop", "poteto-mode/SKILL.md", "25d8f8a8669926354c4167c9f30e393861c6536d685c280b7ed0de69ccd6de2d",/^- Before commit → `\/deslop` from the `cursor-team-kit` plugin\./m, '- Before commit → **unslop**.'],

]

const HARNESS = [
      '## Harness',
      '',
      'Read [`../../HARNESS.md`](../../HARNESS.md) before changing a skill or a call site. Three rules matter here.',
      '',
      '- `pstack_spawn` takes `description`, `prompt`, `role`, and optional `agent_type`, `agent_preset`, `run_in_background`, `route_index`, `model`, `provider`, and `reasoning_effort`. The task profile and formal preset are independent of the model role. The role line is the default route; a per-call model or effort adjusts one job.',
      '- Ten roles can hold a mapping, including the local `design` role. Any other role name, including `how-explainer` and `poteto-agent`, runs on this conversation\'s route.',
      '- A step that needs Cursor Automations, Bugbot, a cloud agent, or a plugin-provided tooling skill DSH does not ship gets one line, `Skipped in DSH: <step>. <reason>.`, and the work continues.',
      '',
      'Send a per-call `model` or `reasoning_effort` only to adjust one job\'s route, never to dodge the mapping silently. A call that names an unlisted model or an unsupported effort fails and lists the choices. Never write a rules file under a Cursor or Claude config path.',
].join('\n')

/**
 * Skills the model is told to load by name stay model-invocable here. Upstream
 * marks them user-only, but its prose tells the agent to read them, and DSH's
 * skill tool is the sanctioned way to do that.
 */
const MODEL_INVOCABLE = new Set([
  'unslop', 'typescript-best-practices', 'how', 'why', 'technical-writing', 'no-comments',
  'architect', 'arena', 'swarm', 'interrogate', 'figure-it-out', 'show-me-your-work',
  'benchmark-checklist', 'in-your-own-words', 'ketchup', 'tdd',
])

// Each entry names an upstream file and anchor. A changed anchor must be reviewed.
const LOOP_RULES = [
  ["visual-design-routing", "c62147725b8caf00260c11b2bf11258d6df02fdb92fca7d8e9c29202352607ae", 'poteto-mode/SKILL.md', /^- A fork you could settle by running something/m, '- Visual design, UI/UX, interface redesign, or motion → use `pstack_spawn` with `agent_type: design` and `role: design` for design work. Existing development roles own production code.\n- A fork you could settle by running something'],
  ["autopilot-owner", "d15cb46f64aed7cf38b1e8a1f45e155f08968f43fc8ec2f00007470e217807e8", 'poteto-mode/playbooks/autopilot-full.md', /Each owner is a Cursor cloud agent that builds/g, 'Each owner is a delegated agent with a parent-prepared worktree that builds'],
  ["shipping-owner", "019df2e29c7eeef205b76f63e2600ed2f7758b0e59e103f106a612909e84738b", 'poteto-mode/playbooks/shipping.md', /each a Cursor cloud agent/g, 'each a delegated agent with a parent-prepared worktree'],
  ["autopilot-first-audit", "fcef47991b00f93071ec4ff518d61bd155e3f9b44bc066d2b8dc8ee4d7681258", 'poteto-mode/playbooks/autopilot-full.md', /by the first tick/g, 'by the first audit'],
  ["autopilot-audit-result", "4f0ff135fc10de97fd9887c0c26d157da96f134152cb4db3c5d5ef3a10cb0c7c", 'poteto-mode/playbooks/autopilot-full.md', /A tick that changed something for the operator ends/g, 'An audit that changed something for the operator ends'],
  ["recipe-goal", "a1bd80db6292e2e2cbdc9e99c6417ebb8111c324009059f59753caa222b5ffc4", 'poteto-help/references/recipes.md', /\/loop until done/g, 'continue until done with `create_goal`'],
  ["prompt-goal", "a1e3e5012de9d48bcf167c42c657147ff80d103ba4ce0399610332477a475a99", 'poteto-help/references/prompting.md', /give `\/loop` that predicate/g, 'give `create_goal` that predicate for a finite autonomous objective'],
  ["help-cursor-features", "879e4a02dafd9b4edf3e6feb8e95d373c7def90f4bd93742d4cc661c5f85f05c", 'poteto-help/SKILL.md', /Custom Modes and `\/loop` are Cursor features/g, 'Custom Modes are Cursor features'],
  ["help-goal-capability", "bc578d1831bfce29658e71e60ae80811954da1687fab38e6b8915b200a4a33d8", 'poteto-help/SKILL.md', /`\/loop` and `\/the skill-authoring flow` are Cursor built-ins\./g, '`create_goal` supports finite autonomous objectives, not timed wakeups. Use managed background jobs for watchers. Scheduled tasks require an explicit human schedule request.', [/`\/loop` and `\/create-skill` are Cursor built-ins\./g, "4d336b7546515ef37b0f5ee03d8c377edf74db2f896bf84c2c21a2cf9ab85dce"]],
  ["help-goal-condition", "7e0202605c7d95db4646f38a8fa90853883986a2ea899eda05807506b80199cb", 'poteto-help/SKILL.md', /`\/loop` needs a check that can pass or fail, not a duration\./g, 'An autonomous goal needs a check that can pass or fail, not a duration.'],
  ["bug-fix-goal", "5243d9ad18cf42e4b41787b5a0aa0ec7fd0be4ffa6b2b8ea34f68993e413a9f0", 'poteto-mode/playbooks/bug-fix.md', /Drive a long or stubborn hunt with Cursor's `\/loop` command\./g, 'For a finite long hunt, use `create_goal` with a testable completion condition.'],
  ["visual-parity-goal", "14e94010bfe92eedaed0c6f7e05a81d74b00868e81738fc318e74c409c9e0bd4", 'poteto-mode/playbooks/visual-parity.md', /`\/loop` per component until the diff is zero\./g, 'Repeat each component check until the diff is zero. For a finite autonomous run, use `create_goal` with that completion condition.'],
  ["shipping-job", "5fbecaca632b2d2851ecec1cc14cb1310282f3481fa8758f82fcd5b7883253ba", 'poteto-mode/playbooks/shipping.md', /under `\/loop` until it reports `COMPLETE` at the ceiling/g, 'as a managed background job until it reports `COMPLETE` at the ceiling'],
  ["autonomous-wake", "bea43ccb7fe7b440390ad77fa42d0fd2917dc6ba5984639c4061b23c974d0aca", 'poteto-mode/playbooks/autonomous-run.md', /^2\. Pick the wake mechanism.*$/m, "2. Define a finite autonomous objective and completion checks with `create_goal`. For an event, use a managed watcher or background job and collect its result. A goal does not provide fixed-time wakeups, and a time-based heartbeat is unavailable without a schedule explicitly requested by the human. Report this timing gap and audit progress whenever the session continues. Pick each subagent's reasoning effort for the job, per the Subagents section.", [/^2\. Pick the wake mechanism.*$/m, "0891d66300617d3a6a96616395e018cc3ade8e0c630d5669b9e4548902495bd6"]],
  ["autopilot-audit", "5245ff977f402294db4a538ad281a59072ba3e51d7f4446ae2781d31e969f82f", 'poteto-mode/playbooks/autopilot-full.md', /On the operator's go, arm `\/loop 1h` to audit until no delegated work is left, because long runs drift and agents stall silently\. Each tick/g, "On the operator's go, use `create_goal` for the finite objective of finishing delegated work. It does not provide hourly wakeups. Report that timed audits require an explicit human schedule request. Audit on each continuation until no delegated work is left, because long runs drift and agents stall silently. Each audit"],
  ["help-session-switch", "6a32ce584d6ab3965890692bee321f39e945b1dfe573f3231abb0aa0a41695c1", 'poteto-help/SKILL.md', /and mention once that a Custom Mode keeps it on\./g, 'and mention the **poteto workflow** row in the model menu, which keeps it on for the session.'],
  ["help-install", "5099e560f325c20f29385c2eb608db0df2c03ecf058cd3a71bf079c17fc4c627", 'poteto-help/SKILL.md', /^1\. Install with `\/add-plugin pstack`.*$/m, '1. Install the DSH bundle `github:yuanv4/dsh-pstack` through Plugins.'],
  ["help-setup", "dc1b6fda9d207aecafbbe98e6c0aa7ffc0182f72e9eb9627cb79ac1587a5d2f8", 'poteto-help/SKILL.md', /^2\. Run \[`\/setup-pstack`\].*$/m, '2. Optionally open Plugins → dsh-pstack to choose role routes. Without an overlay, roles inherit the conversation route.'],
  ["help-missing-overlay", "05524f2a02c7008d0bf03b4a6bba23ad12d6d6ca965cfc35d3a0c16b827a9c9a", 'poteto-help/SKILL.md', /^- No `\$DSH_HOME\/pstack-dsh\.json` means.*$/m, '- No `$DSH_HOME/pstack-dsh.json` means every role inherits the conversation route.', [/^- No `~\/\.cursor\/rules\/pstack-models\.mdc` means.*$/m, "5157608c01cece592a16027f112b1784476dbbd0a5e8e1fc1b234c664c9e5f55"]],
  ["help-routing", "4c7ae07b6f2392b7115ba95d7dfa2abd1556890f861ce4bfb8bd9ab9303ff232", 'poteto-help/SKILL.md', /^When the model rule is missing[\s\S]*?Later:.*$/m, 'When role routing matters, point the user to Plugins → dsh-pstack. Without an overlay, every role inherits the conversation route.'],
  ["help-upstream-link", "92f11e8d70a40c501b838fc075afbd0348e3062dcc21618acdc74621cf5b6a5f", 'poteto-help/SKILL.md', /https:\/\/github\.com\/cursor\/plugins\/blob\/main\/pstack\//g, 'https://github.com/yuanv4/dsh-pstack/blob/main/'],
  ["help-install-guidance", "7ef3ed2d9c2e66aa19f8235dd38aa2b55bcfb8f92c5c216bbb53f753d0547edd", 'poteto-help/SKILL.md', /^Installing changes nothing until.*$/m, 'Use the `/` menu or `skill` tool to load skills. The [README](../../README.md) and [HARNESS.md](../../HARNESS.md) describe DSH setup. Offer to word the first prompt per [`references/prompting.md`](references/prompting.md).'],
  ["help-cost", "6073a15e97f2e8e805c9ac40bf303143ac0cebe23fcbd2437aacc9ffe6f6bf2b", 'poteto-help/SKILL.md', /^If cost is the worry,.*$/m, 'If cost is the worry, explain that subagents and review panels use tokens. Use Plugins → dsh-pstack to choose cheaper routes or fewer panel seats. An unmapped role inherits the conversation route.'],
  ["help-cloud-worktrees", "ed3157f4a69860d634849f8a9cf39361349a2c0d3f3c5bd1c09e7473017647de", 'poteto-help/SKILL.md', /^Other tools can read the skills,.*$/m, 'DSH does not have Custom Modes or cloud agent machines. The parent prepares local worktrees when agents need isolation.', [/^Other tools can read the skills,.*$/m, "cb045c5feebf6fb2d243d918d38c16dbcaefec4db14ee0601ab13dffdbdc2350"]],
  ["help-workflow-guidance", "3bc09aeaf72bd86b723bbdc8627501bcef6a50ab342434e69731a20f3df45243", 'poteto-help/SKILL.md', /Whether `\/poteto-mode` stays on depends on how the user starts it:[\s\S]*?Link \[Cursor's skills docs\]\(https:\/\/cursor\.com\/docs\/skills\) when this comes up\./m, 'The session mode is the **poteto workflow** row in the model menu: turn it on to apply the workflow to every step of the session and off to stop it. DSH has no per-message mode.'],
  ["help-cloud-agents", "e610fdf9fc4966383fa5ef65fd983225113efbb69f16b697f08c06b99b08b0fd", 'poteto-help/SKILL.md', /as cloud agents \|/g, 'with delegated agents |'],
  ["help-mode-stopped", "144cddf91e2788ed1871b8ace521d83026f7c01795ea79a7a304ca36260e573b", 'poteto-help/SKILL.md', /^\| The mode stopped applying after a few turns \|.*$/m, '| The mode stopped applying after a few turns | Turn the **poteto workflow** row in the model menu on; it applies to every step of the session. |'],
  ["help-overwritten-work", "76e9aa4ddb65277785a554a0dc9cda5c25509e86b342dd46e1d5b3db2007c07e", 'poteto-help/SKILL.md', /^\| Parallel agents overwrote each other \|.*$/m, '| Parallel agents overwrote each other | The parent prepares a separate local worktree for each isolated agent and passes its path in the brief. |'],
  ["help-model-choice", "6942bacb88072d04317e0b7cb4988e6af6da2f3f0231615eb5484a6c0598c4e9", 'poteto-help/SKILL.md', /^\| A new model choice had no effect \|.*$/m, '| A new model choice had no effect | Check the saved role route in Plugins → dsh-pstack and the current session route. |'],
  ["help-skill-loading", "e515f9426ffb4a7c3b0713e9a7ef814c154d17902a353cc3db0f1fe902b61def", 'poteto-help/SKILL.md', /^\| A skill didn't load on its own \|.*$/m, '| A skill didn\'t load on its own | Invoke it from the slash menu or load it with the `skill` tool. |'],
  ["shipping-origin-command", "770cd990045a3124ab1251f0e69e4e13a986ca1a8cd0164e007d8adc847c5e05", 'poteto-mode/playbooks/shipping.md', /`command -v origin`/g, '`Get-Command origin -ErrorAction SilentlyContinue`'],
  ["autopilot-origin-command", "770cd990045a3124ab1251f0e69e4e13a986ca1a8cd0164e007d8adc847c5e05", 'poteto-mode/playbooks/autopilot-full.md', /`command -v origin`/g, '`Get-Command origin -ErrorAction SilentlyContinue`'],
  ["shipping-surface-driver", "cdd9c1cad96cec9be7fefb9b552926d09d09f36f300bcfc4d641a16fae5880a3", 'poteto-mode/playbooks/shipping.md', /with the matching control skill \(such as drive the real surface yourself\)/g, 'by driving the real surface or using a named driver', [/with the matching control skill \(such as `control-ui` or `control-cli` from `cursor-team-kit`\)/g, "606c0c5eacf5f27e9f276304567788c491025c75711cf27d9cbb03ad8f941727"]],
  ["autopilot-surface-driver", "083608d5db51d554d37702b9303a7a039df24c7db1f04a7a23d7bf1752151fed", 'poteto-mode/playbooks/autopilot-full.md', /on the real surface through its control skill \(such as drive the real surface yourself\) or a named driver/g, 'by driving the real surface or using a named driver', [/on the real surface through its control skill \(such as `control-ui` or `control-cli` from `cursor-team-kit`\) or a named driver/g, "424ce12f110b9ac9c299550ff7efd2cf97f4a64413e4bc8453573644c74c3b9f"]],
  ["autopilot-stack-continuation", "9230cb0ccb449e4b6d39112657b7e4a71152a6605b1fbb52e5d27430064ca4c9", 'poteto-mode/playbooks/autopilot-stack.md', /Every loop tick prompt names this file, so each tick sees the no-merge rule\./g, 'Re-read this file on each continuation and enforce its no-merge rule.'],
  ["worktree-audit", "c82ca4fb673958508c44951c3d799fe8aa2459a60572929656c2b0a4e22c2abd", 'poteto-mode/playbooks/worktree-cleanup.md', /^1\. Snapshot and audit\..*$/m, '1. Snapshot and audit. Record free space on the relevant volume with a platform-appropriate tool. Run `scripts/worktree-audit.sh [-b <pr-base-ref>] [repo-path]` only when the script and a compatible shell are available. Without `-b` it checks `MERGED` against `origin/HEAD`; pass `-b origin/<branch>` for another base. Otherwise audit the paths from `git worktree list` for size, age, merge state, uncommitted work, PR state, and recent chat usage. Background a slow transcript scan.', [/^1\. Snapshot and audit\..*$/m, "0234e25e1cbafff83f0afb9be42dd9e7c0165ba8606378b8d2f9fb487fad8fdb"]],
  ["worktree-prune", "b20082f00a434d3cfd2c8ed29d05093adab85720b9cfc65a68131b6edf683e52", 'poteto-mode/playbooks/worktree-cleanup.md', /^5\. Prune the confirmed set\..*$/m, '5. Prune the confirmed set. Verify each resolved absolute target path is the intended worktree from `git worktree list` before any deletion. Run `git worktree remove --force <path>`. If ignored artifacts remain, verify the absolute path again before removing the directory using the native platform command, then run `git worktree prune`. Branch refs survive; uncommitted files do not. Record free space and re-list worktrees.'],
  ["worktree-simulators", "c3526aeec0374ad3f8a4af36752f0f22a25d1c992bcb1838b1cef97852f86f99", 'poteto-mode/playbooks/worktree-cleanup.md', /^6\. Simulators and other reclaimers\..*$/m, '6. On macOS only, and only when `xcrun` and the relevant simulator tools are available, inspect simulator devices and runtimes before deleting the confirmed unused items. Inspect Xcode caches and other package caches as needed. Verify each resolved absolute target path before deletion. Clear only caches the user has not said to keep.'],
  ["worktree-reply", "1a4346fb99ba6bb2d4190d39195af4a2ff58a372102f3c32ee01557e5f22e243", 'poteto-mode/playbooks/worktree-cleanup.md', /^\*\*Reply:\*\* `df -h \/`.*$/m, '**Reply:** free space on the relevant volume before and after, the worktrees pruned, and a one-line reason for each held back.'],
]

/** Unsupported constructs in rewritten upstream text; local setup sources are copied separately. */
const LEFTOVER = [
  ['subagent_type', /subagent_type:/],
  ['Task tool', /`Task`|\bTask (?:tool|subagents?|calls?|spawns?)\b/],
  ['cursor field', /`?readonly: (true|false)/],
  ['cursor path', /\.cursor\//],
  ['models file', /pstack-models/],
  ['AskQuestion', /AskQuestion/],
  ['TodoWrite', /TodoWrite/],
  ['cursor-team-kit', /cursor-team-kit/],
  ['/deslop', /\/deslop/],
  ['control skill', /control-(ui|cli)/],
  ['model slug', /\b(claude|gemini|gpt|grok)-[a-z0-9-]*\d[a-z0-9-]*/],
  ['model field', /\bmodel:\s/],
  ['cloud env', /environment: "(?:cloud|local)"/],
  ['cloud branch', /cloud_base_branch/],
  ['Cursor loop', /\/loop\b/],
  // The session switch is the Web row only; no command may be advertised.
  ['switch command', /\/pstack-poteto-mode/],
]


export function rewrite(text, rel, dest, failures) {
  const source = text
  for (const [id, target, digest, pattern, , raw] of LINE_RULES) {
    if (rel !== target) continue
    const [sourcePattern, sourceDigest] = raw ?? [pattern, digest]
    const matches = [...text.matchAll(new RegExp(sourcePattern.source, sourcePattern.flags.includes('g') ? sourcePattern.flags : sourcePattern.flags + 'g'))]
    if (matches.length !== 1 || createHash('sha256').update(matches[0][0]).digest('hex') !== sourceDigest) {
      failures.push(`pstack/skills/${rel}: ${id} expected 1 exact source match, found ${matches.length}; review required`)
    }
  }
  for (const [id, digest, target, pattern, , raw] of LOOP_RULES) {
    if (rel !== target) continue
    const [sourcePattern, sourceDigest] = raw ?? [pattern, digest]
    const matches = [...text.matchAll(new RegExp(sourcePattern.source, sourcePattern.flags.includes('g') ? sourcePattern.flags : sourcePattern.flags + 'g'))]
    if (matches.length !== 1 || createHash('sha256').update(matches[0][0]).digest('hex') !== sourceDigest) {
      failures.push(`pstack/skills/${rel}: ${id} expected 1 exact source match, found ${matches.length}; review required`)
    }
  }
  for (const [id, target, from, to] of SOURCE_LINES) {
    if (rel !== target) continue
    const count = source.split(from).length - 1
    if (count !== 1) failures.push(`pstack/skills/${rel}: ${id} expected 1 match, found ${count}`)
    else text = text.replace(from, to)
  }
  for (const [pattern, value] of REWRITES) text = text.replace(pattern, value)
  for (const [from, to] of LITERALS) text = text.split(from).join(to)
  for (const [id, target, digest, pattern, value] of LINE_RULES) {
    if (rel !== target) continue
    const matches = [...text.matchAll(new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : pattern.flags + 'g'))]
    if (matches.length !== 1 || createHash('sha256').update(matches[0][0]).digest('hex') !== digest) {
      failures.push(`pstack/skills/${rel}: ${id} expected 1 exact source match; review required`)
    } else text = text.replace(pattern, value)
  }
  for (const [id, digest, target, pattern, value] of LOOP_RULES) {
    if (rel !== target) continue
    const count = [...text.matchAll(new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : pattern.flags + 'g'))].length
    const match = text.match(pattern)
    if (count !== 1 || createHash('sha256').update(match?.[0] ?? '').digest('hex') !== digest) {
      failures.push(`pstack/skills/${rel}: ${id} expected 1 exact source match, found ${count}; review required`)
    } else {
      pattern.lastIndex = 0
      text = text.replace(pattern, value)
    }
  }
  if (rel === 'poteto-mode/SKILL.md') text = text.trimEnd() + '\n\n' + HARNESS + '\n'
  if (rel === 'arena/SKILL.md' && (!text.includes('longest match') || !text.includes('recommends a base'))) failures.push(`${dest}/${rel}: missing arena rewrite anchor`)
  if (rel === 'swarm/SKILL.md' && !text.includes('catalog-supported overrides')) failures.push(`${dest}/${rel}: missing swarm rewrite anchor`)
  const skillName = rel.split('/')[0]
  if (rel.endsWith('/SKILL.md') && (skillName.startsWith('principle-') || MODEL_INVOCABLE.has(skillName))) {
    text = text.replace(/^disable-model-invocation: true\n/m, '')
  }
  for (const [label, pattern] of LEFTOVER) {
    if (pattern.test(text)) failures.push(`${dest}/${rel}: ${label}`)
  }
  return text
}
