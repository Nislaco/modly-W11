import type { WorkflowRunState } from './workflowRunStore'
import { runErrorSummary } from './runNoticeText'

interface RunNoticeProps {
  status: WorkflowRunState['status']
  warnings: string[]
  error?: string
}

/** Run warnings and the error message, shown in the workflow window as soon as they arrive. */
export default function RunNotice({ status, warnings, error }: RunNoticeProps): JSX.Element | null {
  const errorLine = status === 'error' ? runErrorSummary(error) : ''
  if (warnings.length === 0 && !errorLine) return null
  return (
    <div
      role="alert"
      className="mx-3 mt-3 flex shrink-0 flex-col gap-1.5 rounded-lg border border-red-500/30 bg-red-500/[0.04] px-3 py-2.5"
    >
      {warnings.map((warning) => (
        <p
          key={warning}
          data-run-notice="warning"
          className="flex items-start gap-2 text-[11px] leading-4 text-amber-200"
        >
          <span aria-hidden="true" className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400" />
          <span>{warning}</span>
        </p>
      ))}
      {errorLine && (
        <p data-run-notice="error" className="text-[11px] leading-4 text-red-300">{errorLine}</p>
      )}
    </div>
  )
}
