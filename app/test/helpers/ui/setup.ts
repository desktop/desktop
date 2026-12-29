import { cleanup } from '@testing-library/react'
import { afterEach } from 'node:test'

class TestResizeObserver {
  public observe() {}

  public unobserve() {}

  public disconnect() {}
}

if (globalThis.ResizeObserver === undefined) {
  Object.assign(globalThis, {
    ResizeObserver: TestResizeObserver,
  })
}

if (typeof window !== 'undefined' && window.ResizeObserver === undefined) {
  Object.assign(window, { ResizeObserver: globalThis.ResizeObserver })
}

if (
  typeof window !== 'undefined' &&
  globalThis.CustomEvent !== window.CustomEvent
) {
  Object.assign(globalThis, {
    CustomEvent: window.CustomEvent,
    Event: window.Event,
  })
}

// jsdom doesn't implement modal dialogs. Without these, a <dialog> rendered by
// a test is never opened, and jsdom keeps it (and everything in it) unrendered,
// which means its contents can't receive focus.
if (typeof HTMLDialogElement !== 'undefined') {
  const dialogPrototype = HTMLDialogElement.prototype
  if (dialogPrototype.showModal === undefined) {
    dialogPrototype.showModal = function (this: HTMLDialogElement) {
      this.open = true
    }
  }
  if (dialogPrototype.show === undefined) {
    dialogPrototype.show = function (this: HTMLDialogElement) {
      this.open = true
    }
  }
  if (dialogPrototype.close === undefined) {
    dialogPrototype.close = function (this: HTMLDialogElement) {
      if (this.open) {
        this.open = false
        this.dispatchEvent(new Event('close'))
      }
    }
  }
}

// Tests don't load the app's stylesheets. Mirror the parts of them that affect
// accessibility semantics: the absolute positioning of `.sr-only` makes those
// elements block-level, which separates their text from adjacent text when
// computing accessible names (see app/styles/ui/_app.scss).
if (
  typeof document !== 'undefined' &&
  document.getElementById('test-ui-styles') === null
) {
  const style = document.createElement('style')
  style.id = 'test-ui-styles'
  style.textContent = '.sr-only { position: absolute; }'
  document.head.appendChild(style)
}

afterEach(() => cleanup())
