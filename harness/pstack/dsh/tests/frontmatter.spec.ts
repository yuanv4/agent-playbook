import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { parseSkillMarkdown } from '../src/frontmatter.ts'

const skill = (fields: string): string => ['---', 'name: sample-flow', fields, '---', 'Body'].join('\n')

describe('YAML skill metadata', () => {
  it('preserves folded and literal descriptions', () => {
    assert.equal(parseSkillMarkdown(skill('description: >-\n  Review the change.\n  Trigger for audit.'), 'fallback')?.frontmatter.description, 'Review the change. Trigger for audit.')
    assert.equal(parseSkillMarkdown(skill('description: |-\n  First line.\n  Second line.'), 'fallback')?.frontmatter.description, 'First line.\nSecond line.')
  })

  it('decodes quoted text and preserves body and invocation policy', () => {
    const parsed = parseSkillMarkdown(skill('description: "Review: the change" # comment\ndisable-model-invocation: true\nuser-invocable: false'), 'fallback')
    assert.equal(parsed?.frontmatter.description, 'Review: the change')
    assert.equal(parsed?.frontmatter.modelInvocable, false)
    assert.equal(parsed?.frontmatter.userInvocable, false)
    assert.equal(parsed?.content, 'Body')
  })

  it('normalizes host-supported invocation values and preserves defaults', () => {
    const values: Array<[string, boolean]> = [
      ['true', true], ['false', false], ['1', true], ['0', false],
      ['"1"', true], ['"0"', false], ['"TrUe"', true], ['"FaLsE"', false],
      ['yes', true], ['NO', false], ['On', true], ['oFf', false],
    ]
    for (const [value, expected] of values) {
      const parsed = parseSkillMarkdown(skill(`description: ok\ndisable-model-invocation: ${value}\nuser-invocable: ${value}`), 'fallback')
      assert.equal(parsed?.frontmatter.modelInvocable, !expected, value)
      assert.equal(parsed?.frontmatter.userInvocable, expected, value)
    }
    const defaults = parseSkillMarkdown(skill('description: ok'), 'fallback')
    assert.equal(defaults?.frontmatter.modelInvocable, true)
    assert.equal(defaults?.frontmatter.userInvocable, true)
  })

  it('rejects unsupported invocation values for either field', () => {
    for (const field of ['disable-model-invocation', 'user-invocable']) {
      for (const value of ['null', '2', '-1', '" true"', '"false "', '""', 'maybe', '[]', '{}']) {
        assert.equal(parseSkillMarkdown(skill(`description: ok\n${field}: ${value}`), 'fallback'), undefined, `${field}: ${value}`)
      }
    }
  })

  it('rejects malformed or incorrectly typed metadata instead of advertising it', () => {
    for (const fields of ['description: [invalid', 'description: [not, text]', 'description: first\ndescription: duplicate', 'description: ok\nwhenToUse: [invalid]', 'description: "   "']) {
      assert.equal(parseSkillMarkdown(skill(fields), 'fallback'), undefined, fields)
    }
  })

  it('requires complete frontmatter delimiters', () => {
    assert.equal(parseSkillMarkdown('---oops\ndescription: bad\n---\nBody', 'fallback'), undefined)
    assert.equal(parseSkillMarkdown('---\ndescription: bad\n---oops\nBody', 'fallback'), undefined)
  })
})
