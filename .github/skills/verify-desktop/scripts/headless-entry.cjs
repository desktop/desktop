#!/usr/bin/env node
'use strict'

const Module = require('node:module')
const path = require('node:path')
const electron = require('electron')

const realEntryPoint = process.env.DESKTOP_VERIFY_REAL_ENTRY
if (!realEntryPoint) {
  throw new Error('DESKTOP_VERIFY_REAL_ENTRY env var is required')
}
const realAppDir = path.dirname(realEntryPoint)
const targetWidth =
  Number.parseInt(process.env.DESKTOP_VERIFY_WIDTH || '1280', 10) || 1280
const targetHeight =
  Number.parseInt(process.env.DESKTOP_VERIFY_HEIGHT || '800', 10) || 800

// Hide macOS dock icon immediately before any window or menu is created
try {
  if (
    electron.app &&
    electron.app.dock &&
    typeof electron.app.dock.hide === 'function'
  ) {
    electron.app.dock.hide()
  }
} catch {
  // ignore
}

// Keep app path pointing at the real unpackaged out/ directory and suppress OS dialogs/focus
try {
  electron.app.getAppPath = () => realAppDir
  electron.app.focus = () => {}
  if (typeof electron.app.isInApplicationsFolder === 'function') {
    electron.app.isInApplicationsFolder = () => true
  }
  electron.app.on('ready', () => {
    try {
      electron.app.dock?.hide()
    } catch {
      // ignore
    }
  })
} catch {
  // ignore
}

// Subclass BrowserWindow so every window opens at the exact recording viewport
// from frame 0, stays completely invisible, and still composites frames cleanly
// for screenshots and Playwright video recording on any branch (with or without
// product-side DESKTOP_E2E_HEADLESS hooks).
const OriginalBrowserWindow = electron.BrowserWindow
class HeadlessBrowserWindow extends OriginalBrowserWindow {
  constructor(options = {}) {
    const nextOptions = {
      ...options,
      width: targetWidth,
      height: targetHeight,
      useContentSize: true,
      show: false,
      focusable: false,
      skipTaskbar: true,
      webPreferences: {
        ...(options.webPreferences || {}),
        backgroundThrottling: false,
        paintWhenInitiallyHidden: true,
      },
    }
    super(nextOptions)
    try {
      this.webContents.setBackgroundThrottling(false)
    } catch {
      // ignore
    }
  }

  show() {}
  showInactive() {}
  focus() {}
  moveTop() {}
  setAlwaysOnTop() {}
}

// Isolate main-process clipboard in-memory per Electron process so parallel
// runs never touch the host clipboard (even on branches without E2E IPC hooks).
let virtualClipboardText = ''
const virtualClipboardApi = {
  readText: () => virtualClipboardText,
  writeText: text => {
    virtualClipboardText = String(text ?? '')
  },
  clear: () => {
    virtualClipboardText = ''
  },
}
globalThis.__verifyVirtualClipboard = virtualClipboardApi

const virtualClipboard = new Proxy(electron.clipboard, {
  get(target, prop, receiver) {
    if (prop === 'readText') return virtualClipboardApi.readText
    if (prop === 'writeText') return virtualClipboardApi.writeText
    if (prop === 'clear') return virtualClipboardApi.clear
    const val = Reflect.get(target, prop, receiver)
    return typeof val === 'function' ? val.bind(target) : val
  },
})

const patchedElectron = new Proxy(electron, {
  get(target, prop, receiver) {
    if (prop === 'BrowserWindow') return HeadlessBrowserWindow
    if (prop === 'clipboard') return virtualClipboard
    return Reflect.get(target, prop, receiver)
  },
})

const origLoad = Module._load
Module._load = function patchedLoad(request) {
  if (request === 'electron') {
    return patchedElectron
  }
  return origLoad.apply(this, arguments)
}

require(realEntryPoint)
