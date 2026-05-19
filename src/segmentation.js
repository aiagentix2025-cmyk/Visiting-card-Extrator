const IMAGE_FILE = /\.(jpe?g|png|webp)$/i;

export async function splitCardsFromImage(file, options = {}) {
  if (!isSegmentableImage(file)) {
    return [{ file, parentFile: file, cropIndex: 1, cropCount: 1, cropBounds: null, wasSegmented: false }];
  }

  const image = await loadImage(file);
  const components = detectCardComponents(image, options);
  if (components.length < 2) {
    return [{ file, parentFile: file, cropIndex: 1, cropCount: 1, cropBounds: null, wasSegmented: false }];
  }

  const crops = [];
  for (let index = 0; index < components.length; index += 1) {
    const bounds = components[index];
    const cropFile = await cropImageToFile(image, bounds, file.name, index + 1);
    crops.push({
      file: cropFile,
      parentFile: file,
      cropIndex: index + 1,
      cropCount: components.length,
      cropBounds: bounds,
      wasSegmented: true
    });
  }
  return crops;
}

export function isSegmentableImage(file) {
  return file?.type?.startsWith("image/") || IMAGE_FILE.test(file?.name || "");
}

function detectCardComponents(image, options = {}) {
  const maxSide = options.maxSide || 760;
  const scale = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
  const width = Math.max(1, Math.round(image.naturalWidth * scale));
  const height = Math.max(1, Math.round(image.naturalHeight * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.drawImage(image, 0, 0, width, height);
  const data = context.getImageData(0, 0, width, height).data;
  const background = estimateBackground(data, width, height);
  const mask = buildForegroundMask(data, width, height, background);
  const boxes = connectedComponents(mask, width, height)
    .map((box) => expandBox(box, width, height, Math.round(10 * scale)))
    .filter((box) => isLikelyCardBox(box, width, height));

  return mergeBoxes(boxes)
    .filter((box) => isLikelyCardBox(box, width, height))
    .sort((a, b) => (a.y - b.y) || (a.x - b.x))
    .slice(0, options.maxCards || 40)
    .map((box) => ({
      x: Math.max(0, Math.round(box.x / scale)),
      y: Math.max(0, Math.round(box.y / scale)),
      width: Math.min(image.naturalWidth, Math.round(box.width / scale)),
      height: Math.min(image.naturalHeight, Math.round(box.height / scale))
    }));
}

function estimateBackground(data, width, height) {
  const samples = [
    pixelAt(data, width, 4, 4),
    pixelAt(data, width, width - 5, 4),
    pixelAt(data, width, 4, height - 5),
    pixelAt(data, width, width - 5, height - 5)
  ];
  return samples.reduce((avg, pixel) => ({
    r: avg.r + pixel.r / samples.length,
    g: avg.g + pixel.g / samples.length,
    b: avg.b + pixel.b / samples.length
  }), { r: 0, g: 0, b: 0 });
}

function buildForegroundMask(data, width, height, background) {
  const mask = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = (y * width + x) * 4;
      const r = data[index];
      const g = data[index + 1];
      const b = data[index + 2];
      const brightness = (r + g + b) / 3;
      const bgDistance = Math.abs(r - background.r) + Math.abs(g - background.g) + Math.abs(b - background.b);
      const saturation = Math.max(r, g, b) - Math.min(r, g, b);
      if (bgDistance > 42 || brightness < 232 || saturation > 35) mask[y * width + x] = 1;
    }
  }
  return closeMask(mask, width, height, 2);
}

function connectedComponents(mask, width, height) {
  const seen = new Uint8Array(mask.length);
  const boxes = [];
  const queue = [];

  for (let start = 0; start < mask.length; start += 1) {
    if (!mask[start] || seen[start]) continue;
    let minX = width;
    let maxX = 0;
    let minY = height;
    let maxY = 0;
    let area = 0;
    queue.length = 0;
    queue.push(start);
    seen[start] = 1;

    for (let cursor = 0; cursor < queue.length; cursor += 1) {
      const point = queue[cursor];
      const x = point % width;
      const y = Math.floor(point / width);
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
      area += 1;

      for (const next of neighbors(point, x, y, width, height)) {
        if (mask[next] && !seen[next]) {
          seen[next] = 1;
          queue.push(next);
        }
      }
    }

    boxes.push({ x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1, area });
  }

  return boxes;
}

