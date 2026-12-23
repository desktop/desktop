import * as React from 'react'
import { DialogStackContext } from '../../../src/ui/dialog/dialog'

const topMost = { isTopMost: true }

/**
 * Render wrapper that marks dialogs as the top-most popup.
 *
 * The app opens the top-most dialog with `showModal()`. Without this, a dialog
 * rendered by a test stays closed, so jsdom doesn't render its contents and
 * they can't receive focus.
 */
export const TopMostDialog: React.FunctionComponent = ({ children }) => (
  <DialogStackContext.Provider value={topMost}>
    {children}
  </DialogStackContext.Provider>
)
