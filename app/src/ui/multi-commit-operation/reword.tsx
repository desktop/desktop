import { MultiCommitOperationKind } from '../../models/multi-commit-operation'
import { BaseRebase } from './base-rebase'

export abstract class Reword extends BaseRebase {
  protected conflictDialogOperationPrefix = 'rewording a commit on'
  protected rebaseKind = MultiCommitOperationKind.Reword

  protected onBeginOperation = () => {
    const { repository, dispatcher, state } = this.props
    const { operationDetail, targetBranch, originalBranchTip } = state

    if (
      operationDetail.kind !== MultiCommitOperationKind.Reword ||
      targetBranch === null ||
      originalBranchTip === null
    ) {
      this.endFlowInvalidState()
      return
    }

    const { targetCommit, lastRetainedCommitRef, commitContext } =
      operationDetail

    return dispatcher.reword(
      repository,
      targetCommit,
      lastRetainedCommitRef,
      commitContext,
      true,
      {
        branchName: targetBranch.name,
        headSha: originalBranchTip,
      }
    )
  }
}
