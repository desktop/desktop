import * as React from 'react'
import * as Path from 'path'

import { Repository } from '../../models/repository'

import { LinkButton } from '../lib/link-button'
import { getDefaultFileAction } from '../lib/default-file-action'
import { RevealInFileManagerLabel } from '../lib/context-menu'

interface IBinaryFileProps {
  readonly repository: Repository
  readonly path: string
  /**
   * Called when the user requests the default open or reveal action for a
   * binary file.
   */
  readonly onOpenBinaryFile: (fullPath: string) => void
}

/** represents the default view for a file that we cannot render a diff for */
export class BinaryFile extends React.Component<IBinaryFileProps, {}> {
  private open = () => {
    const fullPath = Path.join(this.props.repository.path, this.props.path)
    this.props.onOpenBinaryFile(fullPath)
  }

  public render() {
    const fullPath = Path.join(this.props.repository.path, this.props.path)
    const label =
      getDefaultFileAction(fullPath) === 'reveal'
        ? RevealInFileManagerLabel
        : 'Open file in external program.'

    return (
      <div className="panel binary" id="diff">
        <div className="image-header">This binary file has changed.</div>
        <div className="image-header">
          <LinkButton onClick={this.open}>{label}</LinkButton>
        </div>
      </div>
    )
  }
}
