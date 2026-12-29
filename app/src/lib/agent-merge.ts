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
