// The five x coordinates are fixed. The server uses the same 8-bit transfer table.
export const curveKeys = ['curve_black', 'curve_low', 'curve_mid', 'curve_high', 'curve_white']
export const curveX = [0, 64, 128, 192, 255]
export const curvePresets: Record<string, number[]> = {
  原始: curveX, 通透: [0, 48, 128, 208, 255], 提亮: [0, 94, 160, 212, 255], 柔雾: [22, 79, 135, 192, 239],
}

export function validCurve(values: unknown): values is number[] {
  return Array.isArray(values) && values.length === 5 && values.every(v => Number.isInteger(v) && v >= 0 && v <= 255)
}

export function curveArgs(y: number[]) {
  return { operation: 'curves', ...Object.fromEntries(curveKeys.map((key, i) => [key, y[i]])) }
}

export function curveTable(y: number[]) {
  return Array.from({ length: 256 }, (_, v) => {
    const i = Math.min(3, Math.floor(v / 64))
    const width = curveX[i + 1] - curveX[i]
    return Math.round(((curveX[i + 1] - v) * y[i] + (v - curveX[i]) * y[i + 1]) / width)
  })
}
