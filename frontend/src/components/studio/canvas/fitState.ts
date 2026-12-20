// After an explicit fit (Shift + 1, ⌘0, the dock button) the view keeps fitting when the
// canvas resizes, e.g. a side panel opens, until the user pans or zooms themselves.
let fitted = false

export const canvasFit = {
  mark() { fitted = true },
  clear() { fitted = false },
  get active() { return fitted },
}
