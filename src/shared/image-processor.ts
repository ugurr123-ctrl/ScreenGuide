import type { ClickPoint, NormalizedRect, RectBox } from './types';

export const REDACTION_COLOR = '#131A36';
export const MARKER_FILL_COLOR = '#6D28D9';
export const MARKER_RING_COLOR = '#FFFFFF';

export interface PixelPoint {
  x: number;
  y: number;
}

export interface PixelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Maps viewport-relative click coordinates (already accounting for page scroll)
 * onto captured screenshot pixel dimensions using capture-time viewport size
 * and actual bitmap size (works accurately across DPR and zoom levels).
 */
export function mapViewportPointToImage(
  clientX: number,
  clientY: number,
  viewportWidth: number,
  viewportHeight: number,
  imageWidth: number,
  imageHeight: number
): PixelPoint {
  const safeVw = Math.max(1, viewportWidth);
  const safeVh = Math.max(1, viewportHeight);
  const xRatio = Math.max(0, Math.min(1, clientX / safeVw));
  const yRatio = Math.max(0, Math.min(1, clientY / safeVh));
  return {
    x: Math.round(xRatio * imageWidth),
    y: Math.round(yRatio * imageHeight),
  };
}

export function computeClickPointRatio(
  clientX: number,
  clientY: number,
  viewportWidth: number,
  viewportHeight: number
): ClickPoint | null {
  if (
    !Number.isFinite(clientX) ||
    !Number.isFinite(clientY) ||
    !Number.isFinite(viewportWidth) ||
    !Number.isFinite(viewportHeight) ||
    viewportWidth <= 0 ||
    viewportHeight <= 0
  ) {
    return null;
  }
  return {
    xRatio: Math.max(0, Math.min(1, clientX / viewportWidth)),
    yRatio: Math.max(0, Math.min(1, clientY / viewportHeight)),
  };
}

/**
 * Maps a viewport-relative sensitive field bounding box onto captured image pixels
 * with a small opaque safety margin.
 */
export function mapViewportRectToImage(
  rect: RectBox,
  viewportWidth: number,
  viewportHeight: number,
  imageWidth: number,
  imageHeight: number,
  paddingCssPx = 4
): PixelRect | null {
  if (viewportWidth <= 0 || viewportHeight <= 0 || imageWidth <= 0 || imageHeight <= 0) {
    return null;
  }
  const scaleX = imageWidth / viewportWidth;
  const scaleY = imageHeight / viewportHeight;
  const padX = Math.round(paddingCssPx * scaleX);
  const padY = Math.round(paddingCssPx * scaleY);

  const x1 = Math.max(0, Math.floor(rect.x * scaleX) - padX);
  const y1 = Math.max(0, Math.floor(rect.y * scaleY) - padY);
  const x2 = Math.min(imageWidth, Math.ceil((rect.x + rect.width) * scaleX) + padX);
  const y2 = Math.min(imageHeight, Math.ceil((rect.y + rect.height) * scaleY) + padY);

  const width = x2 - x1;
  const height = y2 - y1;
  if (width <= 0 || height <= 0) return null;
  return { x: x1, y: y1, width, height };
}

export function mapNormalizedRectToImage(
  rect: NormalizedRect,
  imageWidth: number,
  imageHeight: number
): PixelRect | null {
  const x1 = Math.max(0, Math.floor(rect.xRatio * imageWidth));
  const y1 = Math.max(0, Math.floor(rect.yRatio * imageHeight));
  const x2 = Math.min(imageWidth, Math.ceil((rect.xRatio + rect.widthRatio) * imageWidth));
  const y2 = Math.min(imageHeight, Math.ceil((rect.yRatio + rect.heightRatio) * imageHeight));
  const width = x2 - x1;
  const height = y2 - y1;
  if (width <= 0 || height <= 0) return null;
  return { x: x1, y: y1, width, height };
}

/**
 * Paints opaque solid redaction rectangles directly onto a 2D canvas context.
 */
export function drawOpaqueMasks(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  rects: PixelRect[],
  fillColor = REDACTION_COLOR
): void {
  ctx.save();
  ctx.globalAlpha = 1;
  ctx.fillStyle = fillColor;
  for (const r of rects) {
    ctx.fillRect(r.x, r.y, r.width, r.height);
  }
  ctx.restore();
}

/**
 * Draws a crisp numbered click marker directly onto the exported screenshot pixels.
 */
