import { assistedCommitErrorCauses } from '../assisted-commit-run'
import { CopilotAssistedCommitError } from '../copilot-assisted-commit'
import { CopilotError } from '../copilot-error'
import { CopilotSessionError } from '../copilot-operation'
import { AccountRequiresSignInError } from '../credential-sessions'
import { AssistedCommitError } from '../git/assisted-commit/error'
import { AssistedCommitRecoveryEvent } from '../git/assisted-commit/progress'
import { IDailyMeasures } from '../stats/stats-database'

/** Bounded daily counts, without repository, model or error metadata. */
export type AssistedCommitMeasure = Extract<
  keyof IDailyMeasures,
  | `copilotAssistedCommit${string}`
  | `commitMode${string}`
  | 'manualCommitWorkflowCount'
>

/** The existing daily stats owner supplies persistence. */
export type AssistedCommitMetricRecorder = (
  measure: AssistedCommitMeasure,
  count?: number
) => Promise<void>

/** Workflow boundaries, independent of temporary rollback and presentation state. */
export type AssistedCommitErrorStage =
  | 'before-planning'
  | 'planning'
  | 'validation'
  | 'execution'

const errorStageMeasures: Readonly<
  Record<AssistedCommitErrorStage, AssistedCommitMeasure>
> = {
  'before-planning': 'copilotAssistedCommitErrorBeforePlanningCount',
  planning: 'copilotAssistedCommitErrorPlanningCount',
  validation: 'copilotAssistedCommitErrorValidationCount',
  execution: 'copilotAssistedCommitErrorExecutionCount',
}

function errorTypeMeasure(
  error: unknown,
  authorizationChanged: boolean
): AssistedCommitMeasure {
  const causes = assistedCommitErrorCauses(error)
  if (
    authorizationChanged ||
    causes.some(cause => cause instanceof AccountRequiresSignInError)
  ) {
    return 'copilotAssistedCommitErrorAuthorizationCount'
  }
  if (
    causes.some(
      cause =>
        (cause instanceof AssistedCommitError ||
          cause instanceof CopilotAssistedCommitError) &&
        (cause.code === 'recovery-failed' || cause.code === 'cleanup-failed')
    )
  ) {
    return 'copilotAssistedCommitErrorRecoveryCount'
  }
  if (
    causes.some(
      cause => cause instanceof CopilotError && cause.isPaymentRequiredError
    )
  ) {
    return 'copilotAssistedCommitErrorQuotaOrBillingCount'
  }
  if (
    causes.some(
      cause =>
        cause instanceof CopilotAssistedCommitError &&
        cause.code === 'timed-out'
    )
  ) {
    return 'copilotAssistedCommitErrorTimeoutCount'
  }
  if (
    causes.some(
      cause =>
        cause instanceof AssistedCommitError &&
        (cause.code === 'selection-changed' ||
          cause.code === 'repository-changed' ||
          cause.code === 'index-changed' ||
          cause.diagnostic === 'repository-changed')
    )
  ) {
    return 'copilotAssistedCommitErrorInputChangedCount'
  }
  if (
    causes.some(
      cause =>
        (cause instanceof AssistedCommitError &&
          (cause.code === 'invalid-plan' ||
            cause.code === 'unsafe-plan' ||
            cause.diagnostic === 'plan-rejected')) ||
        (cause instanceof CopilotAssistedCommitError &&
          cause.code === 'invalid-response')
    )
  ) {
    return 'copilotAssistedCommitErrorInvalidPlanCount'
  }
  if (
    causes.some(
      cause =>
        (cause instanceof AssistedCommitError &&
          cause.code === 'unsafe-selection') ||
        (cause instanceof CopilotAssistedCommitError &&
          (cause.code === 'invalid-request' ||
            cause.code === 'empty-selection' ||
            cause.code === 'prompt-too-large'))
    )
  ) {
    return 'copilotAssistedCommitErrorInvalidRequestCount'
  }
  if (
    causes.some(
      cause =>
        cause instanceof AssistedCommitError &&
        (cause.code === 'commit-failed' ||
          cause.code === 'hook-aborted' ||
          cause.diagnostic === 'commit-verification-failed')
    )
  ) {
    return 'copilotAssistedCommitErrorCommitCount'
  }
  return 'copilotAssistedCommitErrorOtherCount'
}

