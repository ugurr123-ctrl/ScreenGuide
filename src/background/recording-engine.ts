import { CaptureQueue, isRateLimitError } from './capture-queue';
import {
  computeClickPointRatio,
  processCapturedScreenshotBeforeDisk,
} from '../shared/image-processor';
import { saveScreenshotBlob } from '../shared/media-db';
import { checkRestrictedUrl } from '../shared/restricted-urls';
import {
  appendStepToGuide,
  attachStepScreenshot,
  createGuide,
  createId,
  DEFAULT_SESSION,
  getGuides,
  getRecordingSession,
  getSettings,
  saveRecordingSession,
  updateGuideMetadata,
  updateSettings,
} from '../shared/storage';
import type {
  ClickEventPayload,
  PauseReason,
  PopupStateSnapshot,
  RecordingSession,
  RectBox,
  ScreenshotStatus,
} from '../shared/types';

export interface TabInfo {
  id?: number;
  windowId: number;
  url?: string;
  active: boolean;
  status?: string;
}

export interface ChromeAdapter {
  queryActiveTab: () => Promise<TabInfo | null>;
  getTab: (tabId: number) => Promise<TabInfo | null>;
  focusTab: (tabId: number, windowId: number) => Promise<void>;
  injectContentScript: (tabId: number) => Promise<void>;
  sendDeactivateToTab: (tabId: number) => Promise<void>;
  captureVisibleTab: (windowId: number) => Promise<string>;
  openEditorTab: (guideId?: string) => Promise<void>;
  setBadge: (text: string, color: string) => Promise<void>;
  processScreenshot?: (
    dataUrl: string,
    sensitiveRects: RectBox[],
    viewportWidth: number,
    viewportHeight: number
  ) => Promise<{ blob: Blob; maskedCount: number }>;
}

export class RecordingEngine {
  private readonly chromeAdapter: ChromeAdapter;
  private readonly captureQueue: CaptureQueue;
  private readonly tabEpochs = new Map<number, number>();
  private readonly unloadingPages = new Set<string>();
  private readonly seenEventIds = new Set<string>();

  constructor(adapter: ChromeAdapter, captureQueue = new CaptureQueue()) {
    this.chromeAdapter = adapter;
    this.captureQueue = captureQueue;
  }

  private getEpoch(tabId: number): number {
    return this.tabEpochs.get(tabId) ?? 0;
  }

  private bumpEpoch(tabId: number): number {
    const next = this.getEpoch(tabId) + 1;
    this.tabEpochs.set(tabId, next);
    return next;
  }

  private async syncBadge(session: RecordingSession): Promise<void> {
    if (session.status === 'recording') {
      await this.chromeAdapter.setBadge('REC', '#DC2626').catch(() => undefined);
    } else if (session.status === 'paused') {
      await this.chromeAdapter.setBadge('||', '#D97706').catch(() => undefined);
    } else {
      await this.chromeAdapter.setBadge('', '#6D28D9').catch(() => undefined);
    }
  }

  /**
   * Called on service worker startup or wake-up to ensure persisted recording state
   * is reconciled if the recorded tab or browser closed unexpectedly.
   */
  async reconcilePersistedSession(): Promise<RecordingSession> {
    const session = await getRecordingSession();
    if (session.status === 'idle') {
      await this.syncBadge(session);
      return session;
    }

    if (session.tabId === null) {
      return this.markSessionInterrupted(session);
    }

    const tab = await this.chromeAdapter.getTab(session.tabId);
    if (!tab) {
      return this.markSessionInterrupted(session);
    }

    await this.syncBadge(session);
    return session;
  }

  private async markSessionInterrupted(session: RecordingSession): Promise<RecordingSession> {
    if (session.guideId) {
      await updateGuideMetadata(session.guideId, { status: 'interrupted' });
    }
    const next: RecordingSession = {
      ...DEFAULT_SESSION,
      captureScreenshots: session.captureScreenshots,
    };
    await saveRecordingSession(next);
    await this.syncBadge(next);
    return next;
  }

  async getPopupState(): Promise<PopupStateSnapshot> {
    const [session, settings, activeTab, guides] = await Promise.all([
      this.reconcilePersistedSession(),
      getSettings(),
      this.chromeAdapter.queryActiveTab(),
      getGuides(),
    ]);

    const restrictedCheck = checkRestrictedUrl(activeTab?.url);
    const activeTabId = activeTab?.id ?? null;

    return {
      session,
      settings,
      activeTab: {
        id: activeTabId,
        windowId: activeTab?.windowId ?? null,
        isRestricted: restrictedCheck.restricted,
        restrictedReason: restrictedCheck.reason,
        isRecordedTab: session.tabId !== null && activeTabId === session.tabId,
      },
      guideCount: guides.length,
    };
  }