export function drawNumberedClickMarker(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  point: ClickPoint,
  stepNumber: number,
  imageWidth: number,
  imageHeight: number
): void {
  const x = Math.round(point.xRatio * imageWidth);
  const y = Math.round(point.yRatio * imageHeight);
  const scale = Math.max(1, Math.min(2.2, imageWidth / 1280));
  const radius = Math.round(18 * scale);

  ctx.save();
  // Outer soft halo
  ctx.beginPath();
  ctx.arc(x, y, radius + Math.round(5 * scale), 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(109, 40, 217, 0.24)';
  ctx.fill();

  // White contrast border
  ctx.beginPath();
  ctx.arc(x, y, radius + Math.round(2.5 * scale), 0, Math.PI * 2);
  ctx.fillStyle = MARKER_RING_COLOR;
  ctx.fill();

  // Tavriqelo purple badge circle
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fillStyle = MARKER_FILL_COLOR;
  ctx.fill();

  // Step number label
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `700 ${Math.round(14 * scale)}px "Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(stepNumber), x, y + Math.round(1 * scale));
  ctx.restore();
}

export function dataUrlToBlob(dataUrl: string): Blob {
  const match = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(dataUrl);
  if (!match) {
    throw new Error('Invalid screenshot data URL.');
  }
  const mime = match[1] || 'image/png';
  const isBase64 = Boolean(match[2]);
  const rawPayload = match[3] || '';

  if (isBase64) {
    const binary = atob(rawPayload);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: mime });
  }

  return new Blob([decodeURIComponent(rawPayload)], { type: mime });
}

/**
 * Pre-disk masking used inside the MV3 Service Worker before writing a screenshot Blob
 * to IndexedDB. If sensitive regions exist, they are permanently burned into pixels.
 */
export async function processCapturedScreenshotBeforeDisk(
  dataUrl: string,
  sensitiveRects: RectBox[],
  viewportWidth: number,
  viewportHeight: number
): Promise<{ blob: Blob; maskedCount: number }> {
  const rawBlob = dataUrlToBlob(dataUrl);

  if (sensitiveRects.length === 0) {
    return { blob: rawBlob, maskedCount: 0 };
  }

  if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas === 'undefined') {
    throw new Error('OffscreenCanvas pixel masking is unavailable; skipping unmasked screenshot.');
  }

  const bitmap = await createImageBitmap(rawBlob);
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Failed to acquire OffscreenCanvas 2D context for masking.');
    }

    ctx.drawImage(bitmap, 0, 0);

    const pixelRects: PixelRect[] = [];
    for (const rect of sensitiveRects) {
      const mapped = mapViewportRectToImage(
        rect,
        viewportWidth,
        viewportHeight,
        bitmap.width,
        bitmap.height,
        4
      );
      if (mapped) {
        pixelRects.push(mapped);
      }
    }

    if (pixelRects.length === 0) {
      throw new Error('Detected sensitive regions could not be mapped to image pixels.');
    }

    drawOpaqueMasks(ctx, pixelRects);
    const maskedBlob = await canvas.convertToBlob({ type: 'image/png' });
    return { blob: maskedBlob, maskedCount: pixelRects.length };
  } finally {
    bitmap.close();
  }
}

async function loadBlobAsImageElement(blob: Blob): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(blob);
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Failed to decode screenshot image.'));
    };
    img.src = url;
  });
}

/**
 * Permanently burns a user-drawn opaque redaction rectangle into the screenshot Blob's pixels.
 * The returned Blob has no HTML overlay — the underlying pixels are irrevocably overwritten.
 */
export async function burnManualRedactionIntoBlob(
  sourceBlob: Blob,
  normalizedRect: NormalizedRect,
  fillColor = REDACTION_COLOR
): Promise<Blob> {
  const img = await loadBlobAsImageElement(sourceBlob);
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth || img.width;
  canvas.height = img.naturalHeight || img.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context unavailable for redaction.');
  }

  ctx.drawImage(img, 0, 0);

  const pixelRect = mapNormalizedRectToImage(normalizedRect, canvas.width, canvas.height);
  if (!pixelRect) {
    throw new Error('Selected redaction region is empty.');
  }

  drawOpaqueMasks(ctx, [pixelRect], fillColor);

  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) {
        resolve(blob);
      } else {
        reject(new Error('Failed to encode redacted PNG blob.'));
      }
    }, 'image/png');
  });
}

export async function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Failed to convert image blob to data URL.'));
      }
    };
    reader.onerror = () => reject(reader.error || new Error('FileReader error.'));
    reader.readAsDataURL(blob);
  });
}

/**
 * Renders the final pixel-baked PNG data URL for standalone HTML export,
 * starting from the already pixel-masked Blob and baking the numbered click marker
 * into the pixels if enabled.
 */
export async function renderExportImageDataUrl(
  maskedBlob: Blob,
  options: {
    stepNumber: number;
    clickPoint: ClickPoint | null;
    showClickMarker: boolean;
  }
): Promise<string> {
  if (!options.showClickMarker || !options.clickPoint) {
    return blobToDataUrl(maskedBlob);
  }

  try {
    const img = await loadBlobAsImageElement(maskedBlob);
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth || img.width;
    canvas.height = img.naturalHeight || img.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return blobToDataUrl(maskedBlob);
    }
    ctx.drawImage(img, 0, 0);
    drawNumberedClickMarker(
      ctx,
      options.clickPoint,
      options.stepNumber,
      canvas.width,
      canvas.height
    );
    return canvas.toDataURL('image/png');
  } catch {
    return blobToDataUrl(maskedBlob);
  }
}