function invalidRequestReasonMeasure(error: unknown): AssistedCommitMeasure {
  const causes = assistedCommitErrorCauses(error)
  if (
    causes.some(
      cause =>
        cause instanceof CopilotAssistedCommitError &&
        cause.code === 'prompt-too-large'
    )
  ) {
    return 'copilotAssistedCommitInvalidRequestPromptTooLargeCount'
  }
  const unsafe = causes.find(
    (cause): cause is AssistedCommitError =>
      cause instanceof AssistedCommitError &&
      cause.code === 'unsafe-selection' &&
      cause.diagnostic !== undefined
  )
  switch (unsafe?.diagnostic) {
    case 'no-commit-delta':
      return 'copilotAssistedCommitInvalidRequestNoCommitDeltaCount'
    case 'partial-conversion':
      return 'copilotAssistedCommitInvalidRequestPartialConversionCount'
    case 'submodule-or-conflict':
      return 'copilotAssistedCommitInvalidRequestSubmoduleOrConflictCount'
    case 'repo-or-config':
      return 'copilotAssistedCommitInvalidRequestRepoOrConfigCount'
    case 'selection-or-file':
      return 'copilotAssistedCommitInvalidRequestSelectionOrFileCount'
    case undefined:
    default:
      if (
        causes.some(
          cause =>
            cause instanceof CopilotAssistedCommitError &&
            cause.code === 'invalid-request'
        )
      ) {
        return 'copilotAssistedCommitInvalidRequestRepoOrConfigCount'
      }
      return 'copilotAssistedCommitInvalidRequestSelectionOrFileCount'
  }
}

function otherErrorReasonMeasure(error: unknown): AssistedCommitMeasure {
  const causes = assistedCommitErrorCauses(error)
  const statusCodes = causes
    .map(cause =>
      cause instanceof CopilotError
        ? cause.httpStatusCode
        : cause instanceof CopilotSessionError
        ? cause.statusCode
        : undefined
    )
    .filter((code): code is number => code !== undefined)
  if (statusCodes.includes(429)) {
    return 'copilotAssistedCommitOtherRateLimitCount'
  }
  if (statusCodes.some(code => code >= 400 && code < 500)) {
    return 'copilotAssistedCommitOtherHttp4xxCount'
  }
  if (statusCodes.some(code => code >= 500 && code < 600)) {
    return 'copilotAssistedCommitOtherHttp5xxCount'
  }
  if (causes.some(cause => cause instanceof CopilotSessionError)) {
    return 'copilotAssistedCommitOtherSessionErrorCount'
  }
  return 'copilotAssistedCommitOtherUnknownCount'
}

/** Usage failures must never change commit, cancellation or recovery behavior. */
export async function recordAssistedCommitMetric(
  record: AssistedCommitMetricRecorder | undefined,
  measure: AssistedCommitMeasure,
  count = 1
): Promise<void> {
  try {
    await record?.(measure, count)
  } catch (error) {
    log.error('Could not record assisted commit usage statistics', error)
  }
}

