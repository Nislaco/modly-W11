import type { RunStep } from '@shared/types/runs'

/** Step labels with this prefix are preflight warnings, not progress. */
export const PREFLIGHT_WARNING_PREFIX = 'View preflight warning:'

/** Add a preflight warning progress step to the list, once. */
export function collectPreflightWarnings(warnings: string[], step: unknown): string[] {
  if (typeof step !== 'string') return warnings
  const text = step.trim()
  if (!text.startsWith(PREFLIGHT_WARNING_PREFIX) || warnings.includes(text)) return warnings
  return [...warnings, text]
}

/** Preflight warnings recorded as step labels of a run record, in order. */
export function preflightWarningsFromSteps(
  steps: ReadonlyArray<Pick<RunStep, 'name'>> | null | undefined,
): string[] {
  let warnings: string[] = []
  for (const step of steps ?? []) warnings = collectPreflightWarnings(warnings, step.name)
  return warnings
}

/**
 * Preflight warnings from a generation's recorded run steps and its current
 * step. The current status step can be replaced by later progress labels, while
 * the recorded steps keep every warning the generation reported.
 */
export function preflightWarningsForStep(
  steps: ReadonlyArray<Pick<RunStep, 'name'>> | null | undefined,
  currentStep: unknown,
): string[] {
  return collectPreflightWarnings(preflightWarningsFromSteps(steps), currentStep)
}

/** The readable message of a run error: the last non-empty traceback line. */
export function runErrorSummary(error: string | null | undefined): string {
  if (!error) return ''
  const lines = error.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  const last = lines[lines.length - 1] ?? ''
  return last.replace(/^Error:\s*/, '')
}