  async setCaptureScreenshots(enabled: boolean): Promise<PopupStateSnapshot> {
    await updateSettings({ captureScreenshots: enabled });
    const session = await getRecordingSession();
    if (session.status !== 'idle') {
      await saveRecordingSession({ ...session, captureScreenshots: enabled });
    }
    return this.getPopupState();
  }

  async dismissPrivacyNotice(): Promise<PopupStateSnapshot> {
    await updateSettings({ privacyNoticeDismissed: true });
    return this.getPopupState();
  }

  async startRecording(captureScreenshots: boolean): Promise<PopupStateSnapshot> {
    const activeTab = await this.chromeAdapter.queryActiveTab();
    const check = checkRestrictedUrl(activeTab?.url);
    if (!activeTab || activeTab.id === undefined || check.restricted) {
      const session = await getRecordingSession();
      await saveRecordingSession({
        ...session,
        lastError: check.reason || 'Unable to access the active tab.',
      });
      return this.getPopupState();
    }

    await updateSettings({ captureScreenshots, privacyNoticeDismissed: true });

    const guide = await createGuide({
      title: `Guide ${new Date().toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
      })}`,
      status: 'draft',
    });

    try {
      await this.chromeAdapter.injectContentScript(activeTab.id);
    } catch {
      const failedSession: RecordingSession = {
        ...DEFAULT_SESSION,
        captureScreenshots,
        lastError:
          'Chrome blocked script injection on this page. Open a standard website and try again.',
      };
      await saveRecordingSession(failedSession);
      return this.getPopupState();
    }

    this.bumpEpoch(activeTab.id);

    const nextSession: RecordingSession = {
      status: 'recording',
      guideId: guide.id,
      tabId: activeTab.id,
      windowId: activeTab.windowId,
      captureScreenshots,
      pauseReason: null,
      startedAt: Date.now(),
      stepCount: 0,
      lastError: null,
    };

    await saveRecordingSession(nextSession);
    await this.syncBadge(nextSession);
    return this.getPopupState();
  }

  async pauseRecording(reason: PauseReason = 'user'): Promise<PopupStateSnapshot> {
    const session = await getRecordingSession();
    if (session.status !== 'recording') {
      return this.getPopupState();
    }

    if (session.tabId !== null) {
      await this.chromeAdapter.sendDeactivateToTab(session.tabId).catch(() => undefined);
    }

    const nextSession: RecordingSession = {
      ...session,
      status: 'paused',
      pauseReason: reason,
      lastError: null,
    };

    await saveRecordingSession(nextSession);
    await this.syncBadge(nextSession);
    return this.getPopupState();
  }

  async resumeRecording(onCurrentTab = false): Promise<PopupStateSnapshot> {
    const session = await getRecordingSession();
    if (session.status !== 'paused' || !session.guideId) {
      return this.getPopupState();
    }

    const activeTab = await this.chromeAdapter.queryActiveTab();
    if (!activeTab || activeTab.id === undefined) {
      return this.getPopupState();
    }

    // If user didn't explicitly choose "Resume on this page", ensure we are on the recorded tab
    const targetTabId = onCurrentTab ? activeTab.id : session.tabId ?? activeTab.id;
    const targetTab =
      targetTabId === activeTab.id
        ? activeTab
        : await this.chromeAdapter.getTab(targetTabId);

    const check = checkRestrictedUrl(targetTab?.url);
    if (!targetTab || targetTab.id === undefined || check.restricted) {
      await saveRecordingSession({
        ...session,
        pauseReason: 'restricted_page',
        lastError: check.reason || 'Cannot resume recording on this page.',
      });
      return this.getPopupState();
    }

    try {
      await this.chromeAdapter.injectContentScript(targetTab.id);
    } catch {
      await saveRecordingSession({
        ...session,
        pauseReason: 'access_lost',
        lastError:
          'Page access is not granted yet. Click "Resume on this page" to reconnect.',
      });
      return this.getPopupState();
    }

    this.bumpEpoch(targetTab.id);

    const nextSession: RecordingSession = {
      ...session,
      status: 'recording',
      tabId: targetTab.id,
      windowId: targetTab.windowId,
      pauseReason: null,
      lastError: null,
    };

    await saveRecordingSession(nextSession);
    await this.syncBadge(nextSession);
    return this.getPopupState();
  }

