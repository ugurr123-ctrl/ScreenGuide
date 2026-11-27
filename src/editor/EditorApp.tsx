import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Copy,
  Download,
  FileText,
  ImagePlus,
  Plus,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { BrandMark } from '../components/BrandMark';
import { MaskingCanvas } from './MaskingCanvas';
import {
  buildSafeFilename,
  exportGuideToHtml,
  exportGuideToMarkdown,
} from '../shared/exporter';
import {
  burnManualRedactionIntoBlob,
  renderExportImageDataUrl,
} from '../shared/image-processor';
import { getScreenshotBlob, saveScreenshotBlob } from '../shared/media-db';
import {
  appendStepToGuide,
  createGuide,
  createId,
  deleteGuide,
  deleteStep,
  getGuides,
  reorderStep,
  subscribeStorageChanges,
  updateGuideMetadata,
  updateStep,
} from '../shared/storage';
import type { GuideRecord, NormalizedRect, ScreenshotStatus, StepRecord } from '../shared/types';

function formatRelativeDate(ts: number): string {
  try {
    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }).format(new Date(ts));
  } catch {
    return '';
  }
}

function describeScreenshotStatus(step: StepRecord): string {
  if (step.screenshotId) {
    const masks = step.autoMaskedCount + step.manualRedactionCount;
    return masks > 0 ? `Masked screenshot (${masks})` : 'Screenshot';
  }
  switch (step.screenshotStatus) {
    case 'disabled':
      return 'Text only';
    case 'skipped_navigation':
      return 'Image skipped during navigation';
    case 'skipped_unverified_mask':
      return 'Image skipped for privacy';
    case 'skipped_tab_mismatch':
      return 'Image skipped (tab changed)';
    case 'skipped_rate_limit':
      return 'Image skipped (rapid click)';
    default:
      return 'No screenshot';
  }
}

function emptyImageExplanation(status: ScreenshotStatus): string {
  switch (status) {
    case 'disabled':
      return 'Screenshot capture was disabled during recording. You can add a local image below if needed.';
    case 'skipped_navigation':
      return 'The page started navigating right after this click, so the screenshot was skipped to prevent capturing the wrong page.';
    case 'skipped_unverified_mask':
      return 'Sensitive fields could not be reliably verified for masking on this frame, so the screenshot was skipped to protect private data.';
    case 'skipped_rate_limit':
      return 'This click occurred rapidly during Chrome capture rate limiting. The step text was preserved and you can attach an image below.';
    case 'skipped_tab_mismatch':
      return 'The source tab could not be verified at capture time, so no screenshot was attached.';
    default:
      return 'No screenshot is attached to this step yet. Upload a PNG, JPEG, or WebP image to include and mask it.';
  }
}

interface EditorAppProps {
  initialGuideId?: string | null;
  embedded?: boolean;
}

