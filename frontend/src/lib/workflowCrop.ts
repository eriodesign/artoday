export interface CropBox {
  x: number
  y: number
  width: number
  height: number
}

export interface PixelCropBox {
  x: number
  y: number
  width: number
  height: number
}

export function clamp(value: number, min: number, max: number) {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, value))
}

export function aspectRatioValue(aspect: string) {
  if (aspect === 'free') return null
  const [w, h] = aspect.split(':').map(Number)
  if (!w || !h) return null
  return w / h
}

export function defaultCropBoxForAspect(aspect: string, imageRatio = 4 / 3, baseSize = 82): CropBox {
  const ratio = aspectRatioValue(aspect) ?? imageRatio
  let width = baseSize
  let height = baseSize

  if (ratio > imageRatio) {
    width = baseSize
    height = (width / ratio) * imageRatio
  } else {
    height = baseSize
    width = (height * ratio) / imageRatio
  }

  return {
    x: (100 - width) / 2,
    y: (100 - height) / 2,
    width,
    height,
  }
}

export function sanitizeCropBox(
  value: CropBox | null | undefined,
  aspect: string,
  imageRatio = 4 / 3,
  minSize = 8,
): CropBox {
  const fallback = defaultCropBoxForAspect(aspect, imageRatio)
  const input = value && isFiniteCropBox(value) ? value : fallback
  const width = clamp(input.width, minSize, 100)
  const height = clamp(input.height, minSize, 100)
  return enforceCropAspect({
    x: clamp(input.x, 0, 100 - width),
    y: clamp(input.y, 0, 100 - height),
    width,
    height,
  }, aspect, imageRatio, minSize)
}

export function enforceCropAspect(
  box: CropBox,
  aspect: string,
  imageRatio = 4 / 3,
  minSize = 8,
): CropBox {
  const ratio = aspectRatioValue(aspect)
  if (!ratio || !imageRatio) return clampCropBox(box, minSize)

  const relativeRatio = ratio / imageRatio
  if (!Number.isFinite(relativeRatio) || relativeRatio <= 0) return clampCropBox(box, minSize)

  const centerX = box.x + box.width / 2
  const centerY = box.y + box.height / 2
  let width = box.width
  let height = box.height

  if (width / height > relativeRatio) width = height * relativeRatio
  else height = width / relativeRatio

  if (width > 100) {
    width = 100
    height = width / relativeRatio
  }
  if (height > 100) {
    height = 100
    width = height * relativeRatio
  }

  width = clamp(width, minSize, 100)
  height = clamp(height, minSize, 100)
  return {
    x: clamp(centerX - width / 2, 0, 100 - width),
    y: clamp(centerY - height / 2, 0, 100 - height),
    width,
    height,
  }
}

export function moveCropBox(box: CropBox, dx: number, dy: number): CropBox {
  return {
    ...box,
    x: clamp(box.x + dx, 0, 100 - box.width),
    y: clamp(box.y + dy, 0, 100 - box.height),
  }
}

export function resizeCropBox(
  box: CropBox,
  corner: 'nw' | 'ne' | 'sw' | 'se',
  dx: number,
  dy: number,
  aspect: string,
  imageRatio = 4 / 3,
  minSize = 8,
): CropBox {
  const ratio = aspectRatioValue(aspect)
  if (!ratio) return resizeFreeCropBox(box, corner, dx, dy, minSize)

  const relativeRatio = ratio / imageRatio
  const east = corner.endsWith('e')
  const south = corner.startsWith('s')
  const anchorX = east ? box.x : box.x + box.width
  const anchorY = south ? box.y : box.y + box.height
  const pointerX = clamp(east ? box.x + box.width + dx : box.x + dx, 0, 100)
  const pointerY = clamp(south ? box.y + box.height + dy : box.y + dy, 0, 100)
  const maxWidth = Math.max(minSize, east ? 100 - anchorX : anchorX)
  const maxHeight = Math.max(minSize, south ? 100 - anchorY : anchorY)
  const desiredWidth = clamp(Math.abs(pointerX - anchorX), minSize, maxWidth)
  const desiredHeight = clamp(Math.abs(pointerY - anchorY), minSize, maxHeight)
  let width = desiredWidth / desiredHeight > relativeRatio
    ? desiredHeight * relativeRatio
    : desiredWidth
  let height = width / relativeRatio

  if (height > maxHeight) {
    height = maxHeight
    width = height * relativeRatio
  }

  width = clamp(width, minSize, maxWidth)
  height = clamp(height, minSize, maxHeight)

  return {
    x: east ? anchorX : anchorX - width,
    y: south ? anchorY : anchorY - height,
    width,
    height,
  }
}

export function cropBoxToPixels(box: CropBox, sourceWidth: number, sourceHeight: number): PixelCropBox {
  const x = clamp(Math.round((box.x / 100) * sourceWidth), 0, Math.max(0, sourceWidth - 1))
  const y = clamp(Math.round((box.y / 100) * sourceHeight), 0, Math.max(0, sourceHeight - 1))
  const width = Math.max(1, Math.min(
    sourceWidth - x,
    Math.round((box.width / 100) * sourceWidth),
  ))
  const height = Math.max(1, Math.min(
    sourceHeight - y,
    Math.round((box.height / 100) * sourceHeight),
  ))
  return { x, y, width, height }
}

export function boxesClose(a: CropBox, b: CropBox, epsilon = 0.5) {
  return (
    Math.abs(a.x - b.x) < epsilon &&
    Math.abs(a.y - b.y) < epsilon &&
    Math.abs(a.width - b.width) < epsilon &&
    Math.abs(a.height - b.height) < epsilon
  )
}

function isFiniteCropBox(value: CropBox) {
  return (
    Number.isFinite(value.x) &&
    Number.isFinite(value.y) &&
    Number.isFinite(value.width) &&
    Number.isFinite(value.height)
  )
}

function clampCropBox(box: CropBox, minSize: number): CropBox {
  const width = clamp(box.width, minSize, 100)
  const height = clamp(box.height, minSize, 100)
  return {
    x: clamp(box.x, 0, 100 - width),
    y: clamp(box.y, 0, 100 - height),
    width,
    height,
  }
}

function resizeFreeCropBox(
  box: CropBox,
  corner: 'nw' | 'ne' | 'sw' | 'se',
  dx: number,
  dy: number,
  minSize: number,
): CropBox {
  let x = box.x
  let y = box.y
  let width = box.width
  let height = box.height

  if (corner.includes('w')) {
    const right = box.x + box.width
    x = clamp(box.x + dx, 0, right - minSize)
    width = right - x
  } else {
    width = clamp(box.width + dx, minSize, 100 - box.x)
  }

  if (corner.includes('n')) {
    const bottom = box.y + box.height
    y = clamp(box.y + dy, 0, bottom - minSize)
    height = bottom - y
  } else {
    height = clamp(box.height + dy, minSize, 100 - box.y)
  }

  return { x, y, width, height }
}
