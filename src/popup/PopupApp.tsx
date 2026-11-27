import React, { useCallback, useEffect, useState } from 'react';
import { PopupView, type PopupActions } from './PopupView';
import { DEFAULT_SESSION, DEFAULT_SETTINGS, subscribeStorageChanges } from '../shared/storage';
import type { PopupStateSnapshot, RuntimeMessage } from '../shared/types';

function sendRuntimeMessage<T>(message: RuntimeMessage): Promise<T> {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message || 'Extension communication failed.'));
        return;
      }
      resolve(response as T);
    });
  });
}

const FALLBACK_STATE: PopupStateSnapshot = {
  session: DEFAULT_SESSION,
  settings: DEFAULT_SETTINGS,
  activeTab: {
    id: null,
    windowId: null,
    isRestricted: false,
    restrictedReason: null,
    isRecordedTab: false,
  },
  guideCount: 0,
};

export const PopupApp: React.FC = () => {
  const [state, setState] = useState<PopupStateSnapshot>(FALLBACK_STATE);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refreshState = useCallback(async () => {
    try {
      const next = await sendRuntimeMessage<PopupStateSnapshot>({
        type: 'GET_POPUP_STATE',
      });
      if (next && next.session) {
        setState(next);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to read extension state.');
    }
  }, []);

  useEffect(() => {
    void refreshState();
    return subscribeStorageChanges(() => {
      void refreshState();
    });
  }, [refreshState]);

  const runAction = useCallback(async (fn: () => Promise<PopupStateSnapshot | void>) => {
    setBusy(true);
    setError(null);
    try {
      const result = await fn();
      if (result && result.session) {
        setState(result);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed.');
    } finally {
      setBusy(false);
    }
  }, []);

  const actions: PopupActions = {
    onStartRecording: async () => {
      await runAction(() =>
        sendRuntimeMessage<PopupStateSnapshot>({
          type: 'START_RECORDING',
          captureScreenshots: state.settings.captureScreenshots,
        })
      );
    },
    onPauseRecording: async () => {
      await runAction(() =>
        sendRuntimeMessage<PopupStateSnapshot>({ type: 'PAUSE_RECORDING' })
      );
    },
    onResumeRecording: async (onCurrentTab = false) => {
      await runAction(() =>
        sendRuntimeMessage<PopupStateSnapshot>({
          type: 'RESUME_RECORDING',
          onCurrentTab,
        })
      );
    },
    onStopRecording: async () => {
      await runAction(async () => {
        const res = await sendRuntimeMessage<{
          guideId: string | null;
          snapshot: PopupStateSnapshot;
        }>({ type: 'STOP_RECORDING' });
        window.close();
        return res?.snapshot;
      });
    },
    onOpenEditor: async () => {
      await runAction(async () => {
        await sendRuntimeMessage({ type: 'OPEN_EDITOR' });
        window.close();
      });
    },
    onToggleScreenshots: async (enabled: boolean) => {
      await runAction(() =>
        sendRuntimeMessage<PopupStateSnapshot>({
          type: 'SET_CAPTURE_SCREENSHOTS',
          enabled,
        })
      );
    },
    onSwitchToRecordedTab: async () => {
      await runAction(() =>
        sendRuntimeMessage<PopupStateSnapshot>({ type: 'SWITCH_TO_RECORDED_TAB' })
      );
    },
  };

  return <PopupView state={state} busy={busy} error={error} actions={actions} />;
};