function closeMask(mask, width, height, radius) {
  const dilated = new Uint8Array(mask.length);
  const closed = new Uint8Array(mask.length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (hasMaskNearby(mask, width, height, x, y, radius)) dilated[y * width + x] = 1;
    }
  }
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (allMaskNearby(dilated, width, height, x, y, radius)) closed[y * width + x] = 1;
    }
  }
  return closed;
}

function hasMaskNearby(mask, width, height, x, y, radius) {
  for (let yy = Math.max(0, y - radius); yy <= Math.min(height - 1, y + radius); yy += 1) {
    for (let xx = Math.max(0, x - radius); xx <= Math.min(width - 1, x + radius); xx += 1) {
      if (mask[yy * width + xx]) return true;
    }
  }
  return false;
}

function allMaskNearby(mask, width, height, x, y, radius) {
  for (let yy = Math.max(0, y - radius); yy <= Math.min(height - 1, y + radius); yy += 1) {
    for (let xx = Math.max(0, x - radius); xx <= Math.min(width - 1, x + radius); xx += 1) {
      if (!mask[yy * width + xx]) return false;
    }
  }
  return true;
}

function neighbors(point, x, y, width, height) {
  const result = [];
  if (x > 0) result.push(point - 1);
  if (x < width - 1) result.push(point + 1);
  if (y > 0) result.push(point - width);
  if (y < height - 1) result.push(point + width);
  return result;
}

function expandBox(box, width, height, padding) {
  const x = Math.max(0, box.x - padding);
  const y = Math.max(0, box.y - padding);
  const right = Math.min(width, box.x + box.width + padding);
  const bottom = Math.min(height, box.y + box.height + padding);
  return { x, y, width: right - x, height: bottom - y, area: box.area };
}

function isLikelyCardBox(box, canvasWidth, canvasHeight) {
  const imageArea = canvasWidth * canvasHeight;
  const boxArea = box.width * box.height;
  const ratio = box.width / Math.max(1, box.height);
  const normalizedArea = boxArea / imageArea;
  return normalizedArea >= 0.025
    && normalizedArea <= 0.82
    && box.width >= 80
    && box.height >= 45
    && ratio >= 0.45
    && ratio <= 2.8;
}

function mergeBoxes(boxes) {
  const merged = [];
  for (const box of boxes) {
    const existing = merged.find((candidate) => overlapRatio(candidate, box) > 0.18 || near(candidate, box));
    if (existing) {
      const x = Math.min(existing.x, box.x);
      const y = Math.min(existing.y, box.y);
      const right = Math.max(existing.x + existing.width, box.x + box.width);
      const bottom = Math.max(existing.y + existing.height, box.y + box.height);
      existing.x = x;
      existing.y = y;
      existing.width = right - x;
      existing.height = bottom - y;
      existing.area += box.area;
    } else {
      merged.push({ ...box });
    }
  }
  return merged;
}

function near(a, b) {
  const gapX = Math.max(0, Math.max(a.x, b.x) - Math.min(a.x + a.width, b.x + b.width));
  const gapY = Math.max(0, Math.max(a.y, b.y) - Math.min(a.y + a.height, b.y + b.height));
  return gapX < 12 && gapY < 12;
}

function overlapRatio(a, b) {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  const area = Math.max(0, right - x) * Math.max(0, bottom - y);
  return area / Math.min(a.width * a.height, b.width * b.height);
}

function cropImageToFile(image, bounds, originalName, index) {
  return new Promise((resolve) => {
    const canvas = document.createElement("canvas");
    canvas.width = bounds.width;
    canvas.height = bounds.height;
    const context = canvas.getContext("2d");
    context.drawImage(image, bounds.x, bounds.y, bounds.width, bounds.height, 0, 0, bounds.width, bounds.height);
    canvas.toBlob((blob) => {
      const name = cropName(originalName, index);
      resolve(new File([blob], name, { type: "image/jpeg", lastModified: Date.now() }));
    }, "image/jpeg", 0.9);
  });
}

function cropName(name, index) {
  const extension = name.match(/\.[^.]+$/)?.[0] || ".jpg";
  const base = name.replace(/\.[^.]+$/, "");
  return `${base}-card-${String(index).padStart(2, "0")}${extension === ".png" ? ".jpg" : extension}`;
}

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    const url = URL.createObjectURL(file);
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(`Could not inspect ${file.name} for card boundaries.`));
    };
    image.src = url;
  });
}

function pixelAt(data, width, x, y) {
  const index = (Math.max(0, y) * width + Math.max(0, x)) * 4;
  return { r: data[index], g: data[index + 1], b: data[index + 2] };
}
