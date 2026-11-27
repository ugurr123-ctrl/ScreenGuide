import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BrandMark } from './components/BrandMark';
import { EditorApp } from './editor/EditorApp';
import { PopupView, type PopupActions } from './popup/PopupView';
import { CaptureQueue } from './background/capture-queue';
import { RecordingEngine, type ChromeAdapter, type TabInfo } from './background/recording-engine';
import {
  buildStepTitle,
  ClickDeduplicator,
  resolveInteractiveTarget,
} from './shared/click-classifier';
import {
  dataUrlToBlob,
  drawOpaqueMasks,
  mapViewportRectToImage,
} from './shared/image-processor';
import { detectVisibleSensitiveRegions, isSensitiveTarget } from './shared/privacy';
import { DEFAULT_SESSION, DEFAULT_SETTINGS } from './shared/storage';
import type { PopupStateSnapshot, RectBox } from './shared/types';

type PreviewTab = 'sandbox' | 'editor' | 'install';

interface SimulatedTab {
  id: number;
  windowId: number;
  label: string;
  url: string;
  pageVariant: 'workspace' | 'workspace-next' | 'other' | 'chrome-restricted';
}

const INITIAL_TABS: SimulatedTab[] = [
  {
    id: 101,
    windowId: 1,
    label: 'Workspace App',
    url: 'https://app.example.com/settings',
    pageVariant: 'workspace',
  },
  {
    id: 102,
    windowId: 1,
    label: 'Team Notes',
    url: 'https://notes.example.com/weekly',
    pageVariant: 'other',
  },
  {
    id: 103,
    windowId: 1,
    label: 'chrome://settings',
    url: 'chrome://settings',
    pageVariant: 'chrome-restricted',
  },
];

/**
 * Renders a crisp visual PNG representation of the sandbox webpage viewport
 * so live clicks inside the browser preview attach real screenshot Blobs to IndexedDB.
 */
function renderSandboxViewportPng(
  container: HTMLElement,
  tab: SimulatedTab
): { dataUrl: string; width: number; height: number } {
  const rect = container.getBoundingClientRect();
  const width = Math.max(640, Math.round(rect.width));
  const height = Math.max(420, Math.round(rect.height));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return { dataUrl: '', width, height };
  }

  // Background
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, width, height);

  // Subtle top banner inside page
  ctx.fillStyle = '#F8F7FC';
  ctx.fillRect(0, 0, width, 54);
  ctx.fillStyle = '#E5E2F0';
  ctx.fillRect(0, 54, width, 1);

  ctx.fillStyle = '#131A36';
  ctx.font = '700 15px -apple-system, BlinkMacSystemFont, sans-serif';
  ctx.fillText(
    tab.pageVariant === 'workspace-next'
      ? 'Workspace — Billing & Confirmation'
      : 'Workspace — Team Settings',
    24,
    33
  );

  // Draw visual representations of buttons & sensitive inputs at their exact DOM coordinates
  const elements = container.querySelectorAll('button, a, input, [data-screenguide-private]');
  elements.forEach((el) => {
    const r = el.getBoundingClientRect();
    const x = r.left - rect.left;
    const y = r.top - rect.top;
    if (r.width <= 0 || r.height <= 0 || y + r.height < 0 || y > height) return;

    const tag = el.tagName.toLowerCase();
    if (tag === 'button' || tag === 'a') {
      ctx.fillStyle = el.getAttribute('data-variant') === 'primary' ? '#6D28D9' : '#F3F1FA';
      ctx.strokeStyle = '#D5D1E4';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(x, y, r.width, r.height, 8);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = el.getAttribute('data-variant') === 'primary' ? '#FFFFFF' : '#131A36';
      ctx.font = '600 13px -apple-system, BlinkMacSystemFont, sans-serif';
      const label = (el.textContent || '').trim().slice(0, 32);
      ctx.fillText(label, x + 12, y + r.height / 2 + 4);
    } else if (tag === 'input') {
      ctx.fillStyle = '#F8F7FC';
      ctx.strokeStyle = '#CBD0DF';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(x, y, r.width, r.height, 6);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#565B73';
      ctx.font = '400 12px -apple-system, BlinkMacSystemFont, sans-serif';
      const ph = el.getAttribute('placeholder') || 'Field';
      ctx.fillText(ph, x + 10, y + r.height / 2 + 4);
    } else if (el.hasAttribute('data-screenguide-private')) {
      ctx.fillStyle = '#FEF3C7';
      ctx.strokeStyle = '#FCD34D';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(x, y, r.width, r.height, 6);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#92400E';
      ctx.font = '500 12px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.fillText('Private Account Token: sk_live_demo_9912', x + 10, y + r.height / 2 + 4);
    }
  });

  return { dataUrl: canvas.toDataURL('image/png'), width, height };
}

