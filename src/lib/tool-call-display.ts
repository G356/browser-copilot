/**
 * Human-readable tool arguments and results for the chat transcript.
 *
 * These strings are display-only: the model keeps receiving the original
 * arguments and raw tool output. Secret-shaped keys and values typed into
 * credential fields are masked before anything crosses the panel port or is
 * added to a restore snapshot.
 *
 * @module lib/tool-call-display
 */

import { shouldHideToolValue, type RiskTargetResolver } from './action-risk'
import { isSensitiveName } from './workflow/repair/redaction'

/** Upper bound for one details section; page snapshots can be very large. */
export const TOOL_DETAIL_MAX_CHARS = 12_000

export interface ToolCallDetail {
  text: string
  truncated: boolean
  totalChars: number
}

const MASK = '••••••••'

function capDetail(text: string): ToolCallDetail {
  return {
    text: text.length > TOOL_DETAIL_MAX_CHARS ? text.slice(0, TOOL_DETAIL_MAX_CHARS) : text,
    truncated: text.length > TOOL_DETAIL_MAX_CHARS,
    totalChars: text.length,
  }
}

function redactMalformedArguments(toolName: string, raw: string): string {
  const typedValueTool =
    toolName === 'fill' ||
    toolName === 'fill_form' ||
    toolName === 'wf_op_forms' ||
    toolName === 'run_plan'
  // Truncated model output often fails JSON.parse while still containing
  // `"password": "..."`. Mask those values textually instead of leaking them.
  return raw.replace(
    /("(?:\\.|[^"\\])*")(\s*:\s*)("(?:\\.|[^"\\])*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/g,
    (match, keyText: string, separator: string) => {
      let key: unknown
      try {
        key = JSON.parse(keyText) as unknown
      } catch {
        return match
      }
      if (typeof key !== 'string') return match
      if (!isSensitiveName(key) && !(typedValueTool && key === 'value')) return match
      return `${keyText}${separator}${JSON.stringify(MASK)}`
    },
  )
}

function redactSensitiveTree(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((entry) => redactSensitiveTree(entry))
  if (!value || typeof value !== 'object') return value

  const result: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    result[key] = isSensitiveName(key) ? MASK : redactSensitiveTree(entry)
  }
  return result
}

function sanitizeActionArgs(
  toolName: string,
  args: Record<string, unknown>,
  resolveTarget?: RiskTargetResolver,
  targetArgs: Record<string, unknown> = args,
): Record<string, unknown> {
  const sanitized = redactSensitiveTree(args) as Record<string, unknown>
  const valueTool = toolName === 'fill_form' || toolName === 'wf_op_forms' ? 'fill' : toolName

  // Only the action's own `value` is a typed input. A nested target spec also
  // has a `value` (a CSS selector), which must stay visible.
  if (
    Object.prototype.hasOwnProperty.call(args, 'value') &&
    shouldHideToolValue(valueTool, targetArgs, resolveTarget)
  ) {
    sanitized['value'] = MASK
  }

  if (args.data && typeof args.data === 'object' && !Array.isArray(args.data)) {
    const data = args.data as Record<string, unknown>
    sanitized['data'] = sanitizeActionArgs(valueTool, data, resolveTarget, {
      ...args,
      ...data,
    })
  }

  const fields = sanitized['fields']
  if (Array.isArray(args.fields) && Array.isArray(fields)) {
    sanitized['fields'] = args.fields.map((field, index) => {
      if (!field || typeof field !== 'object') return fields[index]
      return sanitizeActionArgs('fill', field as Record<string, unknown>, resolveTarget)
    })
  }

  const steps = sanitized['steps']
  if (Array.isArray(args.steps) && Array.isArray(steps)) {
    sanitized['steps'] = args.steps.map((step, index) => {
      if (!step || typeof step !== 'object') return steps[index]
      const stepRecord = step as Record<string, unknown>
      if (
        typeof stepRecord.tool !== 'string' ||
        !stepRecord.args ||
        typeof stepRecord.args !== 'object' ||
        Array.isArray(stepRecord.args)
      ) {
        return steps[index]
      }
      return {
        ...(steps[index] as Record<string, unknown>),
        args: sanitizeActionArgs(
          stepRecord.tool,
          stepRecord.args as Record<string, unknown>,
          resolveTarget,
        ),
      }
    })
  }

  return sanitized
}

/** Format model-supplied arguments, including malformed JSON. */
export function toolArgumentsForDisplay(
  toolName: string,
  rawArguments: string,
  resolveTarget?: RiskTargetResolver,
): ToolCallDetail {
  let text: string
  try {
    const parsed = JSON.parse(rawArguments) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      text = JSON.stringify(
        sanitizeActionArgs(toolName, parsed as Record<string, unknown>, resolveTarget),
        null,
        2,
      )
    } else {
      text = JSON.stringify(redactSensitiveTree(parsed), null, 2)
    }
  } catch {
    // Keep malformed arguments diagnosable, but apply the same secret-shaped
    // key masking when the truncated JSON still contains recognizable fields.
    text = redactMalformedArguments(toolName, rawArguments)
  }
  return capDetail(text)
}

/** Format the raw result returned by a tool, preserving non-JSON output. */
export function toolResultForDisplay(rawResult: string): ToolCallDetail {
  try {
    const parsed = JSON.parse(rawResult) as unknown
    return capDetail(JSON.stringify(redactSensitiveTree(parsed), null, 2))
  } catch {
    return capDetail(rawResult)
  }
}
