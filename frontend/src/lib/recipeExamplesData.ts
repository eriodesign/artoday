// Example images for app covers, intro pages and help. Only results really
// produced by the app (or the same chain) belong here: never fake examples.
// Apps without an example show a sketch of their output instead.
export interface ExampleData { inputs: string[]; outputs: string[] }

const EX = (name: string) => `/examples/${name}.jpg`

/** Results of real runs, keyed by app id. */
export const GENERATED_EXAMPLES: Record<string, ExampleData> = {}

/** Hand-picked template examples. */
export const HAND_PICKED_EXAMPLES: Record<string, ExampleData> = {}

/** Examples of packaged apps (not canvas templates). Amara is an AI model. */
export const APP_EXAMPLE_DATA: Record<string, ExampleData> = {
  talents: { inputs: [], outputs: [EX('amara-front'), EX('amara-3q-left'), EX('amara-profile-left')] },
}

/** Sign-in contact sheet. */
export const CONTACT_SHEET_DATA: Array<{ src: string; caption: string }> = [
  { src: EX('amara-front'), caption: '正面' },
  { src: EX('amara-3q-left'), caption: '左 3/4' },
  { src: EX('amara-profile-left'), caption: '侧面' },
]

/** Reference frame in the "viral remake" help diagram; empty uses the studio sketch. */
export const HELP_REFERENCE_EXAMPLE = ''
