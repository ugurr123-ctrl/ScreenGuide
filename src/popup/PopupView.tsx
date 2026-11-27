import React from 'react';
import {
  AlertCircle,
  Camera,
  ExternalLink,
  Pause,
  Play,
  ShieldCheck,
  Square,
} from 'lucide-react';
import { BrandMark } from '../components/BrandMark';
import type { PopupStateSnapshot } from '../shared/types';

export interface PopupActions {
  onStartRecording: () => Promise<void>;
  onPauseRecording: () => Promise<void>;
  onResumeRecording: (onCurrentTab?: boolean) => Promise<void>;
  onStopRecording: () => Promise<void>;
  onOpenEditor: () => Promise<void>;
  onToggleScreenshots: (enabled: boolean) => Promise<void>;
  onSwitchToRecordedTab: () => Promise<void>;
}

interface PopupViewProps {
  state: PopupStateSnapshot;
  busy: boolean;
  error: string | null;
  actions: PopupActions;
}

export const PopupView: React.FC<PopupViewProps> = ({
  state,
  busy,
  error,
  actions,
}) => {
  const { session, settings, activeTab } = state;
  const isIdle = session.status === 'idle';
  const isRecording = session.status === 'recording';
  const isPaused = session.status === 'paused';

  const needsResumeOnThisPage =
    isPaused &&
    (session.pauseReason === 'access_lost' ||
      session.pauseReason === 'tab_switched' ||
      session.pauseReason === 'window_changed' ||
      !activeTab.isRecordedTab);

  const canStart = isIdle && !activeTab.isRestricted && !busy;
  const canPause = isRecording && !busy;
  const canResume = isPaused && !activeTab.isRestricted && !busy;
  const canStop = (isRecording || isPaused) && !busy;

  const statusLine = isRecording
    ? `Recording · ${session.stepCount} ${session.stepCount === 1 ? 'step' : 'steps'}`
    : isPaused
      ? `Paused · ${session.stepCount} ${session.stepCount === 1 ? 'step' : 'steps'}`
      : activeTab.isRestricted
        ? 'Unavailable on this page'
        : 'Ready to record';

  const pauseHint = (() => {
    if (!isPaused) return null;
    switch (session.pauseReason) {
      case 'access_lost':
        return 'Recording paused after navigating to a new page. Resume on this page to keep adding steps.';
      case 'tab_switched':
      case 'window_changed':
        return activeTab.isRecordedTab
          ? 'Recording paused when you switched tabs. Resume when ready.'
          : 'Recording paused because you switched to another tab. Switch back or resume on this page.';
      case 'restricted_page':
        return 'Recording paused because this browser page cannot be accessed. Navigate to a regular website to resume.';
      default:
        return 'Recording is paused. Resume to continue capturing clicks or stop to open the editor.';
    }
  })();

  const displayedError = error || session.lastError;

  return (
    <div className="w-[380px] bg-[#F8F7FC] text-[#131A36] select-none">
      {/* Header */}
      <header className="flex items-center justify-between gap-3 px-4 py-3.5 bg-white border-b border-[#E5E2F0]">
        <div className="flex items-center gap-2.5 min-w-0">
          <BrandMark size={28} />
          <div className="min-w-0">
            <h1 className="text-sm font-bold tracking-tight text-[#131A36] truncate">
              Tavriqelo ScreenGuide
            </h1>
            <p
              className={`text-xs font-medium tabular-nums truncate ${
                isRecording
                  ? 'text-[#DC2626]'
                  : isPaused
                    ? 'text-[#B45309]'
                    : 'text-[#565B73]'
              }`}
            >
              {statusLine}
            </p>
          </div>
        </div>
      </header>

      <div className="p-4 space-y-3.5">
        {/* Restricted page explanation */}
        {activeTab.isRestricted && (
          <div
            role="alert"
            className="flex items-start gap-2.5 p-3 rounded-lg bg-white border border-[#E5E2F0] text-xs text-[#131A36]"
          >
            <AlertCircle className="w-4 h-4 text-[#B45309] shrink-0 mt-0.5" aria-hidden="true" />
            <p className="leading-relaxed text-[#363C54]">
              {activeTab.restrictedReason ||
                'Recording is unavailable on Chrome internal and restricted pages.'}
            </p>
          </div>
        )}

        {/* Pause context hint */}
        {pauseHint && !activeTab.isRestricted && (
          <div className="p-3 rounded-lg bg-white border border-[#E5E2F0] text-xs text-[#363C54] space-y-2">
            <p className="leading-relaxed">{pauseHint}</p>
            {session.pauseReason === 'tab_switched' && !activeTab.isRecordedTab && (
              <button
                type="button"
                onClick={() => void actions.onSwitchToRecordedTab()}
                disabled={busy}
                className="text-xs font-semibold text-[#6D28D9] hover:text-[#5B21B6] underline underline-offset-2 cursor-pointer"
              >
                Return to recorded tab
              </button>
            )}
          </div>
        )}

        {/* First-recording privacy disclosure */}
        {isIdle && !settings.privacyNoticeDismissed && !activeTab.isRestricted && (
          <div className="flex items-start gap-2.5 p-3 rounded-lg bg-[#EDE9FE]/55 border border-[#DDD6FE] text-xs text-[#131A36]">
            <ShieldCheck className="w-4 h-4 text-[#6D28D9] shrink-0 mt-0.5" aria-hidden="true" />
            <p className="leading-relaxed text-[#2D2A4A]">
              Screenshots may include private details visible on the page. Password and
              payment fields are excluded or masked automatically, and you can turn off
              screenshots below.
            </p>
          </div>
        )}

        {/* Error banner */}
        {displayedError && (
          <div
            role="alert"
            className="flex items-start gap-2.5 p-3 rounded-lg bg-[#FEF2F2] border border-[#FECACA] text-xs text-[#991B1B]"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <p className="leading-relaxed">{displayedError}</p>
          </div>
        )}

        {/* Primary Action Area */}
        <div className="space-y-2">
          {isIdle && (
            <button
              type="button"
              onClick={() => void actions.onStartRecording()}
              disabled={!canStart}
              className="w-full h-11 px-4 rounded-lg bg-[#6D28D9] hover:bg-[#5B21B6] disabled:bg-[#D5D1E4] disabled:text-[#6B7088] text-white text-sm font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
            >
              <Play className="w-4 h-4 fill-current" aria-hidden="true" />
              <span>Start recording</span>
            </button>
          )}

          {isRecording && (
            <button
              type="button"
              onClick={() => void actions.onStopRecording()}
              disabled={!canStop}
              className="w-full h-11 px-4 rounded-lg bg-[#DC2626] hover:bg-[#B91C1C] disabled:opacity-50 text-white text-sm font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Square className="w-4 h-4 fill-current" aria-hidden="true" />
              <span>Stop &amp; open editor</span>
            </button>
          )}

          {isPaused && (
            <button
              type="button"
              onClick={() => void actions.onResumeRecording(needsResumeOnThisPage)}
              disabled={!canResume}
              className="w-full h-11 px-4 rounded-lg bg-[#6D28D9] hover:bg-[#5B21B6] disabled:bg-[#D5D1E4] disabled:text-[#6B7088] text-white text-sm font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
            >
              <Play className="w-4 h-4 fill-current" aria-hidden="true" />
              <span>{needsResumeOnThisPage ? 'Resume on this page' : 'Resume'}</span>
            </button>
          )}

          {/* Secondary Recording State Controls — all core controls present & enabled by state */}
          <div className="grid grid-cols-3 gap-2">
            <button
              type="button"
              onClick={() => void actions.onPauseRecording()}
              disabled={!canPause}
              className="h-9 px-2.5 rounded-lg bg-white border border-[#E5E2F0] hover:bg-[#F3F1FA] disabled:opacity-45 disabled:hover:bg-white text-xs font-semibold text-[#131A36] flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
            >
              <Pause className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Pause</span>
            </button>

            <button
              type="button"
              onClick={() => void actions.onResumeRecording(needsResumeOnThisPage)}
              disabled={!canResume}
              className="h-9 px-2.5 rounded-lg bg-white border border-[#E5E2F0] hover:bg-[#F3F1FA] disabled:opacity-45 disabled:hover:bg-white text-xs font-semibold text-[#131A36] flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
            >
              <Play className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Resume</span>
            </button>

            <button
              type="button"
              onClick={() => void actions.onStopRecording()}
              disabled={!canStop}
              className="h-9 px-2.5 rounded-lg bg-white border border-[#E5E2F0] hover:bg-[#FEF2F2] hover:border-[#FECACA] hover:text-[#B91C1C] disabled:opacity-45 disabled:hover:bg-white disabled:hover:border-[#E5E2F0] disabled:hover:text-[#131A36] text-xs font-semibold text-[#131A36] flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
            >
              <Square className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Stop</span>
            </button>
          </div>
        </div>

        {/* Screenshot Capture Option */}
        <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-lg bg-white border border-[#E5E2F0]">
          <div className="flex items-center gap-2.5 min-w-0">
            <Camera className="w-4 h-4 text-[#565B73] shrink-0" aria-hidden="true" />
            <div className="min-w-0">
              <label
                htmlFor="sg-capture-screenshots-toggle"
                className="block text-xs font-semibold text-[#131A36] cursor-pointer"
              >
                Capture screenshots
              </label>
              <p className="text-[11px] text-[#565B73]">
                {settings.captureScreenshots
                  ? 'Captures visible tab with auto-masking'
                  : 'Text-only steps without screenshots'}
              </p>
            </div>
          </div>
          <button
            id="sg-capture-screenshots-toggle"
            type="button"
            role="switch"
            aria-checked={settings.captureScreenshots}
            disabled={busy}
            onClick={() => void actions.onToggleScreenshots(!settings.captureScreenshots)}
            className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
              settings.captureScreenshots ? 'bg-[#6D28D9]' : 'bg-[#CBD0DF]'
            }`}
          >
            <span className="sr-only">Capture screenshots</span>
            <span
              className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow-xs transition-transform ${
                settings.captureScreenshots ? 'translate-x-[18px]' : 'translate-x-[3px]'
              }`}
            />
          </button>
        </div>

        {/* Open Guide Editor */}
        <button
          type="button"
          onClick={() => void actions.onOpenEditor()}
          disabled={busy}
          className="w-full h-10 px-4 rounded-lg bg-white border border-[#E5E2F0] hover:border-[#6D28D9]/40 hover:bg-[#F3F1FA] text-xs font-semibold text-[#131A36] flex items-center justify-between transition-colors cursor-pointer whitespace-nowrap"
        >
          <span>Open guide editor</span>
          <span className="flex items-center gap-1.5 text-[#565B73] tabular-nums">
            <span>
              {state.guideCount} {state.guideCount === 1 ? 'guide' : 'guides'}
            </span>
            <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
          </span>
        </button>
      </div>
    </div>
  );
};