/** One run's count guards and monotonic processing clock survive recovery retries. */
export function createAssistedCommitMetrics(
  nonEmpty: boolean,
  record?: AssistedCommitMetricRecorder
) {
  const recorded = new Set<AssistedCommitMeasure>()
  const pending: Promise<void>[] = []
  const started = performance.now()
  let waitingSince: number | undefined
  let waited = 0
  let stage: AssistedCommitErrorStage = 'before-planning'

  const emit = (measure: AssistedCommitMeasure, count = 1) => {
    pending.push(recordAssistedCommitMetric(record, measure, count))
  }
  const once = (measure: AssistedCommitMeasure, count = 1) => {
    if (nonEmpty && !recorded.has(measure)) {
      recorded.add(measure)
      emit(measure, count)
    }
  }
  const diagnose = (error: unknown) => {
    const causes = new Set(assistedCommitErrorCauses(error))
    for (const cause of causes) {
      if (cause instanceof AssistedCommitError) {
        for (const recoveryError of cause.recovery?.errors ?? []) {
          for (const nestedCause of assistedCommitErrorCauses(recoveryError)) {
            causes.add(nestedCause)
          }
        }
        if (
          cause.code === 'selection-changed' &&
          cause.diagnostic !== 'repository-changed'
        ) {
          once('copilotAssistedCommitSelectionChangedCount')
        } else if (
          cause.code === 'repository-changed' ||
          cause.code === 'index-changed' ||
          cause.diagnostic === 'repository-changed'
        ) {
          once('copilotAssistedCommitRepositoryChangedCount')
        } else if (
          cause.code === 'invalid-plan' ||
          cause.diagnostic === 'plan-rejected'
        ) {
          once('copilotAssistedCommitPlanRejectedCount')
        }
        if (cause.diagnostic === 'commit-verification-failed') {
          once('copilotAssistedCommitCommitVerificationFailedCount')
        }
      } else if (
        cause instanceof CopilotAssistedCommitError &&
        cause.invalidCoverage
      ) {
        once('copilotAssistedCommitPlanRejectedCount')
      }
    }
  }
  return {
    once,
    diagnose,
    setStage: (value: AssistedCommitErrorStage) => {
      stage = value
    },
    failed: (error: unknown, authorizationChanged: boolean) => {
      if (!nonEmpty || recorded.has('copilotAssistedCommitErrorCount')) {
        return
      }
      const errorType = errorTypeMeasure(error, authorizationChanged)
      once('copilotAssistedCommitErrorCount')
      once(errorType)
      once(errorStageMeasures[stage])
      if (errorType === 'copilotAssistedCommitErrorInvalidRequestCount') {
        once(invalidRequestReasonMeasure(error))
      } else if (errorType === 'copilotAssistedCommitErrorOtherCount') {
        once(otherErrorReasonMeasure(error))
      }
    },
    wait: () => {
      waitingSince ??= performance.now()
    },
    resume: () => {
      if (waitingSince !== undefined) {
        waited += performance.now() - waitingSince
        waitingSince = undefined
      }
    },
    accepted: (commits: number) => {
      if (!nonEmpty) {
        if (!recorded.has('copilotAssistedCommitEmptyCommitCount')) {
          recorded.add('copilotAssistedCommitEmptyCommitCount')
          emit('copilotAssistedCommitEmptyCommitCount')
        }
        return
      }
      if (recorded.has('copilotAssistedCommitAcceptedCount')) {
        return
      }
      once('copilotAssistedCommitAcceptedCount')
      once('copilotAssistedCommitCreatedCommitCount', commits)
      if (commits > 1) {
        once('copilotAssistedCommitMultiCommitRunCount')
      }
      const duration = performance.now() - started - waited
      if (duration > 15000) {
        once('copilotAssistedCommitOver15sCount')
      }
      if (duration > 30000) {
        once('copilotAssistedCommitOver30sCount')
      }
      if (duration > 60000) {
        once('copilotAssistedCommitOver60sCount')
      }
      if (duration > 120000) {
        once('copilotAssistedCommitOver120sCount')
      }
    },
    recovery: (event: AssistedCommitRecoveryEvent) => {
      if (nonEmpty) {
        emit(
          event === 'started'
            ? 'copilotAssistedCommitRecoveryAttemptCount'
            : event === 'succeeded'
            ? 'copilotAssistedCommitRecoverySuccessCount'
            : 'copilotAssistedCommitRecoveryErrorCount'
        )
      }
    },
    flush: async () => {
      await Promise.all(pending)
      pending.length = 0
    },
  }
}

/** Kept on the existing run owner, not reconstructed from UI state. */
export type AssistedCommitMetrics = ReturnType<
  typeof createAssistedCommitMetrics
>
