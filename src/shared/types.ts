export type RecordingStatus = 'idle' | 'recording' | 'paused';

export type PauseReason =
  | 'user'
  | 'tab_switched'
  | 'access_lost'
  | 'restricted_page'
  | 'window_changed'
  | null;

export type ScreenshotStatus =
  | 'attached'
  | 'disabled'
  | 'skipped_navigation'
  | 'skipped_unverified_mask'
  | 'skipped_tab_mismatch'
  | 'skipped_rate_limit'
  | 'skipped_error'
  | 'none';

export interface RectBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface NormalizedRect {
  xRatio: number;
  yRatio: number;
  widthRatio: number;
  heightRatio: number;
}

export interface ClickPoint {
  xRatio: number;
  yRatio: number;
}

export interface StepRecord {
  id: string;
  order: number;
  title: string;
  description: string;
  timestamp: number;
  clickPoint: ClickPoint | null;
  screenshotId: string | null;
  screenshotStatus: ScreenshotStatus;
  autoMaskedCount: number;
  manualRedactionCount: number;
  showClickMarker: boolean;
}

export type GuideStatus = 'draft' | 'interrupted' | 'completed';

export interface GuideRecord {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  status: GuideStatus;
  steps: StepRecord[];
}

export interface RecordingSession {
  status: RecordingStatus;
  guideId: string | null;
  tabId: number | null;
  windowId: number | null;
  captureScreenshots: boolean;
  pauseReason: PauseReason;
  startedAt: number | null;
  stepCount: number;
  lastError: string | null;
}

export interface ExtensionSettings {
  captureScreenshots: boolean;
  privacyNoticeDismissed: boolean;
}

export interface ClickEventPayload {
  eventId: string;
  pageInstanceId: string;
  timestamp: number;
  title: string;
  clientX: number;
  clientY: number;
  viewportWidth: number;
  viewportHeight: number;
  devicePixelRatio: number;
  sensitiveRects: RectBox[];
  maskVerification: 'verified' | 'unverified';
  unverifiedReason?: string;
}

export interface PopupStateSnapshot {
  session: RecordingSession;
  settings: ExtensionSettings;
  activeTab: {
    id: number | null;
    windowId: number | null;
    isRestricted: boolean;
    restrictedReason: string | null;
    isRecordedTab: boolean;
  };
  guideCount: number;
}

export type RuntimeMessage =
  | { type: 'GET_POPUP_STATE' }
  | { type: 'START_RECORDING'; captureScreenshots: boolean }
  | { type: 'PAUSE_RECORDING' }
  | { type: 'RESUME_RECORDING'; onCurrentTab?: boolean }
  | { type: 'STOP_RECORDING' }
  | { type: 'OPEN_EDITOR'; guideId?: string }
  | { type: 'SET_CAPTURE_SCREENSHOTS'; enabled: boolean }
  | { type: 'DISMISS_PRIVACY_NOTICE' }
  | { type: 'SWITCH_TO_RECORDED_TAB' }
  | { type: 'STEP_CLICKED'; payload: ClickEventPayload }
  | { type: 'PAGE_UNLOADING'; pageInstanceId: string }
  | { type: 'CONTENT_PING' }
  | { type: 'CONTENT_DEACTIVATE' };