export const EditorApp: React.FC<EditorAppProps> = ({
  initialGuideId = null,
  embedded = false,
}) => {
  const [guides, setGuides] = useState<GuideRecord[]>([]);
  const [selectedGuideId, setSelectedGuideId] = useState<string | null>(initialGuideId);
  const [selectedStepId, setSelectedStepId] = useState<string | null>(null);
  const [selectedImageBlob, setSelectedImageBlob] = useState<Blob | null>(null);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<{ tone: 'info' | 'error'; text: string } | null>(null);
  const [copiedMd, setCopiedMd] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [confirmDeleteGuideId, setConfirmDeleteGuideId] = useState<string | null>(null);

  const uploadEmptyInputRef = useRef<HTMLInputElement | null>(null);
  const pendingLocalWritesRef = useRef(0);

  const showNotice = useCallback((text: string, tone: 'info' | 'error' = 'info') => {
    setNotice({ tone, text });
  }, []);

  const loadGuides = useCallback(async (preferGuideId?: string | null) => {
    const list = await getGuides();
    setGuides(list);
    setSelectedGuideId((prev) => {
      if (preferGuideId && list.some((g) => g.id === preferGuideId)) {
        return preferGuideId;
      }
      if (prev && list.some((g) => g.id === prev)) {
        return prev;
      }
      return list[0]?.id ?? null;
    });
    setLoading(false);
  }, []);

  useEffect(() => {
    let urlGuideId = initialGuideId;
    if (!urlGuideId && typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      urlGuideId = params.get('guideId');
    }
    void loadGuides(urlGuideId);

    const unsubscribe = subscribeStorageChanges(() => {
      if (pendingLocalWritesRef.current > 0) return;
      void loadGuides();
    });
    return unsubscribe;
  }, [initialGuideId, loadGuides]);

  const selectedGuide = useMemo(
    () => guides.find((g) => g.id === selectedGuideId) ?? null,
    [guides, selectedGuideId]
  );

  useEffect(() => {
    if (!selectedGuide) {
      setSelectedStepId(null);
      return;
    }
    setSelectedStepId((prev) => {
      if (prev && selectedGuide.steps.some((s) => s.id === prev)) {
        return prev;
      }
      return selectedGuide.steps[0]?.id ?? null;
    });
  }, [selectedGuide]);

  const selectedStep = useMemo(
    () => selectedGuide?.steps.find((s) => s.id === selectedStepId) ?? null,
    [selectedGuide, selectedStepId]
  );

  const selectedStepIndex = useMemo(() => {
    if (!selectedGuide || !selectedStep) return -1;
    return selectedGuide.steps.findIndex((s) => s.id === selectedStep.id);
  }, [selectedGuide, selectedStep]);

  useEffect(() => {
    let cancelled = false;
    const shotId = selectedStep?.screenshotId;
    if (!shotId) {
      setSelectedImageBlob(null);
      return;
    }
    void getScreenshotBlob(shotId)
      .then((blob) => {
        if (!cancelled) {
          setSelectedImageBlob(blob);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setSelectedImageBlob(null);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [selectedStep?.screenshotId, selectedStep?.manualRedactionCount]);

  const handleCreateGuide = async () => {
    const created = await createGuide({ title: 'Untitled Guide', status: 'draft' });
    await loadGuides(created.id);
    setSelectedStepId(null);
    showNotice('Created a new empty guide.');
  };

  const handleGuideTitleChange = async (title: string) => {
    if (!selectedGuide) return;
    setGuides((prev) =>
      prev.map((g) => (g.id === selectedGuide.id ? { ...g, title } : g))
    );
    pendingLocalWritesRef.current += 1;
    try {
      await updateGuideMetadata(selectedGuide.id, { title });
    } finally {
      pendingLocalWritesRef.current = Math.max(0, pendingLocalWritesRef.current - 1);
    }
  };

  const handleDeleteGuide = async (guideId: string) => {
    await deleteGuide(guideId);
    setConfirmDeleteGuideId(null);
    await loadGuides();
    showNotice('Guide and its local screenshots were deleted.');
  };

  const handleAddStep = async () => {
    if (!selectedGuide) return;
    const res = await appendStepToGuide(selectedGuide.id, {
      id: createId('step'),
      title: 'New step',
      description: '',
      timestamp: Date.now(),
      clickPoint: null,
      screenshotId: null,
      screenshotStatus: 'none',
      autoMaskedCount: 0,
      manualRedactionCount: 0,
      showClickMarker: false,
    });
    if (res) {
      await loadGuides(selectedGuide.id);
      setSelectedStepId(res.step.id);
    }
  };

  const handleStepFieldChange = async (
    stepId: string,
    patch: Partial<Pick<StepRecord, 'title' | 'description' | 'showClickMarker'>>
  ) => {
    if (!selectedGuide) return;
    setGuides((prev) =>
      prev.map((g) =>
        g.id === selectedGuide.id
          ? {
              ...g,
              steps: g.steps.map((s) => (s.id === stepId ? { ...s, ...patch } : s)),
            }
          : g
      )
    );
    pendingLocalWritesRef.current += 1;
    try {
      await updateStep(selectedGuide.id, stepId, patch);
    } finally {
      pendingLocalWritesRef.current = Math.max(0, pendingLocalWritesRef.current - 1);
    }
  };

  const handleReorderStep = async (stepId: string, direction: 'up' | 'down') => {
    if (!selectedGuide) return;
    const updated = await reorderStep(selectedGuide.id, stepId, direction);
    if (updated) {
      setGuides((prev) => prev.map((g) => (g.id === updated.id ? updated : g)));
    }
  };

  const handleDeleteStep = async (stepId: string) => {
    if (!selectedGuide) return;
    const updated = await deleteStep(selectedGuide.id, stepId);
    if (updated) {
      setGuides((prev) => prev.map((g) => (g.id === updated.id ? updated : g)));
      if (selectedStepId === stepId) {
        setSelectedStepId(updated.steps[0]?.id ?? null);
      }
      showNotice('Step and its screenshot were removed.');
    }
  };

  const handleApplyMask = async (rect: NormalizedRect) => {
    if (!selectedGuide || !selectedStep || !selectedImageBlob) return;
    try {
      const redactedBlob = await burnManualRedactionIntoBlob(selectedImageBlob, rect);
      const nextScreenshotId = createId('shot');
      await saveScreenshotBlob(nextScreenshotId, redactedBlob);
      const updated = await updateStep(selectedGuide.id, selectedStep.id, {
        screenshotId: nextScreenshotId,
        screenshotStatus: 'attached',
        manualRedactionCount: selectedStep.manualRedactionCount + 1,
      });
      if (updated) {
        setGuides((prev) => prev.map((g) => (g.id === updated.id ? updated : g)));
        setSelectedImageBlob(redactedBlob);
      }
      showNotice('Mask permanently applied to the screenshot pixels.');
    } catch (err) {
      showNotice(
        err instanceof Error ? err.message : 'Unable to apply mask to screenshot.',
        'error'
      );
    }
  };

  const handleAttachUploadedImage = async (file: File) => {
    if (!selectedGuide || !selectedStep) return;
    if (!file.type.startsWith('image/')) {
      showNotice('Please select a valid PNG, JPEG, or WebP image file.', 'error');
      return;
    }
    const nextScreenshotId = createId('shot');
    await saveScreenshotBlob(nextScreenshotId, file);
    const updated = await updateStep(selectedGuide.id, selectedStep.id, {
      screenshotId: nextScreenshotId,
      screenshotStatus: 'attached',
      autoMaskedCount: 0,
      manualRedactionCount: 0,
      clickPoint: null,
      showClickMarker: false,
    });
    if (updated) {
      setGuides((prev) => prev.map((g) => (g.id === updated.id ? updated : g)));
      setSelectedImageBlob(file);
      showNotice('Screenshot attached to step.');
    }
  };

  const handleRemoveStepImage = async () => {
    if (!selectedGuide || !selectedStep) return;
    const updated = await updateStep(selectedGuide.id, selectedStep.id, {
      screenshotId: null,
      screenshotStatus: 'none',
      autoMaskedCount: 0,
      manualRedactionCount: 0,
    });
    if (updated) {
      setGuides((prev) => prev.map((g) => (g.id === updated.id ? updated : g)));
      setSelectedImageBlob(null);
      showNotice('Screenshot removed from step.');
    }
  };

  const handleCopyMarkdown = async () => {
    if (!selectedGuide) return;
    const md = exportGuideToMarkdown(selectedGuide);
    try {
      await navigator.clipboard.writeText(md);
      setCopiedMd(true);
      showNotice('Guide text copied as Markdown.');
      setTimeout(() => setCopiedMd(false), 2000);
    } catch {
      showNotice('Clipboard access was blocked by the browser.', 'error');
    }
  };

  const handleExportHtml = async () => {
    if (!selectedGuide || exporting) return;
    setExporting(true);
    try {
      const embeddedImages: Record<string, string> = {};
      for (let i = 0; i < selectedGuide.steps.length; i++) {
        const step = selectedGuide.steps[i];
        if (!step.screenshotId) continue;
        const blob = await getScreenshotBlob(step.screenshotId);
        if (!blob) continue;
        embeddedImages[step.id] = await renderExportImageDataUrl(blob, {
          stepNumber: i + 1,
          clickPoint: step.clickPoint,
          showClickMarker: step.showClickMarker,
        });
      }

      const html = exportGuideToHtml(selectedGuide, embeddedImages);
      const fileBlob = new Blob([html], { type: 'text/html;charset=utf-8' });
      const url = URL.createObjectURL(fileBlob);
      const link = document.createElement('a');
      link.href = url;
      link.download = buildSafeFilename(selectedGuide.title, 'html');
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(url), 1000);

      showNotice('Standalone offline HTML guide exported with embedded masked images.');
    } catch (err) {
      showNotice(
        err instanceof Error ? err.message : 'Failed to export HTML guide.',
        'error'
      );
    } finally {
      setExporting(false);
    }
  };

  return (
    <div
      className={`${
        embedded ? 'min-h-[720px] rounded-xl border border-[#E5E2F0] overflow-hidden' : 'min-h-screen'
      } flex bg-[#F8F7FC] text-[#131A36]`}
    >
      {/* Left Sidebar — Guides List */}
      <aside
        aria-label="Saved guides"
        className="w-[272px] shrink-0 bg-white border-r border-[#E5E2F0] flex flex-col"
      >
        <div className="h-16 px-4 flex items-center justify-between border-b border-[#E5E2F0]">
          <div className="flex items-center gap-2.5 min-w-0">
            <BrandMark size={26} />
            <span className="text-sm font-bold tracking-tight text-[#131A36] truncate">
              ScreenGuide
            </span>
          </div>
          <button
            type="button"
            onClick={() => void handleCreateGuide()}
            className="h-8 px-2.5 rounded-lg bg-[#6D28D9] hover:bg-[#5B21B6] text-white text-xs font-semibold flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
            <span>New</span>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-2.5 space-y-1">
          {loading ? (
            <div className="px-3 py-6 text-xs text-[#565B73]">Loading local guides…</div>
          ) : guides.length === 0 ? (
            <div className="px-3 py-8 text-center space-y-2">
              <p className="text-xs font-semibold text-[#131A36]">No guides yet</p>
              <p className="text-xs text-[#565B73] leading-relaxed">
                Start a recording from the toolbar popup or create a guide manually.
              </p>
            </div>
          ) : (
            guides.map((guide) => {
              const isSelected = guide.id === selectedGuideId;
              return (
                <button
                  key={guide.id}
                  type="button"
                  onClick={() => {
                    setSelectedGuideId(guide.id);
                    setConfirmDeleteGuideId(null);
                  }}
                  className={`w-full text-left px-3 py-2.5 rounded-lg transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-[#EDE9FE] text-[#131A36]'
                      : 'hover:bg-[#F8F7FC] text-[#131A36]'
                  }`}
                >
                  <div className="text-sm font-semibold truncate">
                    {guide.title.trim() || 'Untitled Guide'}
                  </div>
                  <div className="mt-1 flex items-center gap-1.5 text-[11px] text-[#565B73] tabular-nums">
                    <span>
                      {guide.steps.length} {guide.steps.length === 1 ? 'step' : 'steps'}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="truncate">{formatRelativeDate(guide.updatedAt)}</span>
                  </div>
                  {guide.status === 'interrupted' && (
                    <div className="mt-1 text-[11px] font-medium text-[#B45309]">
                      Interrupted draft
                    </div>
                  )}
                </button>
              );
            })
          )}
        </div>
      </aside>

      {/* Main Editor Area */}
      <main className="flex-1 min-w-0 flex flex-col">
        {!selectedGuide ? (
          <div className="flex-1 flex items-center justify-center p-10">
            <div className="max-w-md text-center space-y-4">
              <div className="mx-auto w-12 h-12 rounded-xl bg-[#EDE9FE] flex items-center justify-center">
                <FileText className="w-6 h-6 text-[#6D28D9]" aria-hidden="true" />
              </div>
              <div className="space-y-1.5">
                <h1 className="text-xl font-bold tracking-tight text-[#131A36]">
                  Create your first step-by-step guide
                </h1>
                <p className="text-sm text-[#565B73] leading-relaxed">
                  Click the Tavriqelo ScreenGuide icon on any web page to record your clicks
                  locally, or start a manual guide right here. Everything stays on your device.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleCreateGuide()}
                className="h-10 px-5 rounded-lg bg-[#6D28D9] hover:bg-[#5B21B6] text-white text-sm font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-4 h-4" aria-hidden="true" />
                <span>Create blank guide</span>
              </button>
            </div>
          </div>
        ) : (
          <>
            {/* Top Guide Header Bar */}
            <header className="h-16 px-6 bg-white border-b border-[#E5E2F0] flex items-center justify-between gap-4">
              <div className="flex items-center gap-3 min-w-0 flex-1">
                <label htmlFor="sg-guide-title" className="sr-only">
                  Guide title
                </label>
                <input
                  id="sg-guide-title"
                  type="text"
                  value={selectedGuide.title}
                  onChange={(e) => void handleGuideTitleChange(e.target.value)}
                  placeholder="Untitled Guide"
                  className="w-full max-w-lg text-lg font-bold tracking-tight text-[#131A36] bg-transparent border border-transparent hover:border-[#E5E2F0] focus:border-[#6D28D9] focus:bg-white rounded-md px-2 py-1 transition-colors"
                />
                {selectedGuide.status === 'interrupted' && (
                  <span className="text-xs font-medium text-[#B45309] whitespace-nowrap shrink-0">
                    Unfinished draft
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void handleCopyMarkdown()}
                  className="h-9 px-3.5 rounded-lg bg-white border border-[#E5E2F0] hover:bg-[#F3F1FA] text-xs font-semibold text-[#131A36] flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
                >
                  {copiedMd ? (
                    <Check className="w-3.5 h-3.5 text-[#16A34A]" aria-hidden="true" />
                  ) : (
                    <Copy className="w-3.5 h-3.5 text-[#565B73]" aria-hidden="true" />
                  )}
                  <span>{copiedMd ? 'Copied Markdown' : 'Copy Markdown'}</span>
                </button>

                <button
                  type="button"
                  disabled={exporting}
                  onClick={() => void handleExportHtml()}
                  className="h-9 px-4 rounded-lg bg-[#6D28D9] hover:bg-[#5B21B6] disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{exporting ? 'Exporting…' : 'Export HTML'}</span>
                </button>

                {confirmDeleteGuideId === selectedGuide.id ? (
                  <div className="flex items-center gap-1.5 pl-1">
                    <button
                      type="button"
                      onClick={() => void handleDeleteGuide(selectedGuide.id)}
                      className="h-9 px-3 rounded-lg bg-[#DC2626] hover:bg-[#B91C1C] text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
                    >
                      Confirm delete
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteGuideId(null)}
                      className="h-9 px-2.5 rounded-lg bg-white border border-[#E5E2F0] text-xs font-medium text-[#565B73] cursor-pointer whitespace-nowrap"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    aria-label="Delete guide"
                    onClick={() => setConfirmDeleteGuideId(selectedGuide.id)}
                    className="h-9 w-9 rounded-lg bg-white border border-[#E5E2F0] hover:bg-[#FEF2F2] hover:border-[#FECACA] hover:text-[#B91C1C] text-[#565B73] flex items-center justify-center transition-colors cursor-pointer shrink-0"
                  >
                    <Trash2 className="w-4 h-4" aria-hidden="true" />
                  </button>
                )}
              </div>
            </header>

            {/* Feedback Banner */}
            {notice && (
              <div
                role="status"
                aria-live="polite"
                className={`px-6 py-2.5 text-xs font-medium flex items-center justify-between border-b ${
                  notice.tone === 'error'
                    ? 'bg-[#FEF2F2] text-[#991B1B] border-[#FECACA]'
                    : 'bg-[#EDE9FE]/55 text-[#2D2A4A] border-[#DDD6FE]'
                }`}
              >
                <span>{notice.text}</span>
                <button
                  type="button"
                  onClick={() => setNotice(null)}
                  className="text-xs underline underline-offset-2 cursor-pointer ml-4"
                >
                  Dismiss
                </button>
              </div>
            )}

            {/* Split Workspace: Steps Column + Large Screenshot Inspector */}
            <div className="flex-1 min-h-0 flex flex-col lg:flex-row">
              {/* Editable Numbered Step List */}
              <section
                aria-label="Guide steps"
                className="w-full lg:w-[360px] shrink-0 border-b lg:border-b-0 lg:border-r border-[#E5E2F0] bg-[#F8F7FC] flex flex-col"
              >
                <div className="px-4 py-3 flex items-center justify-between border-b border-[#E5E2F0]">
                  <h2 className="text-xs font-semibold text-[#565B73] tabular-nums">
                    Steps ({selectedGuide.steps.length})
                  </h2>
                  <button
                    type="button"
                    onClick={() => void handleAddStep()}
                    className="h-8 px-2.5 rounded-md bg-white border border-[#E5E2F0] hover:bg-[#F3F1FA] text-xs font-semibold text-[#131A36] flex items-center gap-1 cursor-pointer whitespace-nowrap"
                  >
                    <Plus className="w-3.5 h-3.5 text-[#6D28D9]" aria-hidden="true" />
                    <span>Add step</span>
                  </button>
                </div>

                <div className="flex-1 overflow-y-auto p-3 space-y-2">
                  {selectedGuide.steps.length === 0 ? (
                    <div className="p-6 text-center rounded-lg bg-white border border-[#E5E2F0] space-y-2">
                      <p className="text-xs font-semibold text-[#131A36]">No steps in this guide</p>
                      <p className="text-xs text-[#565B73]">
                        Add a step manually or record interactions from the extension popup.
                      </p>
                    </div>
                  ) : (
                    selectedGuide.steps.map((step, idx) => {
                      const isActive = step.id === selectedStepId;
                      return (
                        <div
                          key={step.id}
                          className={`rounded-lg border transition-colors ${
                            isActive
                              ? 'bg-white border-[#6D28D9] shadow-xs'
                              : 'bg-white border-[#E5E2F0] hover:border-[#C4B5FD]'
                          }`}
                        >
                          <div className="p-3 flex items-start gap-2.5">
                            <button
                              type="button"
                              onClick={() => setSelectedStepId(step.id)}
                              className="flex-1 min-w-0 text-left flex items-start gap-2.5 cursor-pointer"
                            >
                              <span
                                className={`w-6 h-6 rounded-full text-xs font-bold flex items-center justify-center shrink-0 tabular-nums mt-0.5 ${
                                  isActive
                                    ? 'bg-[#6D28D9] text-white'
                                    : 'bg-[#EDE9FE] text-[#5B21B6]'
                                }`}
                              >
                                {idx + 1}
                              </span>
                              <div className="min-w-0 flex-1">
                                <div className="text-sm font-semibold text-[#131A36] truncate">
                                  {step.title.trim() || 'Click on the page'}
                                </div>
                                {step.description.trim() && (
                                  <p className="mt-0.5 text-xs text-[#565B73] line-clamp-2">
                                    {step.description}
                                  </p>
                                )}
                                <div className="mt-1.5 text-[11px] text-[#565B73]">
                                  {describeScreenshotStatus(step)}
                                </div>
                              </div>
                            </button>

                            <div className="flex flex-col gap-1 shrink-0">
                              <button
                                type="button"
                                aria-label={`Move step ${idx + 1} up`}
                                disabled={idx === 0}
                                onClick={() => void handleReorderStep(step.id, 'up')}
                                className="w-7 h-7 rounded-md border border-[#E5E2F0] bg-white hover:bg-[#F3F1FA] disabled:opacity-35 flex items-center justify-center text-[#131A36] cursor-pointer disabled:cursor-not-allowed"
                              >
                                <ArrowUp className="w-3.5 h-3.5" aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                aria-label={`Move step ${idx + 1} down`}
                                disabled={idx === selectedGuide.steps.length - 1}
                                onClick={() => void handleReorderStep(step.id, 'down')}
                                className="w-7 h-7 rounded-md border border-[#E5E2F0] bg-white hover:bg-[#F3F1FA] disabled:opacity-35 flex items-center justify-center text-[#131A36] cursor-pointer disabled:cursor-not-allowed"
                              >
                                <ArrowDown className="w-3.5 h-3.5" aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                aria-label={`Delete step ${idx + 1}`}
                                onClick={() => void handleDeleteStep(step.id)}
                                className="w-7 h-7 rounded-md border border-[#E5E2F0] bg-white hover:bg-[#FEF2F2] hover:border-[#FECACA] hover:text-[#B91C1C] flex items-center justify-center text-[#565B73] cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </section>

              {/* Selected Step Details & Large Screenshot Workspace */}
              <section
                aria-label="Selected step editor"
                className="flex-1 min-w-0 overflow-y-auto p-6 bg-white"
              >
                {!selectedStep ? (
                  <div className="h-full flex items-center justify-center text-center py-12">
                    <div className="space-y-2 max-w-sm">
                      <p className="text-sm font-semibold text-[#131A36]">Select or add a step</p>
                      <p className="text-xs text-[#565B73]">
                        Choose any step on the left to edit its title, add explanatory notes,
                        or mask sensitive regions in its screenshot.
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className="max-w-4xl mx-auto space-y-6">
                    <div className="flex items-center justify-between gap-4 border-b border-[#E5E2F0] pb-4">
                      <div className="flex items-center gap-3">
                        <span className="w-8 h-8 rounded-full bg-[#6D28D9] text-white text-sm font-bold flex items-center justify-center tabular-nums">
                          {selectedStepIndex + 1}
                        </span>
                        <div>
                          <h3 className="text-sm font-semibold text-[#131A36]">
                            Step {selectedStepIndex + 1}
                          </h3>
                          <p className="text-xs text-[#565B73] tabular-nums">
                            {formatRelativeDate(selectedStep.timestamp)} ·{' '}
                            {describeScreenshotStatus(selectedStep)}
                          </p>
                        </div>
                      </div>
                    </div>

                    {/* Step Title & Description */}
                    <div className="grid grid-cols-1 gap-4">
                      <div>
                        <label
                          htmlFor="sg-step-title"
                          className="block text-xs font-semibold text-[#131A36] mb-1.5"
                        >
                          Step title
                        </label>
                        <input
                          id="sg-step-title"
                          type="text"
                          value={selectedStep.title}
                          onChange={(e) =>
                            void handleStepFieldChange(selectedStep.id, {
                              title: e.target.value,
                            })
                          }
                          placeholder="e.g., Click Settings"
                          className="w-full h-10 px-3 rounded-lg bg-[#F8F7FC] border border-[#E5E2F0] focus:bg-white focus:border-[#6D28D9] text-sm font-medium text-[#131A36]"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor="sg-step-description"
                          className="block text-xs font-semibold text-[#131A36] mb-1.5"
                        >
                          Description (optional)
                        </label>
                        <textarea
                          id="sg-step-description"
                          rows={2}
                          value={selectedStep.description}
                          onChange={(e) =>
                            void handleStepFieldChange(selectedStep.id, {
                              description: e.target.value,
                            })
                          }
                          placeholder="Add helpful context for teammates…"
                          className="w-full px-3 py-2 rounded-lg bg-[#F8F7FC] border border-[#E5E2F0] focus:bg-white focus:border-[#6D28D9] text-sm text-[#131A36] resize-y"
                        />
                      </div>
                    </div>

                    {/* Screenshot Preview & Pixel Masking Canvas */}
                    <div className="space-y-2">
                      <h4 className="text-xs font-semibold text-[#131A36]">Screenshot</h4>
                      {selectedImageBlob ? (
                        <MaskingCanvas
                          imageBlob={selectedImageBlob}
                          stepNumber={selectedStepIndex + 1}
                          clickPoint={selectedStep.clickPoint}
                          showClickMarker={selectedStep.showClickMarker}
                          autoMaskedCount={selectedStep.autoMaskedCount}
                          manualRedactionCount={selectedStep.manualRedactionCount}
                          onApplyMask={handleApplyMask}
                          onToggleClickMarker={(show) =>
                            handleStepFieldChange(selectedStep.id, { showClickMarker: show })
                          }
                          onReplaceImage={handleAttachUploadedImage}
                          onRemoveImage={handleRemoveStepImage}
                        />
                      ) : (
                        <div className="rounded-xl border border-dashed border-[#C4B5FD] bg-[#F8F7FC] p-8 text-center space-y-3">
                          <div className="mx-auto w-10 h-10 rounded-lg bg-white border border-[#E5E2F0] flex items-center justify-center">
                            {selectedStep.screenshotStatus === 'skipped_unverified_mask' ? (
                              <ShieldAlert
                                className="w-5 h-5 text-[#B45309]"
                                aria-hidden="true"
                              />
                            ) : (
                              <ImagePlus
                                className="w-5 h-5 text-[#6D28D9]"
                                aria-hidden="true"
                              />
                            )}
                          </div>
                          <p className="text-xs text-[#565B73] max-w-md mx-auto leading-relaxed">
                            {emptyImageExplanation(selectedStep.screenshotStatus)}
                          </p>
                          <input
                            ref={uploadEmptyInputRef}
                            type="file"
                            accept="image/png,image/jpeg,image/webp"
                            className="hidden"
                            onChange={(e) => {
                              const file = e.target.files?.[0];
                              if (file) {
                                void handleAttachUploadedImage(file);
                              }
                              e.target.value = '';
                            }}
                          />
                          <button
                            type="button"
                            onClick={() => uploadEmptyInputRef.current?.click()}
                            className="h-9 px-4 rounded-lg bg-white border border-[#E5E2F0] hover:bg-[#EDE9FE]/50 hover:border-[#6D28D9]/40 text-xs font-semibold text-[#131A36] inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <ImagePlus className="w-3.5 h-3.5 text-[#6D28D9]" aria-hidden="true" />
                            <span>Add screenshot</span>
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </section>
            </div>
          </>
        )}
      </main>
    </div>
  );
};