export default function App() {
  const [view, setView] = useState<PreviewTab>('sandbox');
  const [editorFocusGuideId, setEditorFocusGuideId] = useState<string | null>(null);
  const [tabs, setTabs] = useState<SimulatedTab[]>(INITIAL_TABS);
  const [activeTabId, setActiveTabId] = useState<number>(101);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [badge, setBadge] = useState<{ text: string; color: string }>({
    text: '',
    color: '#6D28D9',
  });
  const [sandboxLog, setSandboxLog] = useState<string>('Ready. Click Start recording to try the workflow.');
  const [popupState, setPopupState] = useState<PopupStateSnapshot>({
    session: DEFAULT_SESSION,
    settings: DEFAULT_SETTINGS,
    activeTab: {
      id: 101,
      windowId: 1,
      isRestricted: false,
      restrictedReason: null,
      isRecordedTab: false,
    },
    guideCount: 0,
  });

  const tabsRef = useRef(tabs);
  const activeTabIdRef = useRef(activeTabId);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const injectedTabsRef = useRef<Set<number>>(new Set());
  const pageInstanceIdRef = useRef<string>('sandbox-page-1');
  const deduplicatorRef = useRef(new ClickDeduplicator(250, 4));

  tabsRef.current = tabs;
  activeTabIdRef.current = activeTabId;

  const engine = useMemo(() => {
    const adapter: ChromeAdapter = {
      async queryActiveTab(): Promise<TabInfo | null> {
        const t = tabsRef.current.find((item) => item.id === activeTabIdRef.current);
        if (!t) return null;
        return {
          id: t.id,
          windowId: t.windowId,
          url: t.url,
          active: true,
          status: 'complete',
        };
      },
      async getTab(tabId: number): Promise<TabInfo | null> {
        const t = tabsRef.current.find((item) => item.id === tabId);
        if (!t) return null;
        return {
          id: t.id,
          windowId: t.windowId,
          url: t.url,
          active: t.id === activeTabIdRef.current,
          status: 'complete',
        };
      },
      async focusTab(tabId: number): Promise<void> {
        setActiveTabId(tabId);
      },
      async injectContentScript(tabId: number): Promise<void> {
        injectedTabsRef.current.add(tabId);
      },
      async sendDeactivateToTab(tabId: number): Promise<void> {
        injectedTabsRef.current.delete(tabId);
      },
      async captureVisibleTab(): Promise<string> {
        const el = viewportRef.current;
        const tab = tabsRef.current.find((t) => t.id === activeTabIdRef.current);
        if (!el || !tab) {
          throw new Error('Viewport unavailable');
        }
        return renderSandboxViewportPng(el, tab).dataUrl;
      },
      async openEditorTab(guideId?: string): Promise<void> {
        setEditorFocusGuideId(guideId ?? null);
        setView('editor');
      },
      async setBadge(text: string, color: string): Promise<void> {
        setBadge({ text, color });
      },
      async processScreenshot(
        dataUrl: string,
        sensitiveRects: RectBox[],
        viewportWidth: number,
        viewportHeight: number
      ): Promise<{ blob: Blob; maskedCount: number }> {
        const rawBlob = dataUrlToBlob(dataUrl);
        if (sensitiveRects.length === 0) {
          return { blob: rawBlob, maskedCount: 0 };
        }
        const imgUrl = URL.createObjectURL(rawBlob);
        try {
          const img = await new Promise<HTMLImageElement>((resolve, reject) => {
            const image = new Image();
            image.onload = () => resolve(image);
            image.onerror = () => reject(new Error('Image decode failed'));
            image.src = imgUrl;
          });
          const canvas = document.createElement('canvas');
          canvas.width = img.naturalWidth || img.width;
          canvas.height = img.naturalHeight || img.height;
          const ctx = canvas.getContext('2d');
          if (!ctx) throw new Error('2D context unavailable');
          ctx.drawImage(img, 0, 0);
          const mapped = sensitiveRects
            .map((r) =>
              mapViewportRectToImage(
                r,
                viewportWidth,
                viewportHeight,
                canvas.width,
                canvas.height,
                4
              )
            )
            .filter((r): r is NonNullable<typeof r> => Boolean(r));
          drawOpaqueMasks(ctx, mapped);
          const maskedBlob = await new Promise<Blob>((resolve, reject) => {
            canvas.toBlob(
              (b) => (b ? resolve(b) : reject(new Error('Mask encoding failed'))),
              'image/png'
            );
          });
          return { blob: maskedBlob, maskedCount: mapped.length };
        } finally {
          URL.revokeObjectURL(imgUrl);
        }
      },
    };
    return new RecordingEngine(adapter, new CaptureQueue({ minIntervalMs: 120 }));
  }, []);

  const refreshPopupState = useCallback(async () => {
    const next = await engine.getPopupState();
    setPopupState(next);
  }, [engine]);

  useEffect(() => {
    void refreshPopupState();
  }, [refreshPopupState]);

  const handleSelectSimulatedTab = async (tabId: number) => {
    setActiveTabId(tabId);
    activeTabIdRef.current = tabId;
    await engine.handleTabActivated(tabId, 1);
    await refreshPopupState();
    const target = tabsRef.current.find((t) => t.id === tabId);
    if (target) {
      setSandboxLog(`Switched to tab "${target.label}".`);
    }
  };

  const handleNavigateWorkspacePage = async (nextVariant: 'workspace' | 'workspace-next') => {
    engine.handlePageUnloading(101, pageInstanceIdRef.current);
    const nextUrl =
      nextVariant === 'workspace-next'
        ? 'https://app.example.com/billing'
        : 'https://app.example.com/settings';

    setTabs((prev) =>
      prev.map((t) =>
        t.id === 101 ? { ...t, url: nextUrl, pageVariant: nextVariant } : t
      )
    );
    tabsRef.current = tabsRef.current.map((t) =>
      t.id === 101 ? { ...t, url: nextUrl, pageVariant: nextVariant } : t
    );

    await engine.handleTabUpdated(101, { status: 'loading', url: nextUrl });
    pageInstanceIdRef.current = `sandbox-page-${Date.now()}`;
    await engine.handleTabUpdated(101, { status: 'complete', url: nextUrl });
    await refreshPopupState();
    setSandboxLog(`Navigated recorded tab to ${nextUrl}.`);
  };

  const handleSandboxClickCapture = (e: React.MouseEvent<HTMLDivElement>) => {
    const currentTab = tabsRef.current.find((t) => t.id === activeTabIdRef.current);
    if (!currentTab || !injectedTabsRef.current.has(currentTab.id)) return;
    if (popupState.session.status !== 'recording') return;
    if (e.button !== 0) return;

    const rawTarget = e.target instanceof Element ? e.target : null;
    if (!rawTarget) return;

    if (isSensitiveTarget(rawTarget)) {
      setSandboxLog('Sensitive field click ignored (not recorded).');
      return;
    }

    const interactive = resolveInteractiveTarget(rawTarget);
    if (!interactive || isSensitiveTarget(interactive)) {
      setSandboxLog('Sensitive field click ignored (not recorded).');
      return;
    }

    const viewportEl = viewportRef.current;
    if (!viewportEl) return;
    const vRect = viewportEl.getBoundingClientRect();
    const relX = e.clientX - vRect.left;
    const relY = e.clientY - vRect.top;
    const title = buildStepTitle(interactive);
    const now = Date.now();

    if (
      deduplicatorRef.current.isDuplicate({
        timestamp: now,
        clientX: relX,
        clientY: relY,
        title,
        tagName: interactive.tagName.toLowerCase(),
      })
    ) {
      return;
    }

    // Collect sensitive regions relative to the sandbox viewport container
    const scan = detectVisibleSensitiveRegions(document, window);
    const viewportSensitiveRects: RectBox[] = [];
    for (const r of scan.rects) {
      const x1 = Math.max(0, r.x - vRect.left);
      const y1 = Math.max(0, r.y - vRect.top);
      const x2 = Math.min(vRect.width, r.x + r.width - vRect.left);
      const y2 = Math.min(vRect.height, r.y + r.height - vRect.top);
      if (x2 > x1 && y2 > y1) {
        viewportSensitiveRects.push({ x: x1, y: y1, width: x2 - x1, height: y2 - y1 });
      }
    }

    void engine
      .handleStepClicked(
        {
          id: currentTab.id,
          windowId: currentTab.windowId,
          url: currentTab.url,
          active: true,
          status: 'complete',
        },
        {
          eventId: `evt_${now}_${Math.random().toString(36).slice(2, 7)}`,
          pageInstanceId: pageInstanceIdRef.current,
          timestamp: now,
          title,
          clientX: relX,
          clientY: relY,
          viewportWidth: vRect.width,
          viewportHeight: vRect.height,
          devicePixelRatio: window.devicePixelRatio || 1,
          sensitiveRects: viewportSensitiveRects,
          maskVerification: scan.maskVerification,
          unverifiedReason: scan.unverifiedReason,
        }
      )
      .then(async (res) => {
        if (res.accepted) {
          setSandboxLog(
            `Captured step: "${title}"${
              viewportSensitiveRects.length > 0
                ? ` (${viewportSensitiveRects.length} sensitive regions auto-masked)`
                : ''
            }`
          );
          await refreshPopupState();
        }
      });
  };

  const runPopupAction = async (fn: () => Promise<PopupStateSnapshot | void>) => {
    setBusy(true);
    setError(null);
    try {
      const next = await fn();
      if (next && next.session) {
        setPopupState(next);
      } else {
        await refreshPopupState();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed.');
    } finally {
      setBusy(false);
    }
  };

  const popupActions: PopupActions = {
    onStartRecording: async () => {
      await runPopupAction(async () => {
        const res = await engine.startRecording(popupState.settings.captureScreenshots);
        setSandboxLog('Recording active on current tab. Click buttons on the sample page.');
        return res;
      });
    },
    onPauseRecording: async () => {
      await runPopupAction(async () => {
        const res = await engine.pauseRecording('user');
        setSandboxLog('Recording paused.');
        return res;
      });
    },
    onResumeRecording: async (onCurrentTab = false) => {
      await runPopupAction(async () => {
        const res = await engine.resumeRecording(onCurrentTab);
        setSandboxLog('Recording resumed.');
        return res;
      });
    },
    onStopRecording: async () => {
      await runPopupAction(async () => {
        const { snapshot } = await engine.stopRecording();
        setSandboxLog('Recording stopped. Draft opened in Guide Editor.');
        return snapshot;
      });
    },
    onOpenEditor: async () => {
      setView('editor');
    },
    onToggleScreenshots: async (enabled: boolean) => {
      await runPopupAction(() => engine.setCaptureScreenshots(enabled));
    },
    onSwitchToRecordedTab: async () => {
      await runPopupAction(async () => {
        const res = await engine.switchToRecordedTab();
        if (res.session.tabId) {
          setActiveTabId(res.session.tabId);
          activeTabIdRef.current = res.session.tabId;
        }
        return engine.getPopupState();
      });
    },
  };

  const activeSimTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0];

  return (
    <div className="min-h-screen bg-[#F8F7FC] text-[#131A36] flex flex-col">
      {/* 3-Zone Top Bar */}
      <header className="h-16 px-6 bg-white border-b border-[#E5E2F0] flex items-center justify-between gap-8">
        <a
          href="#top"
          onClick={(e) => {
            e.preventDefault();
            setView('sandbox');
          }}
          className="flex items-center gap-2.5 text-base font-bold tracking-tight text-[#131A36] whitespace-nowrap shrink-0"
        >
          <BrandMark size={26} />
          <span>Tavriqelo ScreenGuide</span>
        </a>

        <nav className="flex items-center gap-6 text-sm font-medium text-[#565B73]">
          <button
            type="button"
            onClick={() => setView('sandbox')}
            className={`py-1 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              view === 'sandbox'
                ? 'text-[#6D28D9] font-semibold'
                : 'hover:text-[#131A36]'
            }`}
          >
            Extension Sandbox
          </button>
          <button
            type="button"
            onClick={() => setView('editor')}
            className={`py-1 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              view === 'editor'
                ? 'text-[#6D28D9] font-semibold'
                : 'hover:text-[#131A36]'
            }`}
          >
            Guide Editor
          </button>
          <button
            type="button"
            onClick={() => setView('install')}
            className={`py-1 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              view === 'install'
                ? 'text-[#6D28D9] font-semibold'
                : 'hover:text-[#131A36]'
            }`}
          >
            Chrome Install
          </button>
        </nav>

        <div className="shrink-0">
          <button
            type="button"
            onClick={() => setView(view === 'editor' ? 'sandbox' : 'editor')}
            className="h-9 px-4 rounded-lg bg-[#6D28D9] hover:bg-[#5B21B6] text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            {view === 'editor' ? 'Back to Sandbox' : 'Open Guide Editor'}
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-[1360px] w-full mx-auto px-6 py-8">
        {view === 'sandbox' && (
          <div className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
              <div>
                <h1 className="text-2xl font-bold tracking-tight text-[#131A36]">
                  Turn browser clicks into editable, step-by-step guides
                </h1>
                <p className="mt-1 text-sm text-[#565B73]">
                  Test the Chrome Manifest V3 popup, local click capture, automatic sensitive
                  field masking, and standalone offline HTML export right here.
                </p>
              </div>
              <div className="text-xs text-[#565B73] tabular-nums whitespace-nowrap">
                Local-only · Free · No account required
              </div>
            </div>

            <div className="grid grid-cols-1 xl:grid-cols-[380px_1fr] gap-6 items-start">
              {/* Real 380px Extension Popup */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between text-xs text-[#565B73] px-0.5">
                  <span className="font-semibold text-[#131A36]">Toolbar Popup (380 px)</span>
                  <span className="tabular-nums">
                    Icon badge:{' '}
                    <strong
                      className="font-semibold"
                      style={{ color: badge.text ? badge.color : '#565B73' }}
                    >
                      {badge.text || 'None'}
                    </strong>
                  </span>
                </div>
                <div className="rounded-xl border border-[#E5E2F0] overflow-hidden shadow-xs bg-[#F8F7FC]">
                  <PopupView
                    state={popupState}
                    busy={busy}
                    error={error}
                    actions={popupActions}
                  />
                </div>
              </div>

              {/* Simulated Chrome Tab Viewport */}
              <div className="rounded-xl border border-[#E5E2F0] bg-white overflow-hidden">
                {/* Browser Tab Strip */}
                <div className="bg-[#F3F1FA] border-b border-[#E5E2F0] px-3 pt-2.5 flex items-center gap-1.5 overflow-x-auto">
                  {tabs.map((tab) => {
                    const isCurrent = tab.id === activeTabId;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => void handleSelectSimulatedTab(tab.id)}
                        className={`px-3.5 py-2 text-xs font-semibold rounded-t-lg border-t border-x transition-colors cursor-pointer whitespace-nowrap ${
                          isCurrent
                            ? 'bg-white border-[#E5E2F0] text-[#131A36]'
                            : 'bg-transparent border-transparent text-[#565B73] hover:text-[#131A36]'
                        }`}
                      >
                        {tab.label}
                      </button>
                    );
                  })}
                </div>

                {/* Address Bar */}
                <div className="px-4 py-2 bg-white border-b border-[#E5E2F0] flex items-center justify-between gap-4 text-xs">
                  <span className="font-mono text-[#565B73] truncate">{activeSimTab.url}</span>
                  <span className="text-[#565B73] truncate">{sandboxLog}</span>
                </div>

                {/* Interactive Test Page Content */}
                <div
                  ref={viewportRef}
                  onClickCapture={handleSandboxClickCapture}
                  className="p-6 min-h-[430px] bg-white"
                >
                  {activeSimTab.pageVariant === 'chrome-restricted' ? (
                    <div className="py-16 text-center space-y-2">
                      <h2 className="text-base font-bold text-[#131A36]">Chrome Settings</h2>
                      <p className="text-sm text-[#565B73] max-w-md mx-auto">
                        Chrome blocks extensions from capturing internal browser pages. Notice how
                        the popup disables recording and explains why.
                      </p>
                    </div>
                  ) : activeSimTab.pageVariant === 'other' ? (
                    <div className="py-12 space-y-4">
                      <h2 className="text-lg font-bold text-[#131A36]">Team Notes (Separate Tab)</h2>
                      <p className="text-sm text-[#565B73]">
                        Switching to this tab automatically paused recording so clicks here are
                        never mixed into your active guide.
                      </p>
                      <button
                        type="button"
                        className="h-9 px-4 rounded-lg bg-[#F3F1FA] border border-[#E5E2F0] text-xs font-semibold text-[#131A36] cursor-pointer"
                      >
                        Unrecorded Note Action
                      </button>
                    </div>
                  ) : activeSimTab.pageVariant === 'workspace-next' ? (
                    <div className="space-y-5">
                      <div className="flex items-center justify-between border-b border-[#E5E2F0] pb-4">
                        <div>
                          <h2 className="text-lg font-bold text-[#131A36]">
                            Billing &amp; Confirmation
                          </h2>
                          <p className="text-xs text-[#565B73]">
                            Same-tab navigation continues recording when page access remains valid.
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleNavigateWorkspacePage('workspace')}
                          className="h-9 px-3.5 rounded-lg bg-[#F3F1FA] border border-[#E5E2F0] text-xs font-semibold text-[#131A36] cursor-pointer"
                        >
                          Back to Team Settings
                        </button>
                      </div>
                      <button
                        type="button"
                        data-variant="primary"
                        className="h-10 px-4 rounded-lg bg-[#6D28D9] text-white text-xs font-semibold cursor-pointer"
                      >
                        Confirm Workspace Update
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-6">
                      <div>
                        <h2 className="text-lg font-bold text-[#131A36]">
                          Sample Workspace Page
                        </h2>
                        <p className="text-xs text-[#565B73] mt-0.5">
                          Start recording in the popup on the left, click the three action buttons
                          below, then click Stop to edit, mask, and export.
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-3">
                        <button
                          type="button"
                          className="h-10 px-4 rounded-lg bg-[#F3F1FA] hover:bg-[#EDE9FE] border border-[#E5E2F0] text-xs font-semibold text-[#131A36] cursor-pointer"
                        >
                          Team Settings
                        </button>
                        <button
                          type="button"
                          className="h-10 px-4 rounded-lg bg-[#F3F1FA] hover:bg-[#EDE9FE] border border-[#E5E2F0] text-xs font-semibold text-[#131A36] cursor-pointer"
                        >
                          Invite Member
                        </button>
                        <button
                          type="button"
                          data-variant="primary"
                          className="h-10 px-4 rounded-lg bg-[#6D28D9] hover:bg-[#5B21B6] text-white text-xs font-semibold cursor-pointer"
                        >
                          Save Changes
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleNavigateWorkspacePage('workspace-next')}
                          className="h-10 px-4 rounded-lg bg-white hover:bg-[#F3F1FA] border border-[#E5E2F0] text-xs font-semibold text-[#6D28D9] cursor-pointer"
                        >
                          Open Billing Page
                        </button>
                      </div>

                      {/* Privacy & Masking Test Fields */}
                      <div className="pt-4 border-t border-[#E5E2F0] space-y-3">
                        <h3 className="text-xs font-semibold text-[#565B73]">
                          Sensitive fields (excluded from steps &amp; masked before disk save)
                        </h3>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div>
                            <label
                              htmlFor="demo-password"
                              className="block text-xs font-medium text-[#131A36] mb-1"
                            >
                              Account password
                            </label>
                            <input
                              id="demo-password"
                              type="password"
                              autoComplete="current-password"
                              defaultValue="SuperSecret123!"
                              placeholder="Enter password"
                              className="w-full h-9 px-3 rounded-md bg-[#F8F7FC] border border-[#E5E2F0] text-xs"
                            />
                          </div>
                          <div>
                            <label
                              htmlFor="demo-card"
                              className="block text-xs font-medium text-[#131A36] mb-1"
                            >
                              Card number
                            </label>
                            <input
                              id="demo-card"
                              name="cardNumber"
                              autoComplete="cc-number"
                              defaultValue="4242 4242 4242 4242"
                              placeholder="Card number"
                              className="w-full h-9 px-3 rounded-md bg-[#F8F7FC] border border-[#E5E2F0] text-xs"
                            />
                          </div>
                        </div>
                        <div
                          data-screenguide-private="true"
                          className="inline-block px-3 py-2 rounded-md bg-[#FEF3C7] border border-[#FCD34D] text-xs font-medium text-[#92400E]"
                        >
                          Private Account Token: sk_live_demo_9912
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {view === 'editor' && (
          <EditorApp initialGuideId={editorFocusGuideId} embedded />
        )}

        {view === 'install' && (
          <div className="max-w-2xl bg-white rounded-xl border border-[#E5E2F0] p-8 space-y-6">
            <div>
              <h1 className="text-xl font-bold tracking-tight text-[#131A36]">
                Load Tavriqelo ScreenGuide in Chrome
              </h1>
              <p className="mt-1 text-sm text-[#565B73]">
                Everything is bundled locally with Manifest V3 and minimal permissions
                (storage, activeTab, scripting).
              </p>
            </div>
            <ol className="space-y-3 text-sm text-[#131A36] list-decimal list-inside">
              <li>
                Run <code className="px-1.5 py-0.5 rounded bg-[#F3F1FA] text-xs">npm install</code>{' '}
                and <code className="px-1.5 py-0.5 rounded bg-[#F3F1FA] text-xs">npm run build</code>{' '}
                to generate <code className="px-1.5 py-0.5 rounded bg-[#F3F1FA] text-xs">dist/</code>{' '}
                and <code className="px-1.5 py-0.5 rounded bg-[#F3F1FA] text-xs">release/tavriqelo-screenguide.zip</code>.
              </li>
              <li>
                Open <code className="px-1.5 py-0.5 rounded bg-[#F3F1FA] text-xs">chrome://extensions</code>{' '}
                in Google Chrome and enable <strong>Developer mode</strong> in the top-right corner.
              </li>
              <li>
                Click <strong>Load unpacked</strong> and select the built{' '}
                <code className="px-1.5 py-0.5 rounded bg-[#F3F1FA] text-xs">dist/</code> folder (or unzip{' '}
                <code className="px-1.5 py-0.5 rounded bg-[#F3F1FA] text-xs">release/tavriqelo-screenguide.zip</code>{' '}
                and select its folder).
              </li>
              <li>
                Pin <strong>Tavriqelo ScreenGuide</strong> to your toolbar, open any regular web
                page, and click <strong>Start recording</strong>.
              </li>
            </ol>
          </div>
        )}
      </main>
    </div>
  );
}
