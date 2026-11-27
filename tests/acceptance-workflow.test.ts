import { Blob as NativeBlob } from 'node:buffer';
if (typeof globalThis !== 'undefined') {
  globalThis.Blob = NativeBlob as unknown as typeof Blob;
}
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { CaptureQueue } from '../src/background/capture-queue';
import {
  RecordingEngine,
  type ChromeAdapter,
  type TabInfo,
} from '../src/background/recording-engine';
import { exportGuideToHtml, exportGuideToMarkdown } from '../src/shared/exporter';
import {
  drawOpaqueMasks,
  mapNormalizedRectToImage,
  REDACTION_COLOR,
} from '../src/shared/image-processor';
import {
  getScreenshotBlob,
  listScreenshotIds,
  saveScreenshotBlob,
} from '../src/shared/media-db';
import {
  createId,
  deleteStep,
  getGuideById,
  getGuides,
  reorderStep,
  updateGuideMetadata,
  updateStep,
} from '../src/shared/storage';
import type { ClickEventPayload } from '../src/shared/types';

// Minimal valid 1x1 PNG data URL for deterministic test captures
const SAMPLE_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0X8AAAAASUVORK5CYII=';

interface MockBrowserState {
  tabs: Map<number, TabInfo>;
  activeTabId: number;
  injectedTabs: Set<number>;
  openedEditorGuideIds: Array<string | undefined>;
  captureCalls: number;
  failCaptureWithRateLimit: boolean;
  onBeforeCapture?: () => Promise<void> | void;
  failMaskProcessing: boolean;
  failInjectionOnTabs: Set<number>;
}

function createMockHarness(minIntervalMs = 0) {
  const state: MockBrowserState = {
    tabs: new Map<number, TabInfo>([
      [
        1,
        {
          id: 1,
          windowId: 10,
          url: 'https://app.example.com/home',
          active: true,
          status: 'complete',
        },
      ],
      [
        2,
        {
          id: 2,
          windowId: 10,
          url: 'https://other.example.com/notes',
          active: false,
          status: 'complete',
        },
      ],
    ]),
    activeTabId: 1,
    injectedTabs: new Set(),
    openedEditorGuideIds: [],
    captureCalls: 0,
    failCaptureWithRateLimit: false,
    failMaskProcessing: false,
    failInjectionOnTabs: new Set(),
  };

  const adapter: ChromeAdapter = {
    async queryActiveTab() {
      return state.tabs.get(state.activeTabId) ?? null;
    },
    async getTab(tabId) {
      return state.tabs.get(tabId) ?? null;
    },
    async focusTab(tabId) {
      state.activeTabId = tabId;
      for (const [id, tab] of state.tabs.entries()) {
        tab.active = id === tabId;
      }
    },
    async injectContentScript(tabId) {
      if (state.failInjectionOnTabs.has(tabId)) {
        throw new Error('Cannot access contents of url');
      }
      state.injectedTabs.add(tabId);
    },
    async sendDeactivateToTab(tabId) {
      state.injectedTabs.delete(tabId);
    },
    async captureVisibleTab() {
      state.captureCalls++;
      if (state.onBeforeCapture) {
        await state.onBeforeCapture();
      }
      if (state.failCaptureWithRateLimit) {
        throw new Error(
          'This request exceeds the MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND quota.'
        );
      }
      return SAMPLE_PNG_DATA_URL;
    },
    async openEditorTab(guideId) {
      state.openedEditorGuideIds.push(guideId);
    },
    async setBadge() {
      // no-op
    },
    async processScreenshot(dataUrl, sensitiveRects) {
      if (state.failMaskProcessing) {
        throw new Error('Mask verification failed');
      }
      const bytes = Uint8Array.from(
        atob(dataUrl.split(',')[1]),
        (c) => c.charCodeAt(0)
      );
      return {
        blob: new Blob([bytes], { type: 'image/png' }),
        maskedCount: sensitiveRects.length,
      };
    },
  };

  const engine = new RecordingEngine(
    adapter,
    new CaptureQueue({ minIntervalMs })
  );

  return { state, adapter, engine };
}

function makeClickPayload(
  title: string,
  overrides: Partial<ClickEventPayload> = {}
): ClickEventPayload {
  return {
    eventId: createId('evt'),
    pageInstanceId: 'page-a',
    timestamp: Date.now(),
    title,
    clientX: 200,
    clientY: 150,
    viewportWidth: 1000,
    viewportHeight: 800,
    devicePixelRatio: 2,
    sensitiveRects: [],
    maskVerification: 'verified',
    ...overrides,
  };
}

