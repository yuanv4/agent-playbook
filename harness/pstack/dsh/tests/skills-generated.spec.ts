import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import * as generator from '../../../../scripts/generate-pstack-harness-trees.mjs'
import { buildSkills, TREES } from '../../../../scripts/generate-pstack-harness-trees.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../../..')

async function walk(dir: string): Promise<string[]> {
  const out: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...await walk(full))
    else out.push(full)
  }
  return out
}

describe('generated trees', () => {
  it('rewrites every mirrored file without leaving a Cursor name', () => {
    const { files, failures } = buildSkills()
    assert.deepEqual(failures, [])
    assert.ok(files.size > 200)
  })

  it('preserves additions or reports a changed workflow block', async () => {
    const source = await readFile(join(ROOT, 'pstack/skills/poteto-mode/SKILL.md'), 'utf8')
    const failures: string[] = []
    const edited = source.replace('Difficulty alone never qualifies.', 'Difficulty alone never qualifies. A new upstream constraint.')
    const output = generator.rewrite(edited, 'poteto-mode/SKILL.md', 'tree/skills', failures)
    assert.ok(output.includes('A new upstream constraint.') || failures.some(row => row.includes('poteto-model-routing')))
    assert.ok(failures.some(row => row.includes('poteto-model-routing')))
  })

  it('rejects raw upstream changes erased by broad rewrites', async () => {
    const cases = [
      { rel: 'poteto-help/SKILL.md', from: 'Offer two choices:', to: 'Offer two choices:\nmodel: inherit-parent', id: 'help-routing' },
      { rel: 'swarm/SKILL.md', from: ', `environment: "cloud"`', to: '', id: 'swarm-worker-launch' },
    ]
    for (const { rel, from, to, id } of cases) {
      const source = await readFile(join(ROOT, 'pstack/skills', rel), 'utf8')
      assert.ok(source.includes(from))
      const failures: string[] = []
      generator.rewrite(source.replace(from, to), rel, 'tree/skills', failures)
      assert.ok(failures.some(row => row.includes(id)), `${id} must reject changed raw source`)
    }
  })

  it('preserves prose adjacent to a guarded rewrite', async () => {
    const rel = 'swarm/SKILL.md'
    const source = await readFile(join(ROOT, 'pstack/skills', rel), 'utf8')
    const anchor = 'When a worker must start from a non-default pushed branch'
    const failures: string[] = []
    const output = generator.rewrite(source.replace(anchor, 'Adjacent upstream guidance.\n\n' + anchor), rel, 'tree/skills', failures)
    assert.deepEqual(failures, [])
    assert.ok(output.includes('Adjacent upstream guidance.'))
  })

  it('assembles harness guidance even if the reply heading changes', async () => {
    const source = await readFile(join(ROOT, 'pstack/skills/poteto-mode/SKILL.md'), 'utf8')
    const failures: string[] = []
    const output = generator.rewrite(source.replace('## Writing the reply', '## Reply guidance'), 'poteto-mode/SKILL.md', 'tree/skills', failures)
    assert.match(output, /## Harness\n/)
    assert.deepEqual(failures, [])
  })

  it('rejects a duplicated required rewrite anchor', async () => {
    const source = await readFile(join(ROOT, 'pstack/skills/poteto-mode/playbooks/bug-fix.md'), 'utf8')
    const anchor = "Drive a long or stubborn hunt with Cursor's `/loop` command."
    const failures: string[] = []
    generator.rewrite(source.replace(anchor, anchor + ' ' + anchor), 'poteto-mode/playbooks/bug-fix.md', 'tree/skills', failures)
    assert.ok(failures.some(row => row.includes('bug-fix-goal') && row.includes('found 2')))
  })

  it('preserves adjacent history guidance and ordinary Task headings', async () => {
    const source = await readFile(join(ROOT, 'pstack/skills/recall/SKILL.md'), 'utf8')
    const anchor = 'Spawn parallel subagents on a fast, cheap model, each taking a slice of the corpus.'
    const addition = ' An upstream sentence remains here.'
    const failures: string[] = []
    const output = generator.rewrite(source.replace(anchor, anchor + addition) + '\n## Task\n', 'recall/SKILL.md', 'tree/skills', failures)
    assert.deepEqual(failures, [])
    assert.ok(output.includes(anchor + addition))
    assert.match(output, /## Task/)
    assert.match(output, /For one or two chats, skip the fan-out and search directly/)
    assert.match(output, /struggles and corrections/)
    assert.match(output, /The raw transcripts stay in the subagents/)
    assert.match(output, /Pick each subagent's reasoning level/)
  })

  it('uses scoped history tools and portable temporary locations', () => {
    const { files, failures } = buildSkills()
    assert.deepEqual(failures, [])
    const recall = files.get('harness/pstack/dsh/generated/skills/recall/SKILL.md')
    const arena = files.get('harness/pstack/dsh/generated/skills/arena/SKILL.md')
    const pickup = files.get('harness/pstack/dsh/generated/skills/poteto-mode/playbooks/session-pickup.md')
    assert.equal(typeof recall, 'string')
    assert.equal(typeof arena, 'string')
    assert.equal(typeof pickup, 'string')
    if (typeof recall !== 'string' || typeof arena !== 'string' || typeof pickup !== 'string') return
    assert.match(recall, /session_search/)
    assert.match(recall, /session_event_read/)
    assert.match(pickup, /session_trace/)
    assert.doesNotMatch(recall, /ls -t|\$DSH_HOME\/sessions/)
    assert.match(arena, /OS-provided temporary directory/)
    assert.doesNotMatch(arena, /\/tmp\//)
  })

  it('checks relative links while ignoring anchors and code examples', () => {
    const validateLinks = Reflect.get(generator, 'validateLinks')
    const files = new Map([
      ['tree/guide.md', '[valid](./target.md#part) [anchor](#part)\n`[example](./absent.md)`\n```md\n[example](./absent.md)\n```\n'],
      ['tree/target.md', '# target\n'],
    ])
    assert.deepEqual(validateLinks(files), [])
    files.set('tree/guide.md', '[broken](./missing.md)')
    assert.match(validateLinks(files).join('\n'), /tree\/guide\.md.*missing\.md/)
  })

  it('matches what is committed, so a tree cannot drift', async () => {
    const { files } = buildSkills()
    for (const [target, value] of files) {
      if (typeof value === 'string') {
        assert.equal(await readFile(join(ROOT, target), 'utf8'), value, `${target} differs from its generated form`)
      } else {
        const committed = await readFile(join(ROOT, target))
        const source = await readFile(join(ROOT, value.copyFrom))
        assert.deepEqual(committed, source, `${target} differs from its snapshot`)
      }
    }
  })

  it('copies the locally authored setup files to their public paths', async () => {
    const { files } = buildSkills()
    for (const rel of ['SKILL.md', 'references/spawn.md', 'references/catalog.md']) {
      const target = `harness/pstack/dsh/generated/skills/setup-pstack/${rel}`
      assert.ok(files.has(target), `${target} is absent from the output inventory`)
      assert.deepEqual(
        await readFile(join(ROOT, target)),
        await readFile(join(ROOT, 'harness/pstack/dsh/adaptations/skills/setup-pstack', rel)),
        `${target} differs from its local source`,
      )
    }
  })

  it('keeps task profile defaults independent of model roles and explicit selections', async () => {
    const mode = await readFile(join(ROOT, 'harness/pstack/dsh/generated/skills/poteto-mode/SKILL.md'), 'utf8')
    assert.match(mode, /Visual design, UI\/UX, interface redesign, or motion.*`pstack_spawn`.*`role: design`/)
    assert.match(mode, /default task profile/)
    assert.match(mode, /Honor an explicit `agent_type`/)
    assert.doesNotMatch(mode, /Use `role: poteto-agent` for any subagent/)
  })

  it('keeps no file that the generator does not own', async () => {
    const { files } = buildSkills()
    const generated = new Set(files.keys())
    for (const file of await walk(join(ROOT, 'harness/pstack/dsh/generated'))) {
      const target = relative(ROOT, file).replaceAll('\\', '/')
      assert.ok(generated.has(target), `${target} is not generated`)
    }
  })

  it('keeps the upstream snapshot for the generator', async () => {
    for (const { source } of TREES) {
      assert.ok((await walk(join(ROOT, source))).length > 0, source)
    }
  })
})
