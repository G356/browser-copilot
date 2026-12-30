import { describe, expect, it } from 'vitest'
import {
  TOOL_DETAIL_MAX_CHARS,
  toolArgumentsForDisplay,
  toolResultForDisplay,
} from '../src/lib/tool-call-display'

describe('tool call details', () => {
  it('pretty-prints ordinary arguments without hiding selectors', () => {
    const detail = toolArgumentsForDisplay(
      'open_url',
      JSON.stringify({ url: 'https://example.com', target: { value: '#password' } }),
    )
    expect(detail.truncated).toBe(false)
    expect(JSON.parse(detail.text)).toEqual({
      url: 'https://example.com',
      target: { value: '#password' },
    })
  })

  it('masks sensitive keys, credential targets and nested form/plan values', () => {
    const byKey = JSON.parse(
      toolArgumentsForDisplay('save_local', JSON.stringify({ token: 'abc123', content: 'ok' }))
        .text,
    )
    expect(byKey.token).toBe('••••••••')
    expect(byKey.content).toBe('ok')

    const passwordTarget = {
      primary: { how: 'css', value: '#login-password' },
      fallbacks: [],
    }
    const fill = JSON.parse(
      toolArgumentsForDisplay(
        'fill',
        JSON.stringify({ ref: 'e1', target: passwordTarget, value: 'correct horse' }),
      ).text,
    )
    expect(fill.value).toBe('••••••••')
    expect(fill.target.primary.value).toBe('#login-password')

    const fields = JSON.parse(
      toolArgumentsForDisplay(
        'fill_form',
        JSON.stringify({
          fields: [
            { ref: 'e1', label: 'Username', value: 'alice' },
            { ref: 'e2', label: 'Password', value: 'secret' },
          ],
        }),
      ).text,
    )
    expect(fields.fields[0].value).toBe('alice')
    expect(fields.fields[1].value).toBe('••••••••')

    const plan = JSON.parse(
      toolArgumentsForDisplay(
        'run_plan',
        JSON.stringify({
          steps: [{ tool: 'fill', args: { label: 'Password', value: 'secret' } }],
        }),
      ).text,
    )
    expect(plan.steps[0].args.value).toBe('••••••••')

    const operator = JSON.parse(
      toolArgumentsForDisplay(
        'wf_op_forms',
        JSON.stringify({ data: { selector: '#pw', type: 'password', value: 'secret' } }),
      ).text,
    )
    expect(operator.data.value).toBe('••••••••')
  })

  it('hides an unresolved restored fill value and get_secret arguments', () => {
    const unknownTarget = JSON.parse(
      toolArgumentsForDisplay('fill', JSON.stringify({ ref: 'e9', value: 'maybe secret' })).text,
    )
    expect(unknownTarget.value).toBe('••••••••')

    const getSecret = JSON.parse(
      toolArgumentsForDisplay('get_secret', JSON.stringify({ id: 'login' })).text,
    )
    expect(getSecret.id).toBe('login')
  })

  it('preserves malformed arguments and non-JSON results without leaking secrets', () => {
    expect(toolArgumentsForDisplay('click', '{bad json').text).toBe('{bad json')
    const malformed = toolArgumentsForDisplay(
      'fill',
      '{"ref":"e2","value":"correct horse","note":"truncated',
    ).text
    expect(malformed).toContain('"value":"••••••••"')
    expect(malformed).not.toContain('correct horse')
    expect(toolResultForDisplay('driver exploded').text).toBe('driver exploded')
    expect(toolResultForDisplay(JSON.stringify({ ok: true, token: 'abc123' })).text).toContain(
      '"token": "••••••••"',
    )
  })

  it('formats JSON results and caps oversized details', () => {
    const result = toolResultForDisplay(JSON.stringify({ ok: true, rows: [1, 2] }))
    expect(result.text).toContain('\n  "rows"')

    const long = 'x'.repeat(TOOL_DETAIL_MAX_CHARS + 100)
    const capped = toolResultForDisplay(long)
    expect(capped.text).toHaveLength(TOOL_DETAIL_MAX_CHARS)
    expect(capped.truncated).toBe(true)
    expect(capped.totalChars).toBe(long.length)
  })
})
