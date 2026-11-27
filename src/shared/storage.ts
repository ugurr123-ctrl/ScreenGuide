import { deleteScreenshotBlob, deleteScreenshotBlobs } from './media-db';
import { storageWriteQueue } from './storage-queue';
import type {
  ExtensionSettings,
  GuideRecord,
  GuideStatus,
  RecordingSession,
  ScreenshotStatus,
  StepRecord,
} from './types';

const KEYS = {
  GUIDES: 'sg_guides_v1',
  SESSION: 'sg_session_v1',
  SETTINGS: 'sg_settings_v1',
} as const;

export const DEFAULT_SESSION: RecordingSession = {
  status: 'idle',
  guideId: null,
  tabId: null,
  windowId: null,
  captureScreenshots: true,
  pauseReason: null,
  startedAt: null,
  stepCount: 0,
  lastError: null,
};

export const DEFAULT_SETTINGS: ExtensionSettings = {
  captureScreenshots: true,
  privacyNoticeDismissed: false,
};

function hasChromeStorage(): boolean {
  return (
    typeof chrome !== 'undefined' &&
    Boolean(chrome.storage) &&
    Boolean(chrome.storage.local)
  );
}

async function rawGet<T>(key: string, fallback: T): Promise<T> {
  if (hasChromeStorage()) {
    const result = await chrome.storage.local.get(key);
    return (result[key] as T) ?? fallback;
  }
  try {
    const raw = globalThis.localStorage?.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

const localSubscribers = new Set<() => void>();

async function rawSet<T>(key: string, value: T): Promise<void> {
  if (hasChromeStorage()) {
    await chrome.storage.local.set({ [key]: value });
    return;
  }
  globalThis.localStorage?.setItem(key, JSON.stringify(value));
  for (const listener of localSubscribers) {
    try {
      listener();
    } catch {
      // ignore subscriber errors
    }
  }
}

export function createId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function normalizeStepOrders(steps: StepRecord[]): StepRecord[] {
  return steps.map((step, index) => ({
    ...step,
    order: index + 1,
  }));
}

export async function getGuides(): Promise<GuideRecord[]> {
  const guides = await rawGet<GuideRecord[]>(KEYS.GUIDES, []);
  return [...guides].sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function getGuideById(guideId: string): Promise<GuideRecord | null> {
  const guides = await rawGet<GuideRecord[]>(KEYS.GUIDES, []);
  return guides.find((g) => g.id === guideId) ?? null;
}

export async function getRecordingSession(): Promise<RecordingSession> {
  const session = await rawGet<RecordingSession | null>(KEYS.SESSION, null);
  return session ? { ...DEFAULT_SESSION, ...session } : { ...DEFAULT_SESSION };
}

export async function saveRecordingSession(session: RecordingSession): Promise<RecordingSession> {
  return storageWriteQueue.enqueue(async () => {
    await rawSet(KEYS.SESSION, session);
    return session;
  });
}

export async function getSettings(): Promise<ExtensionSettings> {
  const settings = await rawGet<ExtensionSettings | null>(KEYS.SETTINGS, null);
  return settings ? { ...DEFAULT_SETTINGS, ...settings } : { ...DEFAULT_SETTINGS };
}

export async function updateSettings(
  patch: Partial<ExtensionSettings>
): Promise<ExtensionSettings> {
  return storageWriteQueue.enqueue(async () => {
    const current = await getSettings();
    const next = { ...current, ...patch };
    await rawSet(KEYS.SETTINGS, next);
    return next;
  });
}

export async function createGuide(options?: {
  title?: string;
  status?: GuideStatus;
}): Promise<GuideRecord> {
  return storageWriteQueue.enqueue(async () => {
    const guides = await rawGet<GuideRecord[]>(KEYS.GUIDES, []);
    const now = Date.now();
    const guide: GuideRecord = {
      id: createId('guide'),
      title: options?.title?.trim() || 'Untitled Guide',
      createdAt: now,
      updatedAt: now,
      status: options?.status ?? 'draft',
      steps: [],
    };
    await rawSet(KEYS.GUIDES, [guide, ...guides]);
    return guide;
  });
}

export async function updateGuideMetadata(
  guideId: string,
  patch: Partial<Pick<GuideRecord, 'title' | 'status'>>
): Promise<GuideRecord | null> {
  return storageWriteQueue.enqueue(async () => {
    const guides = await rawGet<GuideRecord[]>(KEYS.GUIDES, []);
    let updated: GuideRecord | null = null;
    const nextGuides = guides.map((g) => {
      if (g.id !== guideId) return g;
      updated = {
        ...g,
        ...patch,
        updatedAt: Date.now(),
      };
      return updated;
    });
    if (updated) {
      await rawSet(KEYS.GUIDES, nextGuides);
    }
    return updated;
  });
}

export async function appendStepToGuide(
  guideId: string,
  stepInput: Omit<StepRecord, 'order'>
): Promise<{ guide: GuideRecord; step: StepRecord } | null> {
  return storageWriteQueue.enqueue(async () => {
    const guides = await rawGet<GuideRecord[]>(KEYS.GUIDES, []);
    let updatedGuide: GuideRecord | null = null;
    let addedStep: StepRecord | null = null;

    const nextGuides = guides.map((g) => {
      if (g.id !== guideId) return g;
      const step: StepRecord = {
        ...stepInput,
        order: g.steps.length + 1,
      };
      addedStep = step;
      updatedGuide = {
        ...g,
        updatedAt: Date.now(),
        steps: [...g.steps, step],
      };
      return updatedGuide;
    });

    if (updatedGuide && addedStep) {
      await rawSet(KEYS.GUIDES, nextGuides);
      return { guide: updatedGuide, step: addedStep };
    }
    return null;
  });
}

export async function updateStep(
  guideId: string,
  stepId: string,
  patch: Partial<
    Pick<
      StepRecord,
      | 'title'
      | 'description'
      | 'screenshotId'
      | 'screenshotStatus'
      | 'autoMaskedCount'
      | 'manualRedactionCount'
      | 'showClickMarker'
      | 'clickPoint'
    >
  >
): Promise<GuideRecord | null> {
  let replacedScreenshotId: string | null = null;

  const updated = await storageWriteQueue.enqueue(async () => {
    const guides = await rawGet<GuideRecord[]>(KEYS.GUIDES, []);
    let targetGuide: GuideRecord | null = null;

    const nextGuides = guides.map((g) => {
      if (g.id !== guideId) return g;
      const nextSteps = g.steps.map((s) => {
        if (s.id !== stepId) return s;
        if (
          patch.screenshotId !== undefined &&
          s.screenshotId &&
          s.screenshotId !== patch.screenshotId
        ) {
          replacedScreenshotId = s.screenshotId;
        }
        return { ...s, ...patch };
      });
      targetGuide = {
        ...g,
        updatedAt: Date.now(),
        steps: nextSteps,
      };
      return targetGuide;
    });

    if (targetGuide) {
      await rawSet(KEYS.GUIDES, nextGuides);
    }
    return targetGuide;
  });

  if (replacedScreenshotId) {
    await deleteScreenshotBlob(replacedScreenshotId).catch(() => undefined);
  }
  return updated;
}

export async function attachStepScreenshot(
  guideId: string,
  stepId: string,
  screenshotId: string | null,
  screenshotStatus: ScreenshotStatus,
  autoMaskedCount = 0
): Promise<GuideRecord | null> {
  return updateStep(guideId, stepId, {
    screenshotId,
    screenshotStatus,
    autoMaskedCount,
  });
}

export async function reorderStep(
  guideId: string,
  stepId: string,
  direction: 'up' | 'down'
): Promise<GuideRecord | null> {
  return storageWriteQueue.enqueue(async () => {
    const guides = await rawGet<GuideRecord[]>(KEYS.GUIDES, []);
    let targetGuide: GuideRecord | null = null;

    const nextGuides = guides.map((g) => {
      if (g.id !== guideId) return g;
      const idx = g.steps.findIndex((s) => s.id === stepId);
      if (idx === -1) return g;
      const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
      if (swapIdx < 0 || swapIdx >= g.steps.length) {
        targetGuide = g;
        return g;
      }
      const nextSteps = [...g.steps];
      const temp = nextSteps[idx];
      nextSteps[idx] = nextSteps[swapIdx];
      nextSteps[swapIdx] = temp;
      targetGuide = {
        ...g,
        updatedAt: Date.now(),
        steps: normalizeStepOrders(nextSteps),
      };
      return targetGuide;
    });

    if (targetGuide) {
      await rawSet(KEYS.GUIDES, nextGuides);
    }
    return targetGuide;
  });
}

export async function deleteStep(
  guideId: string,
  stepId: string
): Promise<GuideRecord | null> {
  let screenshotToDelete: string | null = null;

  const updated = await storageWriteQueue.enqueue(async () => {
    const guides = await rawGet<GuideRecord[]>(KEYS.GUIDES, []);
    let targetGuide: GuideRecord | null = null;

    const nextGuides = guides.map((g) => {
      if (g.id !== guideId) return g;
      const removing = g.steps.find((s) => s.id === stepId);
      if (removing?.screenshotId) {
        screenshotToDelete = removing.screenshotId;
      }
      const remaining = normalizeStepOrders(g.steps.filter((s) => s.id !== stepId));
      targetGuide = {
        ...g,
        updatedAt: Date.now(),
        steps: remaining,
      };
      return targetGuide;
    });

    if (targetGuide) {
      await rawSet(KEYS.GUIDES, nextGuides);
    }
    return targetGuide;
  });

  if (screenshotToDelete) {
    await deleteScreenshotBlob(screenshotToDelete).catch(() => undefined);
  }
  return updated;
}

export async function deleteGuide(guideId: string): Promise<void> {
  let screenshotsToDelete: string[] = [];

  await storageWriteQueue.enqueue(async () => {
    const guides = await rawGet<GuideRecord[]>(KEYS.GUIDES, []);
    const target = guides.find((g) => g.id === guideId);
    if (target) {
      screenshotsToDelete = target.steps
        .map((s) => s.screenshotId)
        .filter((id): id is string => Boolean(id));
    }
    const remaining = guides.filter((g) => g.id !== guideId);
    await rawSet(KEYS.GUIDES, remaining);
  });

  if (screenshotsToDelete.length > 0) {
    await deleteScreenshotBlobs(screenshotsToDelete).catch(() => undefined);
  }
}

export function subscribeStorageChanges(listener: () => void): () => void {
  if (hasChromeStorage() && chrome.storage.onChanged) {
    const handler = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string
    ) => {
      if (areaName === 'local' && (changes[KEYS.GUIDES] || changes[KEYS.SESSION] || changes[KEYS.SETTINGS])) {
        listener();
      }
    };
    chrome.storage.onChanged.addListener(handler);
    return () => chrome.storage.onChanged.removeListener(handler);
  }

  localSubscribers.add(listener);
  const handler = (e: StorageEvent) => {
    if (!e.key || e.key === KEYS.GUIDES || e.key === KEYS.SESSION || e.key === KEYS.SETTINGS) {
      listener();
    }
  };
  globalThis.addEventListener?.('storage', handler);
  return () => {
    localSubscribers.delete(listener);
    globalThis.removeEventListener?.('storage', handler);
  };
}
