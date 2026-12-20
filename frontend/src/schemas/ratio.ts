// Each entry point defines ratio controls and passes the source ratio according to its endpoint's contract.
export const compactRatioGrid = { widget: 'ratio-grid', columns: 4, density: 'compact' } as const

export const ratioGrid = {
  ...compactRatioGrid,
  automatic: 'auto',
  primary: ['auto', '1:1', '3:4', '4:3', '16:9', '9:16', '4:5', '5:4'],
} as const

export const adjustmentRatioGrid = {
  ...compactRatioGrid,
  automatic: '',
  primary: ['', '1:1', '3:4', '4:3', '16:9', '9:16', '2:3', '3:2'],
} as const
