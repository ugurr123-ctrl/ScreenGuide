import { RecordingEngine, type ChromeAdapter, type TabInfo } from './recording-engine';
import type { RuntimeMessage } from '../shared/types';

const chromeAdapter: ChromeAdapter = {
  async queryActiveTab(): Promise<TabInfo | null> {
    const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const tab = tabs[0];
    if (!tab) return null;
    return {
      id: tab.id,
      windowId: tab.windowId,
      url: tab.url,
      active: Boolean(tab.active),
      status: tab.status,
    };
  },

  async getTab(tabId: number): Promise<TabInfo | null> {
    try {
      const tab = await chrome.tabs.get(tabId);
      return {
        id: tab.id,
        windowId: tab.windowId,
        url: tab.url,
        active: Boolean(tab.active),
        status: tab.status,
      };
    } catch {
      return null;
    }
  },

  async focusTab(tabId: number, windowId: number): Promise<void> {
    await chrome.windows.update(windowId, { focused: true });
    await chrome.tabs.update(tabId, { active: true });
  },

  async injectContentScript(tabId: number): Promise<void> {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content-script.js'],
    });
  },

  async sendDeactivateToTab(tabId: number): Promise<void> {
    await chrome.tabs.sendMessage(tabId, { type: 'CONTENT_DEACTIVATE' });
  },

  async captureVisibleTab(windowId: number): Promise<string> {
    return chrome.tabs.captureVisibleTab(windowId, { format: 'png' });
  },

  async openEditorTab(guideId?: string): Promise<void> {
    const path = guideId
      ? `editor.html?guideId=${encodeURIComponent(guideId)}`
      : 'editor.html';
    const url = chrome.runtime.getURL(path);
    await chrome.tabs.create({ url });
  },

  async setBadge(text: string, color: string): Promise<void> {
    await chrome.action.setBadgeBackgroundColor({ color });
    await chrome.action.setBadgeText({ text });
  },
};

const engine = new RecordingEngine(chromeAdapter);

chrome.runtime.onInstalled.addListener(() => {
  void engine.reconcilePersistedSession();
});

chrome.runtime.onStartup.addListener(() => {
  void engine.reconcilePersistedSession();
});

chrome.tabs.onActivated.addListener((activeInfo) => {
  void engine.handleTabActivated(activeInfo.tabId, activeInfo.windowId);
});

chrome.windows.onFocusChanged.addListener((windowId) => {
  void engine.handleWindowFocusChanged(windowId);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void engine.handleTabRemoved(tabId);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  void engine.handleTabUpdated(tabId, {
    status: changeInfo.status,
    url: changeInfo.url,
  });
});

chrome.runtime.onMessage.addListener(
  (message: RuntimeMessage, sender, sendResponse) => {
    const handle = async (): Promise<unknown> => {
      switch (message.type) {
        case 'GET_POPUP_STATE':
          return engine.getPopupState();

        case 'START_RECORDING':
          return engine.startRecording(message.captureScreenshots);

        case 'PAUSE_RECORDING':
          return engine.pauseRecording('user');

        case 'RESUME_RECORDING':
          return engine.resumeRecording(Boolean(message.onCurrentTab));

        case 'STOP_RECORDING':
          return engine.stopRecording();

        case 'OPEN_EDITOR':
          await chromeAdapter.openEditorTab(message.guideId);
          return { ok: true };

        case 'SET_CAPTURE_SCREENSHOTS':
          return engine.setCaptureScreenshots(message.enabled);

        case 'DISMISS_PRIVACY_NOTICE':
          return engine.dismissPrivacyNotice();

        case 'SWITCH_TO_RECORDED_TAB':
          return engine.switchToRecordedTab();

        case 'PAGE_UNLOADING':
          engine.handlePageUnloading(sender.tab?.id, message.pageInstanceId);
          return { ok: true };

        case 'STEP_CLICKED': {
          const senderTab: TabInfo | undefined = sender.tab
            ? {
                id: sender.tab.id,
                windowId: sender.tab.windowId,
                url: sender.tab.url,
                active: Boolean(sender.tab.active),
                status: sender.tab.status,
              }
            : undefined;
          return engine.handleStepClicked(senderTab, message.payload);
        }

        default:
          return { ok: false };
      }
    };

    handle()
      .then((res) => sendResponse(res))
      .catch((err) => {
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : 'Unexpected extension error',
        });
      });

    return true;
  }
);
