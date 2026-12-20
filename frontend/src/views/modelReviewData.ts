// Published comparison samples. Metrics use the original shot boundaries for both tracks.
// All media are public, versioned MP4s. Never embed task identifiers or expiring playback URLs.
// Help media (VITE_HELP_MEDIA_BASE); the review clips are not part of the repository.
export const reviewBase = (import.meta.env.VITE_HELP_MEDIA_BASE || '/help').replace(/\/+$/, '') + '/model-review/16965719c736/'

export interface ReviewClip {
  key: string
  file: string
  model: string
  resolution: string
  charged: number
  quiet: [number, number][]
  mode: '原片' | '同稿' | '修订' | '混合' | '首轮' | '剪辑'
  edit?: { parent: string; label: string; note: string }
  lines?: string[]
  shots: { pitch: (number | null)[]; energy: number[]; motion: number[] }[]
}

interface ReviewScene {
  cast: string
  cuts: number[]
  beats: [number, string][]
  reference: ReviewClip
  takes: ReviewClip[]
}

const script1 = [
  'If you\'re new to wigs and you wanna see what you\'d look like with twists without actually getting your hair done, look how cute this one is right here on my shoulders.',
  'See what I mean about the length? Like if you know me you know I\'m always pushing my hair out of my face, but with this one I can just throw it on and go and it\'s already sitting how I like it.',
  'I mean look at the part and then look how they curl up at the ends when I do that, see?',
  'I didn\'t even think I\'d like \'em this short, but girl, I get it now. I\'m gonna link this one below so you can see the back of it too.',
]

const script2 = [
  'If you\'re new to wearing wigs and you wanna see how you\'d look with twists without sitting for hours,\nthis one right here with the curls on the ends\nis so cute.',
  'So look at where they hit on me. Like if you know me you know I\'m always pushing my hair back out of my face.\nBut I can tuck these right here behind my ear and they actually stay there, even when I move.',
  'Look at how they move when I turn, and then look at the little curls on the ends. They bounce right back into place.',
  'Okay, I really didn\'t think I\'d like them this short.\nBut look at me, I can\'t stop touching them. If you wanna see these on you, I\'ll put the link down below.',
]

const script3 = [
  'If you\'re new to wigs and you\'re kinda wondering what you\'d look like with twists, let me show you this one \'cause the length on this is so good.',
  'You know how I\'m always pushing my hair out of my face? I don\'t even have to do that with these. I just tuck one side behind my ear and I\'m good to go.',
  'And see when I turn my head like this how the little curls at the ends just bounce right back?',
  'Honestly, I didn\'t think I\'d like \'em this short, but look at me. I can\'t stop touching \'em. I\'ll link this one down below.',
]

const script4 = [
  'Wait a second, girl! When\'d you get twists?',
  'Girl, I didn\'t. It\'s a wig, look at the part!',
  'How\'s that a wig?!',
  'Right? Check out the part and the little curls at the ends. Ooh, let me see the back! Girl, you see that bounce?',
  'Want these shoulder length twists? Look right down in that cart!',
]

const script5 = [
  'Hold on girl, those are twists?!',
  'Girl, no, it\'s a wig! Look at this part.',
  'Where\'s the lace?!',
  'Exactly! Look at the hairline and the little curls on the ends. Oh, and they bounce in the back! Baby, you see how they move?',
  'If you like these short little twists go look in that orange cart!',
]

