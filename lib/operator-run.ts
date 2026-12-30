/**
 * What to tell the reader when an operator run stopped before it was done.
 * The run still answers, so nothing else on the page says it was cut short.
 */
export function runStopNotice(
  metadata: Record<string, unknown> | null | undefined
): string | null {
  if (metadata?.hit_credit_ceiling) {
    return 'Stopped at the credit limit for this request; the work may be incomplete'
  }
  if (metadata?.hit_step_limit) {
    return 'Stopped at the step limit; the work may be incomplete'
  }
  return null
}
