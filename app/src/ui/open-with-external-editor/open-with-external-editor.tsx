import * as React from 'react'

import { Dialog, DialogContent, DialogFooter } from '../dialog'
import { Row } from '../lib/row'
import { Select } from '../lib/select'
import { OkCancelButtonGroup } from '../dialog/ok-cancel-button-group'
import { CustomIntegrationForm } from '../preferences/custom-integration-form'
import {
  ICustomIntegration,
  TargetPathArgument,
} from '../../lib/custom-integration'
import { getAvailableEditors } from '../../lib/editors/lookup'
import { detectRepositoryProjectTypes } from '../../lib/editors/project-scanner'
import {
  getSuggestionProjectType,
  suggestEditor,
} from '../../lib/editors/project-editor'
import { ProjectType } from '../../lib/editors/project-types'

const CustomIntegrationValue = 'other'

interface IOpenWithExternalEditorProps {
  /** Path of the selected repository, used only to suggest an editor. */
  readonly repositoryPath: string | null
  readonly onDismissed: () => void
  readonly onOpenWithEditor: (
    editor: string | null,
    customEditor: ICustomIntegration | null
  ) => Promise<void>
}

interface IOpenWithExternalEditorState {
  readonly availableEditors: ReadonlyArray<string>
  readonly selectedEditor: string | null
  readonly useCustomEditor: boolean
  readonly customEditor: ICustomIntegration
  /** Hint shown under the select when an editor was suggested. */
  readonly suggestionHint: string | null
}

export class OpenWithExternalEditor extends React.Component<
  IOpenWithExternalEditorProps,
  IOpenWithExternalEditorState
> {
  public constructor(props: IOpenWithExternalEditorProps) {
    super(props)

    this.state = {
      availableEditors: [],
      selectedEditor: null,
      useCustomEditor: false,
      customEditor: { path: '', arguments: TargetPathArgument },
      suggestionHint: null,
    }
  }

  private unmounted = false
  private userChangedSelection = false

  public async componentDidMount() {
    const editors = await getAvailableEditors()
    if (this.unmounted) {
      return
    }
    const availableEditors = editors.map(e => e.editor)

    // Show the dialog immediately with the existing default; the suggestion
    // (if any) is applied afterwards so detection can never block the dialog.
    this.setState({
      availableEditors,
      selectedEditor: availableEditors.length > 0 ? availableEditors[0] : null,
      useCustomEditor: availableEditors.length === 0,
    })

    await this.applySuggestion(availableEditors)
  }

  public componentWillUnmount() {
    this.unmounted = true
  }

  private async applySuggestion(availableEditors: ReadonlyArray<string>) {
    const { repositoryPath } = this.props
    // TEMP DEBUG: remove before committing
    log.info(`[OpenWith DEBUG] mounted with path=${repositoryPath}`)
    if (repositoryPath === null || availableEditors.length === 0) {
      return
    }

    // detectRepositoryProjectTypes is expected never to reject, but a
    // detection problem must never break the dialog.
    let projectTypes: ReadonlySet<ProjectType>
    try {
      projectTypes = await detectRepositoryProjectTypes(repositoryPath)
    } catch (error) {
      log.warn('Unable to suggest an editor for this repository', error)
      return
    }

    if (this.unmounted || this.userChangedSelection) {
      return
    }

    const suggested = suggestEditor(projectTypes, availableEditors)
    // TEMP DEBUG: remove before committing
    log.info(
      `[OpenWith DEBUG] path=${repositoryPath} types=${[...projectTypes]} ` +
        `editors=${availableEditors} suggested=${suggested}`
    )
    if (suggested === null) {
      return
    }

    const type = getSuggestionProjectType(projectTypes)
    const label =
      type === 'ios' ? 'iOS' : type === 'android' ? 'Android' : '.NET'

    this.setState({
      selectedEditor: suggested,
      useCustomEditor: false,
      suggestionHint: `Suggested for this ${label} project`,
    })
  }

  private onSelectedEditorChanged = (
    event: React.FormEvent<HTMLSelectElement>
  ) => {
    this.userChangedSelection = true
    const value = event.currentTarget.value
    if (value === CustomIntegrationValue) {
      this.setState({ useCustomEditor: true, selectedEditor: null })
    } else {
      this.setState({ useCustomEditor: false, selectedEditor: value })
    }
  }

  private onCustomEditorPathChanged = (path: string, bundleID?: string) => {
    const customEditor: ICustomIntegration = {
      path,
      bundleID,
      arguments: this.state.customEditor.arguments ?? TargetPathArgument,
    }
    this.setState({ customEditor })
  }

  private onCustomEditorArgumentsChanged = (args: string) => {
    const customEditor: ICustomIntegration = {
      ...this.state.customEditor,
      arguments: args,
    }
    this.setState({ customEditor })
  }

  private onSubmit = async () => {
    const { useCustomEditor, selectedEditor, customEditor } = this.state

    if (useCustomEditor) {
      if (!customEditor.path) {
        return
      }
      await this.props.onOpenWithEditor(null, customEditor)
    } else {
      await this.props.onOpenWithEditor(selectedEditor, null)
    }
    this.props.onDismissed()
  }

  private renderEditorSelect() {
    const options = this.state.availableEditors

    return (
      <Select
        label="Select an editor"
        value={
          this.state.useCustomEditor
            ? CustomIntegrationValue
            : this.state.selectedEditor ?? undefined
        }
        onChange={this.onSelectedEditorChanged}
      >
        {options.map(n => (
          <option key={n} value={n}>
            {n}
          </option>
        ))}
        <option key={CustomIntegrationValue} value={CustomIntegrationValue}>
          {__DARWIN__ ? 'Configure Custom Editor…' : 'Configure custom editor…'}
        </option>
      </Select>
    )
  }

  private renderSuggestionHint() {
    const { suggestionHint, useCustomEditor } = this.state
    if (suggestionHint === null || useCustomEditor) {
      return null
    }

    return (
      <Row>
        <p className="suggestion-hint">{suggestionHint}</p>
      </Row>
    )
  }

  private renderCustomEditor() {
    if (!this.state.useCustomEditor) {
      return null
    }

    return (
      <Row>
        <CustomIntegrationForm
          id="custom-editor-open-with"
          path={this.state.customEditor.path ?? ''}
          arguments={this.state.customEditor.arguments}
          onPathChanged={this.onCustomEditorPathChanged}
          onArgumentsChanged={this.onCustomEditorArgumentsChanged}
        />
      </Row>
    )
  }

  public render() {
    const title = __DARWIN__ ? 'Open With…' : 'Open with…'
    const disabled =
      (!this.state.useCustomEditor && this.state.selectedEditor === null) ||
      (this.state.useCustomEditor && !this.state.customEditor.path)

    return (
      <Dialog
        id="open-with-external-editor"
        title={title}
        onDismissed={this.props.onDismissed}
        onSubmit={this.onSubmit}
      >
        <DialogContent>
          <Row>{this.renderEditorSelect()}</Row>
          {this.renderSuggestionHint()}
          {this.renderCustomEditor()}
        </DialogContent>
        <DialogFooter>
          <OkCancelButtonGroup
            okButtonText="Open"
            okButtonDisabled={disabled}
            onCancelButtonClick={this.props.onDismissed}
          />
        </DialogFooter>
      </Dialog>
    )
  }
}