export const scenes: Record<'solo' | 'duo', ReviewScene> = {
  solo: {
    cast: 'Lee',
    cuts: [0, 9.4, 20.5, 26.467],
    beats: [
      [0, '开场'],
      [1.4, '伸手'],
      [2.3, '捏指'],
      [5.6, '转头指肩'],
      [9.4, '俯身拨发'],
      [16, '向下指'],
      [20.5, '甩发'],
      [26.467, '收尾手势'],
    ],
    reference: {
      key: 'soloRef', file: 'solo-source.mp4', model: '原片', mode: '原片',
      resolution: '720 × 1280', charged: 0,
      quiet: [[5.2, 5.54], [8.34, 8.62], [9.24, 9.58], [15.22, 15.7], [29.38, 29.78], [34.48, 34.78]],
      shots: [
        { pitch: [244, 190, 245], energy: [0.39, 2.41, 4.23, 4.95, 5.73, 6.27, 7.23, 8.69], motion: [0.133, 0.9, 1.9, 2.4, 3.033, 4.7, 6.933, 9.233] },
        { pitch: [239, 309, 243], energy: [9.71, 10.49, 11.73, 13.77, 15.11, 15.93, 16.43, 17.01, 18.25, 19.39], motion: [9.567, 10.133, 11.767, 12.533, 13.2, 13.733, 14.4, 15.5, 16.567, 17.333] },
        { pitch: [275, 188, 195], energy: [20.99, 22.03, 23.09, 24.37, 24.97, 25.85], motion: [21.933, 22.467, 25.033, 25.7] },
        { pitch: [259, 247, 192], energy: [27.017, 27.577, 29.237, 29.997, 30.817, 31.517, 32.277], motion: [26.7, 28.267, 29.2, 30.7, 31.633, 32.367, 33.2, 33.933, 34.467] },
      ],
    },
    takes: [
      {
        key: 'wearEdit', file: 'wearEdit.mp4', model: 'Wan 3.0', mode: '剪辑',
        resolution: '720 × 1280', charged: 755,
        edit: { parent: 'wearWan', label: 'Artoday 人工校时', note: '沿用 Wan 3.0 同稿版，调整拨发和甩发的切点，缩短停顿。' },
        lines: script1,
        quiet: [[2.8, 3.06], [5.6, 6.1], [9.06, 9.6], [11, 11.32], [14.9, 15.36], [20.04, 20.5], [24.1, 24.52], [25.36, 25.98], [28.64, 28.96], [29.86, 30.58], [34.22, 34.8]],
        shots: [
          { pitch: [202, 183, 183], energy: [0.47, 1.57, 2.53, 3.15, 3.67, 4.31, 5.43, 6.25, 6.81], motion: [0.233, 1.4, 1.967, 2.7, 3.8, 5.5, 6.267, 7, 8.233, 8.933] },
          { pitch: [250, 205, 195], energy: [9.85, 10.35, 12.07, 12.83, 13.93, 15.43, 16.07, 17.01, 18.21, 18.79], motion: [9.933, 11.367, 11.867, 12.567, 13.233, 14.333, 15.3, 15.833, 16.7, 19.3] },
          { pitch: [263, 225, 303], energy: [20.59, 21.43, 22.37, 23.95, 25.09, 26.05], motion: [20.867, 21.367, 22.133, 22.767, 23.8, 25.467] },
          { pitch: [252, 172, 167], energy: [26.637, 27.157, 27.937, 28.517, 30.657, 31.897, 32.957], motion: [26.867, 27.433, 28, 28.967, 29.7, 30.2, 31.833, 32.733, 33.567] },
        ],
      },
      {
        key: 'wearPaceCut', file: 'wearPaceCut.mp4', model: 'MiniMax H3 + Wan 3.0', mode: '剪辑',
        resolution: '768 × 1344', charged: 567,
        edit: { parent: 'wearPace', label: '混合版缩短停顿', note: '缩短混合版的三处停顿，低音量从 7.12 秒降到 5.42 秒。新增两个切点。' },
        lines: script2,
        quiet: [[3.12, 3.38], [5.24, 5.72], [8.26, 8.54], [9.26, 9.68], [14.54, 15.28], [15.56, 15.84], [20.12, 20.52], [22.32, 22.56], [24.34, 24.68], [26.26, 26.68], [29.04, 29.52], [31.42, 31.7], [32.9, 33.24], [34.34, 34.8]],
        shots: [
          { pitch: [239, 218, 210], energy: [0.53, 2.39, 3.51, 4.09, 4.85, 5.79, 6.51, 8.17, 8.87], motion: [0.533, 1.6, 2.167, 3.233, 3.967, 4.5, 5.367, 5.933, 8.467, 8.967] },
          { pitch: [245, 262, 221], energy: [9.73, 11.59, 12.29, 12.79, 13.75, 15.35, 16.09, 16.75, 17.35, 18.41, 19.27, 19.89], motion: [9.867, 10.567, 11.533, 12.667, 13.333, 14.5, 15.333, 16, 18.467, 19.433] },
          { pitch: [266, 265, 184], energy: [20.97, 22.23, 23.23, 23.91, 24.75, 25.57], motion: [20.7, 22.267, 22.767, 25.033, 25.567, 26.067] },
          { pitch: [206, 264, 205], energy: [27.357, 27.877, 28.957, 30.057, 31.137, 32.317, 32.817, 33.917], motion: [26.967, 27.6, 28.533, 29.167, 30.3, 31.6, 32.967, 33.6, 34.7] },
        ],
      },
      {
        key: 'wearH', file: 'wearH.mp4', model: 'MiniMax H3', mode: '同稿',
        resolution: '768 × 1344', charged: 509,
        lines: script1,
        quiet: [[5.16, 5.58], [6.82, 7.08], [9.06, 9.7], [16.06, 17.2], [18.08, 18.54], [20.18, 20.6], [24.7, 25.14], [30.16, 30.56], [34.54, 34.8]],
        shots: [
          { pitch: [246, 221, 212], energy: [0.43, 1.89, 2.47, 3.75, 4.25, 4.97, 5.79, 7.13, 7.73, 8.33], motion: [0.233, 1.667, 2.2, 2.833, 3.333, 3.833, 5.233, 6.467] },
          { pitch: [233, 191, 215], energy: [9.75, 10.31, 11.51, 12.19, 13.35, 14.57, 15.41, 17.33, 18.99, 19.75], motion: [9.9, 11.467, 12.5, 13.067, 13.867, 19.167, 19.733] },
          { pitch: [287, 224, 266], energy: [20.93, 21.53, 22.41, 24.61, 25.39, 26.07], motion: [21.367, 22.2, 22.9, 23.7, 24.867] },
          { pitch: [183, 258, 208], energy: [26.777, 27.677, 28.797, 30.037, 30.797, 31.337, 31.937, 32.437, 34.037], motion: [26.667, 27.7, 30.533, 32.267, 33.5] },
        ],
      },
      {
        key: 'wearWan', file: 'wearWan.mp4', model: 'Wan 3.0', mode: '同稿',
        resolution: '720 × 1280', charged: 755,
        lines: script1,
        quiet: [[2.54, 2.78], [5.08, 5.52], [8.2, 9.74], [11.12, 11.44], [14.96, 15.42], [20.16, 20.5], [24.1, 24.5], [25.34, 25.96], [28.4, 28.66], [29.48, 31], [33.92, 34.8]],
        shots: [
          { pitch: [199, 202, 174], energy: [0.41, 1.41, 2.29, 2.85, 3.91, 4.91, 5.65, 6.15], motion: [1.267, 1.767, 2.433, 3.433, 5.667, 6.333, 7.4, 8.067] },
          { pitch: [249, 206, 195], energy: [9.99, 12.17, 12.93, 13.99, 15.47, 16.11, 17.03, 18.21, 18.77], motion: [9.6, 10.1, 11.5, 12.667, 13.333, 14.367, 15.367, 16.233] },
          { pitch: [263, 224, 305], energy: [20.59, 21.43, 22.35, 23.93, 25.07, 26.03], motion: [20.867, 21.367, 22.133, 22.767, 23.767, 25.433] },
          { pitch: [252, 173, 261], energy: [26.597, 27.237, 27.757, 28.257, 28.837, 31.057, 32.037, 32.617], motion: [26.8, 27.3, 27.8, 28.833, 29.833, 30.7, 31.967, 32.733, 33.4] },
        ],
      },
      {
        key: 'wearFix', file: 'wearFix.mp4', model: 'MiniMax H3', mode: '修订',
        resolution: '768 × 1344', charged: 524,
        lines: script3,
        quiet: [[3.78, 4.32], [5.1, 5.7], [8.3, 8.86], [9.2, 9.5], [15.54, 16.1], [17.78, 18.06], [20.3, 20.58], [24.2, 24.6], [26.3, 26.74], [30.74, 31.24], [32.52, 33.04]],
        shots: [
          { pitch: [243, 223, 312], energy: [0.53, 1.65, 3.07, 3.67, 4.51, 6.67, 7.33, 8.17, 8.95], motion: [0.433, 1.5, 3.433, 4.033, 4.533, 5.6, 7.167, 8.167, 8.9] },
          { pitch: [259, 260, 255], energy: [9.59, 10.95, 11.71, 12.61, 13.55, 14.13, 14.87, 16.47, 17.41, 18.11, 18.69, 19.47], motion: [9.767, 10.5, 11.9, 12.467, 13.3, 13.867, 15.1, 16.267, 17, 18.133, 19.433, 19.933] },
          { pitch: [270, 218, 269], energy: [20.63, 21.33, 22.25, 24.11, 24.73, 25.25], motion: [21, 23.033, 23.7, 24.533, 25.9] },
          { pitch: [248, 250, 175], energy: [27.097, 27.817, 28.437, 29.417, 30.097, 30.617, 31.437, 32.317, 33.297], motion: [28.8, 29.833, 30.9, 31.4, 32.533, 33.033, 33.8] },
        ],
      },
      {
        key: 'wearPace', file: 'wearPace.mp4', model: 'MiniMax H3 + Wan 3.0', mode: '混合',
        resolution: '768 × 1344', charged: 567,
        lines: script2,
        quiet: [[2.94, 3.18], [4.94, 5.38], [7.82, 8.58], [9.28, 9.64], [14.06, 14.72], [14.98, 16.3], [20.2, 20.52], [22.32, 22.56], [24.34, 24.68], [26.26, 26.66], [28.82, 29.26], [31, 31.92], [31.94, 32.3], [33.4, 33.72]],
        shots: [
          { pitch: [230, 215, 205], energy: [0.49, 2.27, 3.31, 3.85, 4.59, 5.47, 6.15, 6.91, 7.71, 8.63], motion: [0.5, 1.433, 2.6, 3.133, 3.667, 4.3, 5.033, 5.533, 8.7] },
          { pitch: [244, 269, 230], energy: [9.71, 11.39, 12.03, 13.33, 14.79, 16.53, 17.13, 17.67, 18.63, 19.39, 19.97], motion: [9.767, 10.5, 11.3, 12.333, 12.9, 13.967, 14.767, 16.533, 18.733, 19.567] },
          { pitch: [266, 266, 184], energy: [20.97, 22.23, 23.23, 23.91, 24.75, 25.57], motion: [20.7, 22.267, 22.767, 25.033, 25.567, 26.067] },
          { pitch: [206, 270, 210], energy: [27.757, 28.737, 29.737, 30.737, 32.797, 33.317, 34.337], motion: [26.933, 27.433, 28.933, 29.933, 31.233, 32.133, 33.567] },
        ],
      },
      {
        key: 'solo', file: 'Lee-solo.mp4', model: 'MiniMax H3', mode: '首轮',
        resolution: '768 × 1344', charged: 880,
        quiet: [[2.24, 2.56], [4.24, 5.02], [5.58, 6.2], [6.94, 7.2], [9.02, 9.64], [12.24, 12.66], [13.22, 13.82], [16.8, 17.76], [20.24, 20.58], [22.76, 23.02], [25.1, 25.66], [26.48, 27.04], [28.74, 28.98], [32.1, 32.6], [34.42, 34.8]],
        shots: [
          { pitch: [242, 265, 234], energy: [0.55, 1.07, 2.15, 3.01, 4.13, 5.27, 6.35, 7.43, 8.43], motion: [0.367, 1.533, 3.033, 3.767, 4.567, 5.267, 6.167, 8.333] },
          { pitch: [228, 215, 269], energy: [9.69, 10.69, 11.25, 12.75, 13.89, 15.39, 16.63, 17.93, 19.33, 20.01], motion: [9.8, 10.633, 11.2, 11.767, 13, 13.833, 14.4, 17.133, 19.633] },
          { pitch: [312, 233, 281], energy: [21.03, 21.77, 22.27, 23.21, 25.01, 25.79], motion: [21.067, 21.867, 22.767, 25.3] },
          { pitch: [253, 256, 236], energy: [27.317, 27.817, 28.337, 29.577, 30.617, 31.297, 33.297], motion: [26.833, 27.367, 29.133, 30.067, 30.933, 31.867, 32.367, 32.9] },
        ],
      },
    ],
  },
  duo: {
    cast: 'Lee × Amara',
    cuts: [0, 1.833, 4.083, 5.125, 12],
    beats: [
      [0, '进门追问'],
      [1.833, '转身回答'],
      [4.083, '同事追问'],
      [5.125, '发际线特写'],
      [7.7, '展示背面'],
      [8.9, '画外接话'],
      [12, '收尾指向'],
    ],
    reference: {
      key: 'clinicRef', file: 'clinic-source.mp4', model: '原片', mode: '原片',
      resolution: '720 × 1280', charged: 0,
      quiet: [[0, 0.28]],
      shots: [
        { pitch: [465, 448, 370], energy: [0.39, 1.09], motion: [0.583] },
        { pitch: [284, 267, 225], energy: [1.963], motion: [2.042] },
        { pitch: [330, 457, 339], energy: [4.233, 4.753], motion: [4.25] },
        { pitch: [267, 281, 265], energy: [5.215, 6.075, 6.575, 9.175, 9.695, 10.675, 11.215], motion: [7.125, 7.708, 8.375, 10.417] },
        { pitch: [283, 253, 258], energy: [12.73, 13.31, 14.05, 14.89], motion: [12.75, 14.083] },
      ],
    },
    takes: [
      {
        key: 'chatEdit', file: 'chatEdit.mp4', model: 'Wan 3.0 Prime', mode: '剪辑',
        resolution: '720 × 1280', charged: 578,
        edit: { parent: 'chatPrime', label: 'Artoday 人工校时', note: '沿用 Wan 3.0 Prime 修订版，裁掉开头的错误商品字幕，调整停顿和切点。' },
        lines: script4,
        quiet: [[9.54, 10.06], [11.72, 12.02]],
        shots: [
          { pitch: [387, 327, 367], energy: [0.23, 1.49], motion: [0.125] },
          { pitch: [314, 285, 406], energy: [1.963, 3.043, 3.743], motion: [2.708, 3.375, 3.917] },
          { pitch: [325, 447, 337], energy: [4.293, 4.873], motion: [4.583] },
          { pitch: [245, 275, 379], energy: [5.375, 6.375, 8.535, 9.395, 10.475, 11.535], motion: [5.958, 8.792, 9.333, 11.292] },
          { pitch: [272, 255, 218], energy: [12.75, 13.67, 14.27], motion: [12.208, 13.542] },
        ],
      },
      {
        key: 'chatH', file: 'chatH.mp4', model: 'MiniMax H3', mode: '同稿',
        resolution: '768 × 1344', charged: 221,
        lines: script5,
        quiet: [[0, 0.26], [1.44, 1.72], [3.64, 4.3], [8.26, 8.56]],
        shots: [
          { pitch: [463, 413, 357], energy: [0.33, 1.35], motion: [0.458] },
          { pitch: [278, 274, 419], energy: [2.143, 2.803], motion: [2] },
          { pitch: [377, 460, 337], energy: [4.393], motion: [4.333] },
          { pitch: [276, 266, 357], energy: [5.475, 5.995, 6.515, 7.275, 8.695, 9.415, 10.035], motion: [7.875, 8.417, 10.792, 11.625] },
          { pitch: [320, 269, 253], energy: [12.49, 13.03, 13.95, 14.85], motion: [12.458, 13.875] },
        ],
      },
      {
        key: 'chatWan', file: 'chatWan.mp4', model: 'Wan 3.0', mode: '同稿',
        resolution: '720 × 1280', charged: 327,
        lines: script5,
        quiet: [[0, 0.26], [4.26, 5.08], [8.28, 8.56], [10.1, 10.48]],
        shots: [
          { pitch: [472, 430, 355], energy: [0.35, 1.71], motion: [0.375, 1.542] },
          { pitch: [276, 428, 460], energy: [2.043, 2.563, 3.623], motion: [2.25, 3.5] },
          { pitch: [], energy: [], motion: [4.5] },
          { pitch: [268, 287, 280], energy: [5.195, 6.195, 7.155, 8.675, 9.275, 9.795, 10.655], motion: [6.708, 7.208, 7.708, 8.208, 10.417] },
          { pitch: [301, 288, 296], energy: [12.41, 13.01, 13.95, 14.79], motion: [12.667, 14.042] },
        ],
      },
      {
        key: 'chatPrime', file: 'chatPrime.mp4', model: 'Wan 3.0 Prime', mode: '修订',
        resolution: '720 × 1280', charged: 578,
        lines: script4,
        quiet: [[9.14, 9.6], [11.1, 12.02]],
        shots: [
          { pitch: [311, 446, 362], energy: [0.41, 1.07], motion: [0.458] },
          { pitch: [306, 284, 394], energy: [2.343, 3.283, 3.903], motion: [2.167, 2.958, 3.5] },
          { pitch: [436, 435, 346], energy: [4.393, 4.893], motion: [4.208] },
          { pitch: [239, 314, 383], energy: [5.355, 6.255, 8.215, 8.995, 9.975, 10.935], motion: [5.875, 8.417, 8.917, 10.667] },
          { pitch: [274, 256, 0], energy: [12.83, 13.71, 14.29], motion: [12.292, 13.625] },
        ],
      },
      {
        key: 'chatSeed', file: 'chatSeed.mp4', model: 'Seedance 2.5', mode: '修订',
        resolution: '720 × 1280', charged: 2405,
        lines: script4,
        quiet: [[0, 0.24], [4.58, 4.88], [7.94, 8.18], [10.22, 10.52], [11.96, 12.58], [13.8, 14.04]],
        shots: [
          { pitch: [473, 428, 341], energy: [0.35, 1.69], motion: [0.542, 1.583] },
          { pitch: [278, 287, 447], energy: [2.023, 3.983], motion: [1.958, 3.5] },
          { pitch: [230, 0, 0], energy: [], motion: [4.5] },
          { pitch: [222, 347, 297], energy: [5.235, 6.275, 7.155, 8.435, 8.995, 9.555, 11.055], motion: [5.458, 6.292, 7.5, 8.167, 10.375, 11.083] },
          { pitch: [268, 312, 214], energy: [13.11, 13.67, 14.29], motion: [12.5, 14.083] },
        ],
      },
      {
        key: 'clinic', file: 'Lee-clinic.mp4', model: 'Wan 3.0', mode: '首轮',
        resolution: '720 × 1280', charged: 327,
        quiet: [[0, 0.26], [11.7, 12.06]],
        shots: [
          { pitch: [475, 439, 366], energy: [0.81, 1.51], motion: [0.542] },
          { pitch: [282, 295, 225], energy: [1.963, 3.323], motion: [2.125, 2.625] },
          { pitch: [330, 457, 341], energy: [4.233, 4.753], motion: [4.208] },
          { pitch: [254, 269, 262], energy: [5.535, 6.315, 6.835, 7.895, 9.135, 10.075, 10.615], motion: [7.208, 7.708, 8.208, 8.75, 10.417] },
          { pitch: [280, 267, 259], energy: [12.39, 13.01, 14.35, 14.85], motion: [12.5, 14] },
        ],
      },
    ],
  },
}
