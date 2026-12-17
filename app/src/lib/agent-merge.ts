import { IAPIAgentMergeEnrollment } from './api'

/** An action Copilot agent merge may take, as named by GitHub's REST API. */
export type AgentMergeAction =
  | 'fix_ci'
  | 'resolve_merge_conflicts'
  | 'respond_to_reviewers'

/** The agent merge actions, in display order. */
export const agentMergeActions: ReadonlyArray<AgentMergeAction> = [
  'fix_ci',
  'resolve_merge_conflicts',
  'respond_to_reviewers',
]

/** Get the user-facing label for an agent merge action, matching GitHub.com. */
export function getAgentMergeActionLabel(action: AgentMergeAction): string {
  switch (action) {
    case 'fix_ci':
      return 'Fix failed Actions workflows'
    case 'resolve_merge_conflicts':
      return 'Resolve merge conflicts'
    case 'respond_to_reviewers':
      return 'Address review feedback'
  }
}

/** A pull request's enabled Copilot agent merge enrollment. */
export interface IAgentMergeEnrollment {
  /** The saved actions Desktop knows, in display order. */
  readonly actions: ReadonlyArray<AgentMergeAction>
  /** Saved actions Desktop doesn't know, which it must preserve. */
  readonly unknownActions: ReadonlyArray<string>
  /** The id of the user who enrolled the pull request. */
  readonly userId: number
}

/** Split an enrollment's saved actions into known and unknown actions. */
export function parseAgentMergeEnrollment(
  enrollment: IAPIAgentMergeEnrollment
): IAgentMergeEnrollment {
  const saved = enrollment.allowed_actions
  return {
    actions: agentMergeActions.filter(a => saved.includes(a)),
    unknownActions: saved.filter(a => !agentMergeActions.some(k => k === a)),
    userId: enrollment.user.id,
  }
}
