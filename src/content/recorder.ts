import {
  buildStepTitle,
  ClickDeduplicator,
  resolveInteractiveTarget,
} from '../shared/click-classifier';
import {
  detectVisibleSensitiveRegions,
  isSensitiveTarget,
} from '../shared/privacy';
import type { ClickEventPayload, RuntimeMessage } from '../shared/types';

interface RecorderHandle {
  teardown: () => void;
}

declare global {
  interface Window {
    __TAVRIQELO_SCREENGUIDE_RECORDER__?: RecorderHandle;
  }
}

function createUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Installs a lightweight, privacy-first click listener on the active tab.
 * Listens strictly to trusted left clicks; ignores scroll, hover, keystrokes,
 * typed values, clipboard content, and sensitive input fields.
 */
export function installRecorder(
  win: Window = window,
  doc: Document = document,
  dispatchMessage: (msg: RuntimeMessage) => void = (msg) => {
    try {
      chrome.runtime.sendMessage(msg, () => {
        // Ignore lastError when service worker restarts or tab closes
        void chrome.runtime?.lastError;
      });
    } catch {
      // Extension context invalidated
    }
  }
): RecorderHandle {
  // Clean up any previous injection on this document to avoid duplicate listeners
  win.__TAVRIQELO_SCREENGUIDE_RECORDER__?.teardown();

  const pageInstanceId = createUuid();
  const deduplicator = new ClickDeduplicator(250, 4);
  let active = true;

  const onClick = (event: MouseEvent): void => {
    if (!active) return;

    // Only record trusted primary (left) button clicks
    if (!event.isTrusted || event.button !== 0) {
      return;
    }

    const rawTarget = event.target instanceof Element ? event.target : null;
    if (!rawTarget) return;

    // Exclude password, verification code, payment, and user-marked private targets
    if (isSensitiveTarget(rawTarget)) {
      return;
    }

    const interactiveTarget = resolveInteractiveTarget(rawTarget);
    if (!interactiveTarget || isSensitiveTarget(interactiveTarget)) {
      return;
    }

    const title = buildStepTitle(interactiveTarget);
    const now = Date.now();

    if (
      deduplicator.isDuplicate({
        timestamp: now,
        clientX: event.clientX,
        clientY: event.clientY,
        title,
        tagName: interactiveTarget.tagName.toLowerCase(),
      })
    ) {
      return;
    }

    const sensitiveScan = detectVisibleSensitiveRegions(doc, win);

    const payload: ClickEventPayload = {
      eventId: createUuid(),
      pageInstanceId,
      timestamp: now,
      title,
      clientX: event.clientX,
      clientY: event.clientY,
      viewportWidth: win.innerWidth,
      viewportHeight: win.innerHeight,
      devicePixelRatio: win.devicePixelRatio || 1,
      sensitiveRects: sensitiveScan.rects,
      maskVerification: sensitiveScan.maskVerification,
      unverifiedReason: sensitiveScan.unverifiedReason,
    };

    dispatchMessage({ type: 'STEP_CLICKED', payload });
  };

  const notifyUnloading = (): void => {
    if (!active) return;
    dispatchMessage({ type: 'PAGE_UNLOADING', pageInstanceId });
  };

  const onRuntimeMessage = (
    message: RuntimeMessage,
    _sender: chrome.runtime.MessageSender,
    sendResponse: (resp: unknown) => void
  ): void => {
    if (message.type === 'CONTENT_DEACTIVATE') {
      teardown();
      sendResponse({ ok: true });
    } else if (message.type === 'CONTENT_PING') {
      sendResponse({ ok: active, pageInstanceId });
    }
  };

  const teardown = (): void => {
    if (!active) return;
    active = false;
    doc.removeEventListener('click', onClick, true);
    win.removeEventListener('beforeunload', notifyUnloading);
    win.removeEventListener('pagehide', notifyUnloading);
    if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
      chrome.runtime.onMessage.removeListener(onRuntimeMessage);
    }
    if (win.__TAVRIQELO_SCREENGUIDE_RECORDER__?.teardown === teardown) {
      delete win.__TAVRIQELO_SCREENGUIDE_RECORDER__;
    }
  };

  // Capture phase ensures we read click metadata before handlers mutate or navigate the DOM
  doc.addEventListener('click', onClick, true);
  win.addEventListener('beforeunload', notifyUnloading);
  win.addEventListener('pagehide', notifyUnloading);

  if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener(onRuntimeMessage);
  }

  const handle: RecorderHandle = { teardown };
  win.__TAVRIQELO_SCREENGUIDE_RECORDER__ = handle;
  return handle;
}

// Auto-install when injected into a real Chrome tab via chrome.scripting.executeScript
if (typeof chrome !== 'undefined' && Boolean(chrome.runtime?.id)) {
  installRecorder();
}
