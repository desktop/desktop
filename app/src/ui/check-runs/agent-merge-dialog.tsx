import * as React from 'react'
import { Dialog, DialogContent, DefaultDialogFooter } from '../dialog'
import { Dispatcher } from '../dispatcher'
import { Account } from '../../models/account'
import { Repository } from '../../models/repository'
import { PullRequest } from '../../models/pull-request'
import { AgentMergeRow } from './ci-check-run-popover'

interface IAgentMergeDialogProps {
  readonly dispatcher: Dispatcher
  readonly repository: Repository
  readonly account: Account
  readonly pullRequest: PullRequest
  readonly onDismissed: () => void
}

/** Enables, updates or disables Agent merge for a pull request. */
export class AgentMergeDialog extends React.Component<IAgentMergeDialogProps> {
  private readonly row = React.createRef<AgentMergeRow>()

  private onDismissed = () => {
    if (this.row.current?.requestDismiss() ?? true) {
      this.props.onDismissed()
    }
  }

  public render() {
    const { pullRequest } = this.props
    return (
      <Dialog
        id="agent-merge"
        title={`Agent merge for #${pullRequest.pullRequestNumber}`}
        onSubmit={this.onDismissed}
        onDismissed={this.onDismissed}
      >
        <DialogContent>
          <AgentMergeRow
            ref={this.row}
            dispatcher={this.props.dispatcher}
            localRepository={this.props.repository}
            account={this.props.account}
            pullRequest={pullRequest}
            onDiscard={this.props.onDismissed}
            isBehindDialog={true}
            inDialog={true}
          />
        </DialogContent>
        <DefaultDialogFooter />
      </Dialog>
    )
  }
}
