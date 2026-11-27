import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Crosshair,
  Eye,
  EyeOff,
  ImagePlus,
  SquareDashedMousePointer,
  Trash2,
  X,
} from 'lucide-react';
import type { ClickPoint, NormalizedRect } from '../shared/types';

interface MaskingCanvasProps {
  imageBlob: Blob;
  stepNumber: number;
  clickPoint: ClickPoint | null;
  showClickMarker: boolean;
  autoMaskedCount: number;
  manualRedactionCount: number;
  onApplyMask: (rect: NormalizedRect) => Promise<void>;
  onToggleClickMarker: (show: boolean) => Promise<void>;
  onReplaceImage: (file: File) => Promise<void>;
  onRemoveImage: () => Promise<void>;
}

export const MaskingCanvas: React.FC<MaskingCanvasProps> = ({
  imageBlob,
  stepNumber,
  clickPoint,
  showClickMarker,
  autoMaskedCount,
  manualRedactionCount,
  onApplyMask,
  onToggleClickMarker,
  onReplaceImage,
  onRemoveImage,
}) => {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [isMaskMode, setIsMaskMode] = useState(false);
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const [pendingRect, setPendingRect] = useState<NormalizedRect | null>(null);
  const [applying, setApplying] = useState(false);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const url = URL.createObjectURL(imageBlob);
    setObjectUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [imageBlob]);

  const getRelativeCoords = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = stageRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    return { x, y };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isMaskMode || e.button !== 0) return;
    const pt = getRelativeCoords(e);
    if (!pt) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragStart(pt);
    setPendingRect({ xRatio: pt.x, yRatio: pt.y, widthRatio: 0, heightRatio: 0 });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isMaskMode || !dragStart) return;
    const pt = getRelativeCoords(e);
    if (!pt) return;
    const xRatio = Math.min(dragStart.x, pt.x);
    const yRatio = Math.min(dragStart.y, pt.y);
    const widthRatio = Math.abs(pt.x - dragStart.x);
    const heightRatio = Math.abs(pt.y - dragStart.y);
    setPendingRect({ xRatio, yRatio, widthRatio, heightRatio });
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStart) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore if pointer capture already released
    }
    setDragStart(null);
    if (pendingRect && (pendingRect.widthRatio < 0.01 || pendingRect.heightRatio < 0.01)) {
      setPendingRect(null);
    }
  };

  const handleApply = async () => {
    if (!pendingRect || applying) return;
    setApplying(true);
    try {
      await onApplyMask(pendingRect);
      setPendingRect(null);
      setIsMaskMode(false);
    } finally {
      setApplying(false);
    }
  };

  useEffect(() => {
    if (!isMaskMode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPendingRect(null);
        setDragStart(null);
        setIsMaskMode(false);
      } else if (e.key === 'Enter' && pendingRect && !applying) {
        e.preventDefault();
        void handleApply();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isMaskMode, pendingRect, applying]);

  const totalMasks = autoMaskedCount + manualRedactionCount;

  return (
    <div className="space-y-3">
      {/* Screenshot Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setIsMaskMode((prev) => !prev);
              setPendingRect(null);
              setDragStart(null);
            }}
            aria-pressed={isMaskMode}
            className={`h-9 px-3 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
              isMaskMode
                ? 'bg-[#6D28D9] text-white hover:bg-[#5B21B6]'
                : 'bg-white border border-[#E5E2F0] text-[#131A36] hover:bg-[#F3F1FA]'
            }`}
          >
            <SquareDashedMousePointer className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{isMaskMode ? 'Drawing mask…' : 'Mask region'}</span>
          </button>

          {clickPoint && (
            <button
              type="button"
              onClick={() => void onToggleClickMarker(!showClickMarker)}
              className="h-9 px-3 rounded-lg bg-white border border-[#E5E2F0] hover:bg-[#F3F1FA] text-xs font-medium text-[#131A36] flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
            >
              {showClickMarker ? (
                <Eye className="w-3.5 h-3.5 text-[#6D28D9]" aria-hidden="true" />
              ) : (
                <EyeOff className="w-3.5 h-3.5 text-[#565B73]" aria-hidden="true" />
              )}
              <span>Click marker</span>
            </button>
          )}

          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) {
                void onReplaceImage(file);
              }
              e.target.value = '';
            }}
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="h-9 px-3 rounded-lg bg-white border border-[#E5E2F0] hover:bg-[#F3F1FA] text-xs font-medium text-[#131A36] flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
          >
            <ImagePlus className="w-3.5 h-3.5 text-[#565B73]" aria-hidden="true" />
            <span>Replace image</span>
          </button>

          <button
            type="button"
            onClick={() => void onRemoveImage()}
            className="h-9 px-3 rounded-lg bg-white border border-[#E5E2F0] hover:bg-[#FEF2F2] hover:border-[#FECACA] hover:text-[#B91C1C] text-xs font-medium text-[#565B73] flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
          >
            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Remove</span>
          </button>
        </div>

        <div className="text-xs text-[#565B73] flex items-center gap-2 tabular-nums">
          <span>
            {totalMasks > 0
              ? `${totalMasks} ${totalMasks === 1 ? 'area' : 'areas'} masked in pixels`
              : 'Preview reflects exported image'}
          </span>
        </div>
      </div>

      {/* Pending Mask Confirmation Bar */}
      {isMaskMode && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-lg bg-[#EDE9FE]/60 border border-[#DDD6FE] text-xs text-[#131A36]">
          <span className="flex items-center gap-1.5 font-medium">
            <Crosshair className="w-3.5 h-3.5 text-[#6D28D9]" aria-hidden="true" />
            {pendingRect
              ? 'Mask region selected. Apply to permanently overwrite the image pixels.'
              : 'Drag a rectangle over any sensitive area on the screenshot.'}
          </span>
          <div className="flex items-center gap-2">
            {pendingRect && (
              <button
                type="button"
                disabled={applying}
                onClick={() => void handleApply()}
                className="h-8 px-3 rounded-md bg-[#6D28D9] hover:bg-[#5B21B6] text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap disabled:opacity-50"
              >
                <Check className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{applying ? 'Applying…' : 'Apply mask to image'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setPendingRect(null);
                setIsMaskMode(false);
              }}
              className="h-8 px-2.5 rounded-md bg-white border border-[#E5E2F0] hover:bg-[#F3F1FA] text-xs font-medium text-[#131A36] flex items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Cancel</span>
            </button>
          </div>
        </div>
      )}

      {/* Interactive Image Frame */}
      <div className="rounded-xl border border-[#E5E2F0] bg-[#F3F1FA] p-3">
        <div
          ref={stageRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          className={`relative mx-auto w-full overflow-hidden rounded-lg border border-[#E5E2F0] bg-white select-none ${
            isMaskMode ? 'cursor-crosshair touch-none' : ''
          }`}
        >
          {objectUrl && (
            <img
              src={objectUrl}
              alt={`Step ${stepNumber} screenshot preview`}
              draggable={false}
              className="block w-full h-auto pointer-events-none"
            />
          )}

          {/* Numbered Click Point Indicator (synced with export rendering) */}
          {clickPoint && showClickMarker && (
            <div
              aria-label={`Click marker for step ${stepNumber}`}
              style={{
                left: `${clickPoint.xRatio * 100}%`,
                top: `${clickPoint.yRatio * 100}%`,
              }}
              className="absolute -translate-x-1/2 -translate-y-1/2 pointer-events-none"
            >
              <div className="w-9 h-9 rounded-full bg-[#6D28D9]/25 flex items-center justify-center">
                <div className="w-7 h-7 rounded-full bg-[#6D28D9] text-white border-2 border-white shadow-sm flex items-center justify-center text-xs font-bold tabular-nums">
                  {stepNumber}
                </div>
              </div>
            </div>
          )}

          {/* Temporary drag selection before burning into pixels */}
          {pendingRect && (
            <div
              style={{
                left: `${pendingRect.xRatio * 100}%`,
                top: `${pendingRect.yRatio * 100}%`,
                width: `${pendingRect.widthRatio * 100}%`,
                height: `${pendingRect.heightRatio * 100}%`,
              }}
              className="absolute bg-[#131A36] border-2 border-white shadow-md pointer-events-none"
            />
          )}
        </div>
      </div>
    </div>
  );
};