async function flushAsync(ms = 35): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

describe('Tavriqelo ScreenGuide Acceptance Tests (1–7)', () => {
  beforeEach(async () => {
    localStorage.clear();
    const ids = await listScreenshotIds();
    for (const id of ids) {
      // clear IDB via delete
      await new Promise<void>((resolve) => {
        const req = indexedDB.open('tavriqelo-screenguide-media', 1);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction('screenshots', 'readwrite');
          tx.objectStore('screenshots').delete(id);
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
        };
        req.onerror = () => resolve();
      });
    }
  });

  it('AT1: records 3 clicks in order, stops, opens editor, and does not auto-store page URL/title', async () => {
    const { state, engine } = createMockHarness();
    const started = await engine.startRecording(true);
    expect(started.session.status).toBe('recording');
    expect(state.injectedTabs.has(1)).toBe(true);

    const tab1 = state.tabs.get(1)!;
    await engine.handleStepClicked(tab1, makeClickPayload('Click Settings'));
    await engine.handleStepClicked(tab1, makeClickPayload('Click Team Members'));
    await engine.handleStepClicked(tab1, makeClickPayload('Click Save Changes'));
    await flushAsync();

    const { guideId } = await engine.stopRecording();
    expect(guideId).toBeTruthy();
    expect(state.openedEditorGuideIds).toContain(guideId!);

    const guide = await getGuideById(guideId!);
    expect(guide).not.toBeNull();
    expect(guide!.steps.map((s) => s.title)).toEqual([
      'Click Settings',
      'Click Team Members',
      'Click Save Changes',
    ]);
    expect(guide!.steps.map((s) => s.order)).toEqual([1, 2, 3]);
    expect(guide!.steps.every((s) => s.screenshotId !== null)).toBe(true);

    // Ensure page URL was NOT stored automatically on guide or step JSON
    const serialized = JSON.stringify(guide);
    expect(serialized).not.toContain('app.example.com');
  });

  it('AT2: discards screenshot during click-to-navigation race so wrong page image is never attached', async () => {
    const { state, engine } = createMockHarness();
    await engine.startRecording(true);

    const tab1 = state.tabs.get(1)!;
    // Simulate page navigating to Page B while captureVisibleTab is in-flight
    state.onBeforeCapture = async () => {
      tab1.url = 'https://app.example.com/page-b';
      tab1.status = 'loading';
      await engine.handleTabUpdated(1, {
        status: 'loading',
        url: 'https://app.example.com/page-b',
      });
    };

    const res = await engine.handleStepClicked(
      { ...tab1, url: 'https://app.example.com/home' },
      makeClickPayload('Click Next Page')
    );
    expect(res.accepted).toBe(true);
    await flushAsync();

    const { guideId } = await engine.stopRecording();
    const guide = await getGuideById(guideId!);
    expect(guide!.steps).toHaveLength(1);
    expect(guide!.steps[0].title).toBe('Click Next Page');
    expect(guide!.steps[0].screenshotId).toBeNull();
    expect(guide!.steps[0].screenshotStatus).toBe('skipped_navigation');
  });

  it('AT3: pauses immediately on tab switch and rejects clicks from other tabs', async () => {
    const { state, engine } = createMockHarness();
    await engine.startRecording(true);

    const tab1 = state.tabs.get(1)!;
    await engine.handleStepClicked(tab1, makeClickPayload('Click First Button'));

    // Switch to Tab 2
    state.activeTabId = 2;
    state.tabs.get(1)!.active = false;
    state.tabs.get(2)!.active = true;
    await engine.handleTabActivated(2, 10);

    const popupAfterSwitch = await engine.getPopupState();
    expect(popupAfterSwitch.session.status).toBe('paused');
    expect(popupAfterSwitch.session.pauseReason).toBe('tab_switched');

    // Attempt click from Tab 2 — must be rejected
    const tab2Result = await engine.handleStepClicked(
      state.tabs.get(2)!,
      makeClickPayload('Click Unrelated Tab Button')
    );
    expect(tab2Result.accepted).toBe(false);

    const { guideId } = await engine.stopRecording();
    const guide = await getGuideById(guideId!);
    expect(guide!.steps.map((s) => s.title)).toEqual(['Click First Button']);
  });

  it('AT4: handles rapid clicks without errors, preserves exact step order, and tolerates rate limits', async () => {
    const { state, engine } = createMockHarness(10);
    await engine.startRecording(true);

    const tab1 = state.tabs.get(1)!;
    // Simulate Chrome rate limit error on capture while firing 6 rapid clicks concurrently
    state.failCaptureWithRateLimit = true;

    const labels = ['One', 'Two', 'Three', 'Four', 'Five', 'Six'];
    await Promise.all(
      labels.map((label, idx) =>
        engine.handleStepClicked(
          tab1,
          makeClickPayload(`Click ${label}`, { timestamp: 1000 + idx })
        )
      )
    );
    await flushAsync(120);

    const { guideId } = await engine.stopRecording();
    const guide = await getGuideById(guideId!);
    expect(guide!.steps).toHaveLength(6);
    expect(guide!.steps.map((s) => s.title)).toEqual(
      labels.map((l) => `Click ${l}`)
    );
    expect(guide!.steps.map((s) => s.order)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(
      guide!.steps.every((s) => s.screenshotStatus === 'skipped_rate_limit')
    ).toBe(true);
  });

  it('AT5: skips screenshot when visual masking cannot be verified while preserving text step', async () => {
    const { state, engine } = createMockHarness();
    await engine.startRecording(true);
    const tab1 = state.tabs.get(1)!;

    // Click when sensitive region verification fails
    await engine.handleStepClicked(
      tab1,
      makeClickPayload('Click Continue', {
        maskVerification: 'unverified',
        unverifiedReason: 'Payment iframe bounds unverifiable',
      })
    );

    // Click when pre-disk canvas masking throws
    state.failMaskProcessing = true;
    await engine.handleStepClicked(
      tab1,
      makeClickPayload('Click Submit', {
        sensitiveRects: [{ x: 10, y: 10, width: 100, height: 30 }],
        maskVerification: 'verified',
      })
    );
    await flushAsync();

    const { guideId } = await engine.stopRecording();
    const guide = await getGuideById(guideId!);
    expect(guide!.steps).toHaveLength(2);
    expect(guide!.steps[0].screenshotId).toBeNull();
    expect(guide!.steps[0].screenshotStatus).toBe('skipped_unverified_mask');
    expect(guide!.steps[1].screenshotId).toBeNull();
    expect(guide!.steps[1].screenshotStatus).toBe('skipped_unverified_mask');
  });

  it('AT6: permanently masks pixels, reorders steps, and exports offline safe HTML without JS or remote URLs', async () => {
    const { state, engine } = createMockHarness();
    await engine.startRecording(true);
    const tab1 = state.tabs.get(1)!;

    await engine.handleStepClicked(tab1, makeClickPayload('Click First'));
    await engine.handleStepClicked(tab1, makeClickPayload('Click Second'));
    await flushAsync();

    const { guideId } = await engine.stopRecording();
    let guide = (await getGuideById(guideId!))!;

    // Update guide title with an XSS attempt to verify safe plain-text escaping
    await updateGuideMetadata(guide.id, {
      title: 'Onboarding <script>alert("xss")</script> & Setup',
    });

    // Verify opaque pixel masking math & drawing
    const fillCalls: Array<[number, number, number, number]> = [];
    const fakeCtx = {
      fillStyle: '',
      globalAlpha: 1,
      save: () => undefined,
      restore: () => undefined,
      fillRect: (x: number, y: number, w: number, h: number) => {
        fillCalls.push([x, y, w, h]);
      },
    } as unknown as CanvasRenderingContext2D;

    const pixelRect = mapNormalizedRectToImage(
      { xRatio: 0.25, yRatio: 0.5, widthRatio: 0.5, heightRatio: 0.25 },
      400,
      200
    )!;
    drawOpaqueMasks(fakeCtx, [pixelRect], REDACTION_COLOR);
    expect(fakeCtx.fillStyle).toBe(REDACTION_COLOR);
    expect(fillCalls).toEqual([[100, 100, 200, 50]]);

    // Reorder step 2 up to position 1
    guide = (await reorderStep(guide.id, guide.steps[1].id, 'up'))!;
    expect(guide.steps.map((s) => s.title)).toEqual([
      'Click Second',
      'Click First',
    ]);
    expect(guide.steps.map((s) => s.order)).toEqual([1, 2]);

    // Update step description with raw HTML characters
    guide = (await updateStep(guide.id, guide.steps[0].id, {
      description: 'Use <img src=x onerror=alert(1)> carefully',
    }))!;

    const html = exportGuideToHtml(guide, {
      [guide.steps[0].id]: SAMPLE_PNG_DATA_URL,
      [guide.steps[1].id]: SAMPLE_PNG_DATA_URL,
    });

    // Zero executable JS & zero remote resources (verified via real HTML DOM parsing)
    const parsedDoc = new DOMParser().parseFromString(html, 'text/html');
    expect(parsedDoc.querySelectorAll('script')).toHaveLength(0);
    for (const el of Array.from(parsedDoc.querySelectorAll('*'))) {
      for (const attr of Array.from(el.attributes)) {
        expect(attr.name.toLowerCase().startsWith('on')).toBe(false);
        expect(attr.value.toLowerCase()).not.toContain('javascript:');
      }
    }
    expect(html).not.toMatch(/<script\b/i);
    expect(html).not.toMatch(/https?:\/\//i);
    expect(html).toContain("default-src 'none'; img-src data:; style-src 'unsafe-inline';");
    // Escaped plain-text content
    expect(html).toContain(
      'Onboarding &lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt; &amp; Setup'
    );
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    // Embedded base64 PNG present
    expect(html).toContain(SAMPLE_PNG_DATA_URL);

    // Markdown export check
    const md = exportGuideToMarkdown(guide);
    expect(md).toContain('1. **Click Second**');
    expect(md).toContain('2. **Click First**');
  });

  it('AT7: preserves guide and IndexedDB blobs across restart, marks interrupted draft on tab close, and cleans up deleted step blobs', async () => {
    const { state, engine } = createMockHarness();
    await engine.startRecording(true);
    const tab1 = state.tabs.get(1)!;

    await engine.handleStepClicked(tab1, makeClickPayload('Click Step A'));
    await engine.handleStepClicked(tab1, makeClickPayload('Click Step B'));
    await flushAsync();

    // Simulate browser restart where recorded tab no longer exists
    state.tabs.delete(1);
    const freshHarness = createMockHarness();
    freshHarness.state.tabs.delete(1);
    await freshHarness.engine.reconcilePersistedSession();

    const guides = await getGuides();
    expect(guides).toHaveLength(1);
    expect(guides[0].status).toBe('interrupted');
    expect(guides[0].steps).toHaveLength(2);

    const shotIdA = guides[0].steps[0].screenshotId!;
    const shotIdB = guides[0].steps[1].screenshotId!;
    const blobA = await getScreenshotBlob(shotIdA);
    const blobB = await getScreenshotBlob(shotIdB);
    expect(blobA).not.toBeNull();
    expect(blobA!.size).toBeGreaterThan(0);
    expect(blobB).not.toBeNull();
    expect(blobB!.size).toBeGreaterThan(0);

    // Deleting step A must clean up its IndexedDB Blob while preserving step B's Blob
    await deleteStep(guides[0].id, guides[0].steps[0].id);
    expect(await getScreenshotBlob(shotIdA)).toBeNull();
    expect((await getScreenshotBlob(shotIdB))?.size).toBeGreaterThan(0);

    // Also test same-tab access-loss pause -> Resume on this page
    const navHarness = createMockHarness();
    await navHarness.engine.startRecording(true);
    navHarness.state.failInjectionOnTabs.add(1);
    await navHarness.engine.handleTabUpdated(1, {
      status: 'complete',
      url: 'https://another-origin.example.org/dashboard',
    });
    const pausedState = await navHarness.engine.getPopupState();
    expect(pausedState.session.status).toBe('paused');
    expect(pausedState.session.pauseReason).toBe('access_lost');

    // User grants activeTab by opening popup & clicking "Resume on this page"
    navHarness.state.failInjectionOnTabs.delete(1);
    const resumedState = await navHarness.engine.resumeRecording(true);
    expect(resumedState.session.status).toBe('recording');
    expect(resumedState.session.pauseReason).toBeNull();

    // Verify manual Blob round-trip
    const customBlob = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' });
    await saveScreenshotBlob('manual_test_blob', customBlob);
    const loaded = await getScreenshotBlob('manual_test_blob');
    expect(loaded?.size).toBe(3);
  });
});