  async stopRecording(): Promise<{ guideId: string | null; snapshot: PopupStateSnapshot }> {
    const session = await getRecordingSession();
    const guideId = session.guideId;

    if (session.tabId !== null) {
      await this.chromeAdapter.sendDeactivateToTab(session.tabId).catch(() => undefined);
    }

    // Finish any already-queued screenshot on the recorded tab before opening the editor tab
    await this.captureQueue.drain(1500);

    if (guideId) {
      await updateGuideMetadata(guideId, { status: 'draft' });
    }

    const nextSession: RecordingSession = {
      ...DEFAULT_SESSION,
      captureScreenshots: session.captureScreenshots,
    };
    await saveRecordingSession(nextSession);
    await this.syncBadge(nextSession);

    await this.chromeAdapter.openEditorTab(guideId ?? undefined);
    const snapshot = await this.getPopupState();
    return { guideId, snapshot };
  }

  async switchToRecordedTab(): Promise<PopupStateSnapshot> {
    const session = await getRecordingSession();
    if (session.tabId !== null && session.windowId !== null) {
      await this.chromeAdapter
        .focusTab(session.tabId, session.windowId)
        .catch(() => undefined);
    }
    return this.getPopupState();
  }

  async handleTabActivated(tabId: number, windowId: number): Promise<void> {
    const session = await getRecordingSession();
    if (session.status !== 'recording') return;
    if (session.tabId !== tabId || session.windowId !== windowId) {
      await this.pauseRecording('tab_switched');
    }
  }

  async handleWindowFocusChanged(windowId: number): Promise<void> {
    // -1 is chrome.windows.WINDOW_ID_NONE
    if (windowId === -1) return;
    const session = await getRecordingSession();
    if (session.status !== 'recording') return;
    if (session.windowId !== null && session.windowId !== windowId) {
      await this.pauseRecording('window_changed');
    }
  }

  async handleTabRemoved(tabId: number): Promise<void> {
    const session = await getRecordingSession();
    if (session.status === 'idle') return;
    if (session.tabId === tabId) {
      await this.markSessionInterrupted(session);
    }
  }

  async handleTabUpdated(
    tabId: number,
    changeInfo: { status?: string; url?: string }
  ): Promise<void> {
    if (changeInfo.status === 'loading' || changeInfo.url !== undefined) {
      this.bumpEpoch(tabId);
    }

    const session = await getRecordingSession();
    if (session.status !== 'recording' || session.tabId !== tabId) {
      return;
    }

    if (changeInfo.status === 'complete') {
      const tab = await this.chromeAdapter.getTab(tabId);
      const check = checkRestrictedUrl(tab?.url);
      if (check.restricted) {
        await this.pauseRecording('restricted_page');
        return;
      }

      try {
        await this.chromeAdapter.injectContentScript(tabId);
      } catch {
        // ActiveTab access expired across origin navigation — pause and allow one-click resume
        await this.pauseRecording('access_lost');
      }
    }
  }

  handlePageUnloading(tabId: number | undefined, pageInstanceId: string): void {
    this.unloadingPages.add(pageInstanceId);
    if (tabId !== undefined) {
      this.bumpEpoch(tabId);
    }
    // Bound memory usage
    if (this.unloadingPages.size > 100) {
      const first = this.unloadingPages.values().next().value;
      if (first) this.unloadingPages.delete(first);
    }
  }

