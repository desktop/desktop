import assert from 'node:assert'
import { afterEach, describe, it } from 'node:test'
import * as React from 'react'

import { shell } from '../../../src/lib/app-shell'
import { LinkButton } from '../../../src/ui/lib/link-button'
import {
  extract,
  PathText,
  truncateMid,
  truncatePath,
} from '../../../src/ui/lib/path-text'
import { fireEvent, render, screen } from '../../helpers/ui/render'

const mutableShell = shell as {
  openInBrowser: (url: string) => Promise<boolean>
}
const originalOpenInBrowser = mutableShell.openInBrowser

afterEach(() => {
  mutableShell.openInBrowser = originalOpenInBrowser
})

function createDOMRect(width: number): DOMRect {
  return {
    x: 0,
    y: 0,
    width,
    height: 0,
    top: 0,
    right: width,
    bottom: 0,
    left: 0,
    toJSON: () => ({}),
  }
}

describe('path text and link button surfaces', () => {
  it('truncates text and paths using the exported helpers', () => {
    assert.equal(truncateMid('abcdef', 4), 'a…ef')
    assert.equal(truncateMid('abcdef', 1), '…')
    assert.equal(
      truncatePath(
        __WIN32__ ? 'src\\components\\file.tsx' : 'src/components/file.tsx',
        12
      ),
      __WIN32__ ? 'sr…\\file.tsx' : 'sr…/file.tsx'
    )
    assert.deepEqual(
      extract(
        __WIN32__ ? 'src\\components\\file.tsx' : 'src/components/file.tsx'
      ),
      {
        normalizedFileName: 'file.tsx',
        normalizedDirectory: __WIN32__
          ? 'src\\components\\'
          : 'src/components/',
      }
    )
  })

  it('renders path text without a tooltip when the full path fits', () => {
    const view = render(
      <PathText
        path={
          __WIN32__ ? 'src\\components\\file.tsx' : 'src/components/file.tsx'
        }
        availableWidth={500}
      />
    )

    const dirname = view.container.querySelector('.dirname')
    const filename = view.container.querySelector('.filename')

    assert.equal(
      dirname?.textContent,
      __WIN32__ ? 'src\\components\\' : 'src/components/'
    )
    assert.equal(filename?.textContent, 'file.tsx')
    assert.equal(view.container.querySelector('[role="tooltip"]'), null)
  })

  it('does not exceed React update depth while looking for a fitting truncation', t => {
    const originalGetBoundingClientRect =
      window.Element.prototype.getBoundingClientRect

    t.after(() => {
      window.Element.prototype.getBoundingClientRect =
        originalGetBoundingClientRect
    })

    window.Element.prototype.getBoundingClientRect = function () {
      if (
        this instanceof window.HTMLSpanElement &&
        this.parentElement?.classList.contains('path-text-component')
      ) {
        return createDOMRect(this.textContent === '' ? 0 : 101)
      }

      return originalGetBoundingClientRect.call(this)
    }

    assert.doesNotThrow(() => {
      render(<PathText path={'a'.repeat(1000)} availableWidth={100} />)
    })
  })

  it('treats uri links as links and callback-only links as buttons', async () => {
    const openedUrls: Array<string> = []
    let callbackClicks = 0
    let hoverCount = 0

    mutableShell.openInBrowser = async (url: string) => {
      openedUrls.push(url)
      return true
    }

    function onClick() {
      callbackClicks++
    }

    function onMouseOver() {
      hoverCount++
    }

    render(
      <>
        <LinkButton uri="https://example.com/docs" onMouseOver={onMouseOver}>
          Documentation
        </LinkButton>
        <LinkButton onClick={onClick} ariaLabel="Retry action">
          Retry
        </LinkButton>
        <LinkButton uri="https://example.com/disabled" disabled={true}>
          Disabled link
        </LinkButton>
      </>
    )

    const link = screen.getByRole('link', { name: 'Documentation' })
    const button = screen.getByRole('button', { name: 'Retry action' })
    const disabledLink = screen.getByRole('link', { name: 'Disabled link' })

    fireEvent.mouseOver(link)
    fireEvent.click(link)
    fireEvent.click(button)
    fireEvent.click(disabledLink)

    await Promise.resolve()

    assert.equal(link.getAttribute('href'), 'https://example.com/docs')
    assert.equal(button.getAttribute('role'), 'button')
    assert.equal(hoverCount, 1)
    assert.deepEqual(openedUrls, ['https://example.com/docs'])
    assert.equal(callbackClicks, 1)
  })

  it('does not expose non-browser destinations as anchor hrefs', () => {
    const openedUrls: string[] = []
    mutableShell.openInBrowser = async url => {
      openedUrls.push(url)
      return true
    }
    render(
      <>
        <LinkButton uri="https-test://example.test">Custom protocol</LinkButton>
        <LinkButton uri="file:///tmp/document.txt">Local document</LinkButton>
      </>
    )

    for (const name of ['Custom protocol', 'Local document']) {
      const link = screen.getByRole('link', { name })
      assert.equal(link.getAttribute('href'), '')
      assert.equal(fireEvent.click(link), false)
    }
    assert.deepEqual(openedUrls, [])
  })

  it('activates callback buttons with Space without changing link keyboard behavior', () => {
    let clicks = 0
    const onClick = () => clicks++
    render(
      <>
        <LinkButton onClick={onClick}>Open settings</LinkButton>
        <LinkButton onClick={onClick} disabled={true}>
          Disabled action
        </LinkButton>
        <LinkButton uri="https://example.com" onClick={onClick}>
          Browser link
        </LinkButton>
      </>
    )
    const button = screen.getByRole('button', { name: 'Open settings' })
    assert.equal(fireEvent.keyDown(button, { key: ' ' }), false)
    assert.equal(clicks, 0)
    fireEvent.keyUp(button, { key: ' ' })
    assert.equal(clicks, 1)
    for (const target of [
      screen.getByRole('button', { name: 'Disabled action' }),
      screen.getByRole('link', { name: 'Browser link' }),
    ]) {
      fireEvent.keyDown(target, { key: ' ' })
      fireEvent.keyUp(target, { key: ' ' })
    }
    assert.equal(clicks, 1)
  })
})
