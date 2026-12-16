import * as React from 'react'
import { shell } from '../../lib/app-shell'
import classNames from 'classnames'
import { Tooltip } from './tooltip'
import { createObservableRef } from './observable-ref'
import { parseHTTPURL } from '../../lib/http-url'

interface ILinkButtonProps {
  /** An HTTP(S) URL to open in the default browser on click. */
  readonly uri?: string

  /** A function to call on click. */
  readonly onClick?: () => void

  /** A function to call when mouse is hovered over */
  readonly onMouseOver?: () => void

  /** A function to call when mouse is moved off */
  readonly onMouseOut?: () => void

  /** CSS classes attached to the component */
  readonly className?: string

  /** The tab index of the anchor element. */
  readonly tabIndex?: number

  /** Disable the link from being clicked */
  readonly disabled?: boolean

  /** title-text or tooltip for the link */
  readonly title?: string

  /** aria-label for the link */
  readonly ariaLabel?: string
}

/**
 * A link component.
 *
 * Provide `children` elements for the title of the rendered hyperlink.
 */
export class LinkButton extends React.Component<ILinkButtonProps, {}> {
  private readonly anchorRef = createObservableRef<HTMLAnchorElement>()

  public render() {
    const href = parseHTTPURL(this.props.uri ?? '')?.href ?? ''
    /**
     * If this component is to open something external like a link, it should
     * have the role of link as is default by the <a> tag. If this component is
     * to be used as a button, it should have the role of button. Otherwise,
     * screen readers may be confused by the results of the click.
     * */
    const role = this.props.uri === undefined ? 'button' : undefined
    const className = classNames('link-button-component', this.props.className)
    const { title } = this.props

    return (
      <a
        ref={this.anchorRef}
        className={className}
        href={href}
        onMouseOver={this.props.onMouseOver}
        onMouseOut={this.props.onMouseOut}
        onFocus={this.props.onMouseOver}
        onBlur={this.props.onMouseOut}
        onClick={this.onClick}
        onKeyDown={this.onKeyDown}
        onKeyUp={this.onKeyUp}
        tabIndex={this.props.tabIndex}
        aria-label={this.props.ariaLabel}
        role={role}
      >
        {title && <Tooltip target={this.anchorRef}>{title}</Tooltip>}
        {this.props.children}
      </a>
    )
  }

  private onKeyDown = (event: React.KeyboardEvent<HTMLAnchorElement>) => {
    if (this.props.uri === undefined && event.key === ' ') {
      event.preventDefault()
    }
  }

  private onKeyUp = (event: React.KeyboardEvent<HTMLAnchorElement>) => {
    if (this.props.uri === undefined && event.key === ' ') {
      event.preventDefault()
      event.currentTarget.click()
    }
  }

  private onClick = (event: React.MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault()

    if (this.props.disabled) {
      return
    }

    const url = parseHTTPURL(this.props.uri ?? '')
    if (url !== null) {
      shell.openInBrowser(url.href)
    }

    const onClick = this.props.onClick
    if (onClick) {
      onClick()
    }
  }
}