  /**
   * Handles a verified click event from the content script on the recorded tab.
   * Persists the text step immediately in exact click order, then queues screenshot
   * capture with strict tab, navigation-epoch, and privacy-mask verification.
   */
  async handleStepClicked(
    senderTab: TabInfo | undefined,
    payload: ClickEventPayload
  ): Promise<{ accepted: boolean; stepId?: string; reason?: string }> {
    const session = await getRecordingSession();
    if (session.status !== 'recording' || !session.guideId) {
      return { accepted: false, reason: 'not_recording' };
    }

    // Strict source tab verification: never record clicks from another tab or window
    if (
      !senderTab ||
      senderTab.id === undefined ||
      senderTab.id !== session.tabId ||
      senderTab.windowId !== session.windowId ||
      !senderTab.active
    ) {
      return { accepted: false, reason: 'tab_mismatch' };
    }

    if (this.seenEventIds.has(payload.eventId)) {
      return { accepted: false, reason: 'duplicate_event' };
    }
    this.seenEventIds.add(payload.eventId);
    if (this.seenEventIds.size > 300) {
      const first = this.seenEventIds.values().next().value;
      if (first) this.seenEventIds.delete(first);
    }

    const clickPoint = computeClickPointRatio(
      payload.clientX,
      payload.clientY,
      payload.viewportWidth,
      payload.viewportHeight
    );

    const initialScreenshotStatus: ScreenshotStatus = !session.captureScreenshots
      ? 'disabled'
      : payload.maskVerification !== 'verified'
        ? 'skipped_unverified_mask'
        : this.unloadingPages.has(payload.pageInstanceId)
          ? 'skipped_navigation'
          : 'none';

    const stepId = createId('step');
    const appendResult = await appendStepToGuide(session.guideId, {
      id: stepId,
      title: payload.title.trim() || 'Click on the page',
      description: '',
      timestamp: payload.timestamp,
      clickPoint,
      screenshotId: null,
      screenshotStatus: initialScreenshotStatus,
      autoMaskedCount: 0,
      manualRedactionCount: 0,
      showClickMarker: true,
    });

    if (!appendResult) {
      return { accepted: false, reason: 'guide_missing' };
    }

    await saveRecordingSession({
      ...session,
      stepCount: appendResult.guide.steps.length,
    });

    // Only attempt screenshot capture if screenshots enabled & privacy verification passed & page not unloading
    if (initialScreenshotStatus === 'none') {
      const expectedTabId = senderTab.id;
      const expectedWindowId = senderTab.windowId;
      const expectedEpoch = this.getEpoch(expectedTabId);
      // Used strictly in-memory for race detection — NEVER saved to storage or guide
      const expectedUrlInMemory = senderTab.url;
      const guideId = session.guideId;

      void this.captureQueue.enqueue(async () => {
        await this.captureAndAttachScreenshot({
          guideId,
          stepId,
          expectedTabId,
          expectedWindowId,
          expectedEpoch,
          expectedUrlInMemory,
          payload,
        });
      });
    }

    return { accepted: true, stepId };
  }

  private async captureAndAttachScreenshot(params: {
    guideId: string;
    stepId: string;
    expectedTabId: number;
    expectedWindowId: number;
    expectedEpoch: number;
    expectedUrlInMemory: string | undefined;
    payload: ClickEventPayload;
  }): Promise<void> {
    const {
      guideId,
      stepId,
      expectedTabId,
      expectedWindowId,
      expectedEpoch,
      expectedUrlInMemory,
      payload,
    } = params;

    const verifyPageStillMatches = async (): Promise<
      'ok' | 'tab_mismatch' | 'navigation'
    > => {
      if (this.unloadingPages.has(payload.pageInstanceId)) {
        return 'navigation';
      }
      if (this.getEpoch(expectedTabId) !== expectedEpoch) {
        return 'navigation';
      }
      const tab = await this.chromeAdapter.getTab(expectedTabId);
      if (!tab || !tab.active || tab.windowId !== expectedWindowId) {
        return 'tab_mismatch';
      }
      if (tab.status === 'loading') {
        return 'navigation';
      }
      if (expectedUrlInMemory && tab.url && tab.url !== expectedUrlInMemory) {
        return 'navigation';
      }
      return 'ok';
    };

    const preCheck = await verifyPageStillMatches();
    if (preCheck !== 'ok') {
      await attachStepScreenshot(
        guideId,
        stepId,
        null,
        preCheck === 'navigation' ? 'skipped_navigation' : 'skipped_tab_mismatch'
      );
      return;
    }

    let dataUrl: string;
    try {
      dataUrl = await this.chromeAdapter.captureVisibleTab(expectedWindowId);
    } catch (error) {
      await attachStepScreenshot(
        guideId,
        stepId,
        null,
        isRateLimitError(error) ? 'skipped_rate_limit' : 'skipped_error'
      );
      return;
    }

    // Re-verify after capture to catch any navigation or tab switch that raced during captureVisibleTab
    const postCheck = await verifyPageStillMatches();
    if (postCheck !== 'ok') {
      await attachStepScreenshot(
        guideId,
        stepId,
        null,
        postCheck === 'navigation' ? 'skipped_navigation' : 'skipped_tab_mismatch'
      );
      return;
    }

    // Apply mandatory pre-disk pixel masking for any visible sensitive regions
    const processor =
      this.chromeAdapter.processScreenshot ?? processCapturedScreenshotBeforeDisk;

    try {
      const { blob, maskedCount } = await processor(
        dataUrl,
        payload.sensitiveRects,
        payload.viewportWidth,
        payload.viewportHeight
      );
      const screenshotId = createId('shot');
      await saveScreenshotBlob(screenshotId, blob);
      await attachStepScreenshot(guideId, stepId, screenshotId, 'attached', maskedCount);
    } catch {
      // Masking failed or could not be guaranteed — never write unmasked pixels to disk
      await attachStepScreenshot(guideId, stepId, null, 'skipped_unverified_mask');
    }
  }
}
