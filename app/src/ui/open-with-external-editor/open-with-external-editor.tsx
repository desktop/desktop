import * as React from 'react'

import { Dialog, DialogContent, DialogFooter, DialogError } from '../dialog'
import { Row } from '../lib/row'
import { Select } from '../lib/select'
import { OkCancelButtonGroup } from '../dialog/ok-cancel-button-group'
import { CustomIntegrationForm } from '../preferences/custom-integration-form'
import {
  ICustomIntegration,
  TargetPathArgument,
} from '../../lib/custom-integration'
import { getAvailableEditors } from '../../lib/editors/lookup'
import { Checkbox, CheckboxValue } from '../lib/checkbox'
import { Repository } from '../../models/repository'
import {
  getRepositoryEditor,
  RepositoryEditor,
} from '../../lib/editors/repository-editor'

const CustomIntegrationValue = 'other'
const AutomaticValue = 'automatic'

interface IOpenWithExternalEditorProps {
  readonly repository: Repository
  readonly onDismissed: () => void
  readonly onOpenWithEditor: (
    editor: RepositoryEditor | null,
    remember: boolean
  ) => Promise<void>
}

interface IOpenWithExternalEditorState {
  readonly availableEditors: ReadonlyArray<string>
  readonly selectedEditor: string | null
  readonly useCustomEditor: boolean
  readonly customEditor: ICustomIntegration
  readonly remember: boolean
  readonly loading: boolean
  readonly submitting: boolean
  readonly error?: string
}

export class OpenWithExternalEditor extends React.Component<
  IOpenWithExternalEditorProps,
  IOpenWithExternalEditorState
> {
  private disposed = false

  public constructor(props: IOpenWithExternalEditorProps) {
    super(props)

    this.state = {
      availableEditors: [],
      selectedEditor: null,
      useCustomEditor: false,
      customEditor: { path: '', arguments: TargetPathArgument },
      remember: false,
      loading: true,
      submitting: false,
    }
  }

  public async componentDidMount() {
    try {
      const editors = await getAvailableEditors()
      if (this.disposed) {
        return
      }
      this.setState({ availableEditors: editors.map(e => e.editor) })
      const saved = getRepositoryEditor(this.props.repository)
      this.setState({
        selectedEditor: saved?.kind === 'editor' ? saved.editor : null,
        useCustomEditor: saved?.kind === 'custom',
        customEditor:
          saved?.kind === 'custom'
            ? saved.customEditor
            : this.state.customEditor,
        remember: saved !== null,
        loading: false,
      })
    } catch (error) {
      if (!this.disposed) {
        this.setState({
          loading: false,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
  }

  public componentWillUnmount(): void {
    this.disposed = true
  }

  private onRememberChanged = (event: React.FormEvent<HTMLInputElement>) => {
    this.setState({ remember: event.currentTarget.checked })
  }

  private onSelectedEditorChanged = (
    event: React.FormEvent<HTMLSelectElement>
  ) => {
    const value = event.currentTarget.value
    if (value === CustomIntegrationValue) {
      this.setState({ useCustomEditor: true, selectedEditor: null })
    } else {
      this.setState({
        useCustomEditor: false,
        selectedEditor: value === AutomaticValue ? null : value,
      })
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
    if (this.state.loading || this.state.submitting) {
      return
    }
    const { useCustomEditor, selectedEditor, customEditor, remember } =
      this.state
    this.setState({ submitting: true, error: undefined })
    try {
      if (useCustomEditor && !customEditor.path) {
        throw new Error('Choose a custom editor location.')
      }
      const editor: RepositoryEditor | null = useCustomEditor
        ? { kind: 'custom', customEditor }
        : selectedEditor === null
        ? null
        : { kind: 'editor', editor: selectedEditor }
      await this.props.onOpenWithEditor(editor, remember)
      this.props.onDismissed()
    } catch (error) {
      if (!this.disposed) {
        this.setState({
          submitting: false,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
  }

  private renderEditorSelect() {
    const options = this.state.availableEditors

    return (
      <Select
        label="Select an editor"
        value={
          this.state.useCustomEditor
            ? CustomIntegrationValue
            : this.state.selectedEditor ?? AutomaticValue
        }
        onChange={this.onSelectedEditorChanged}
      >
        <option value={AutomaticValue}>Automatic (project detection)</option>
        {this.state.selectedEditor !== null &&
          !options.includes(this.state.selectedEditor) && (
            <option value={this.state.selectedEditor}>
              {this.state.selectedEditor} (not installed)
            </option>
          )}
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
      this.state.loading ||
      this.state.submitting ||
      (this.state.useCustomEditor && !this.state.customEditor.path)

    return (
      <Dialog
        id="open-with-external-editor"
        title={title}
        onDismissed={this.props.onDismissed}
        onSubmit={this.onSubmit}
      >
        {this.state.error !== undefined && (
          <DialogError>{this.state.error}</DialogError>
        )}
        <DialogContent>
          <Row>{this.renderEditorSelect()}</Row>
          {this.renderCustomEditor()}
          <Row>
            <Checkbox
              label="Remember for this repository"
              value={this.state.remember ? CheckboxValue.On : CheckboxValue.Off}
              onChange={this.onRememberChanged}
              disabled={this.state.submitting}
            />
          </Row>
          <p>
            Automatic uses project detection and your default editor.
            Remembering Automatic clears this repository's saved editor.
          </p>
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
