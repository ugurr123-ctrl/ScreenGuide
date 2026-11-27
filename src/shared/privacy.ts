import type { RectBox } from './types';

const SENSITIVE_AUTOCOMPLETE_TOKENS = new Set([
  'current-password',
  'new-password',
  'one-time-code',
  'cc-name',
  'cc-given-name',
  'cc-additional-name',
  'cc-family-name',
  'cc-number',
  'cc-exp',
  'cc-exp-month',
  'cc-exp-year',
  'cc-csc',
  'cc-type',
]);

const SENSITIVE_ATTR_PATTERN =
  /\b(pass(word|wd|code|phrase)?|pwd|pin|otp|2fa|mfa|totp|verification[\s_-]?code|auth[\s_-]?code|security[\s_-]?code|cvv|cvc|csc|card[\s_-]?num(ber)?|credit[\s_-]?card|debit[\s_-]?card|cc[\s_-]?(num|exp|csc|cvv|cvc)|expir(y|ation)|iban|routing[\s_-]?num|account[\s_-]?num|ssn|social[\s_-]?security|tax[\s_-]?id|secret|private[\s_-]?key|api[\s_-]?key|access[\s_-]?token|bearer)\b/i;

const PRIVATE_MARKER_ATTRS = [
  'data-screenguide-private',
  'data-private',
  'data-sensitive',
  'data-redact',
  'data-mask',
  'data-sg-private',
];

const PAYMENT_IFRAME_PATTERN =
  /(stripe\.com|js\.stripe|braintreegateway|paypal\.com|adyen|checkout\.com|square\.site|squareup|authorize\.net|pay\.google|applepay|card|payment|checkout)/i;

export interface SensitiveScanResult {
  rects: RectBox[];
  maskVerification: 'verified' | 'unverified';
  unverifiedReason?: string;
}

function hasPrivateMarker(el: Element): boolean {
  for (const attr of PRIVATE_MARKER_ATTRS) {
    if (el.hasAttribute(attr)) {
      const val = el.getAttribute(attr);
      if (val !== 'false' && val !== '0') {
        return true;
      }
    }
  }
  if (el.classList.contains('screenguide-private') || el.classList.contains('sg-private')) {
    return true;
  }
  return false;
}

function getAssociatedLabelText(el: Element): string {
  const parts: string[] = [];
  const id = el.getAttribute('id');
  if (id && el.ownerDocument) {
    try {
      const escaped = id.replace(/(["\\])/g, '\\$1');
      const labels = el.ownerDocument.querySelectorAll(`label[for="${escaped}"]`);
      labels.forEach((lbl) => {
        if (lbl.textContent) parts.push(lbl.textContent);
      });
    } catch {
      // ignore selector errors on exotic IDs
    }
  }
  const wrappingLabel = el.closest('label');
  if (wrappingLabel && wrappingLabel.textContent) {
    parts.push(wrappingLabel.textContent);
  }
  return parts.join(' ').trim();
}

/**
 * Checks whether a single element (without ever reading `.value`) represents
 * a password, verification code, payment field, secret, or user-marked private element.
 */
export function isSensitiveNode(el: Element | null): boolean {
  if (!el) return false;

  if (hasPrivateMarker(el)) {
    return true;
  }

  const tag = el.tagName.toLowerCase();
  if (tag === 'input') {
    const inputType = (el.getAttribute('type') || 'text').toLowerCase();
    if (inputType === 'password') {
      return true;
    }
  }

  const autocomplete = (el.getAttribute('autocomplete') || '').toLowerCase();
  if (autocomplete) {
    for (const token of autocomplete.split(/\s+/)) {
      if (SENSITIVE_AUTOCOMPLETE_TOKENS.has(token)) {
        return true;
      }
    }
  }

  const isField =
    tag === 'input' ||
    tag === 'textarea' ||
    tag === 'select' ||
    el.getAttribute('contenteditable') === 'true' ||
    el.getAttribute('role') === 'textbox';

  if (isField) {
    const metadata = [
      el.getAttribute('name') || '',
      el.getAttribute('id') || '',
      el.getAttribute('placeholder') || '',
      el.getAttribute('aria-label') || '',
      el.getAttribute('data-testid') || '',
      getAssociatedLabelText(el),
    ].join(' ');

    if (SENSITIVE_ATTR_PATTERN.test(metadata)) {
      return true;
    }
  }

  return false;
}

/**
 * Walks up the ancestor chain to check if the clicked node or any containing
 * private/sensitive wrapper is excluded from recording.
 */
export function isSensitiveTarget(el: Element | null): boolean {
  let current: Element | null = el;
  let depth = 0;
  while (current && depth < 12) {
    if (isSensitiveNode(current)) {
      return true;
    }
    // Check if clicking a <label for="sensitive-input">
    if (current.tagName.toLowerCase() === 'label') {
      const forId = current.getAttribute('for');
      if (forId && current.ownerDocument) {
        const targetField = current.ownerDocument.getElementById(forId);
        if (targetField && isSensitiveNode(targetField)) {
          return true;
        }
      }
      const nestedInput = current.querySelector('input, textarea, select');
      if (nestedInput && isSensitiveNode(nestedInput)) {
        return true;
      }
    }
    current = current.parentElement;
    depth++;
  }
  return false;
}

/**
 * Checks if a short text candidate looks like a sensitive value (e.g., credit card number,
 * SSN, OTP code, or bearer/JWT/API token) so it is never copied into a step title.
 */
export function looksLikeSensitiveText(text: string): boolean {
  const cleaned = text.trim();
  if (!cleaned) return false;

  // Credit / debit card-like 13-19 digits (with optional spaces or hyphens)
  const digitsOnly = cleaned.replace(/[\s-]/g, '');
  if (/^\d{13,19}$/.test(digitsOnly)) {
    return true;
  }

  // SSN format
  if (/^\d{3}-\d{2}-\d{4}$/.test(cleaned)) {
    return true;
  }

  // JWT or high-entropy API keys / secrets
  if (/^eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/.test(cleaned)) {
    return true;
  }
  if (/^(sk_|pk_|ghp_|gho_|xoxb-|AIza|AKIA)[A-Za-z0-9_-]{8,}/.test(cleaned)) {
    return true;
  }

  return false;
}

function isElementVisible(el: Element, win: Window): boolean {
  if (el.hasAttribute('hidden')) return false;
  if (el.getAttribute('aria-hidden') === 'true' && el.tagName.toLowerCase() !== 'input') {
    // Still check computed style; hidden inputs aren't visible
  }
  if (el.tagName.toLowerCase() === 'input' && (el.getAttribute('type') || '').toLowerCase() === 'hidden') {
    return false;
  }
  try {
    const style = win.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity) === 0) {
      return false;
    }
  } catch {
    return false;
  }
  return true;
}

function hasComplex3DTransform(el: Element, win: Window): boolean {
  let current: Element | null = el;
  let depth = 0;
  while (current && depth < 10) {
    try {
      const style = win.getComputedStyle(current);
      if (style.transform && style.transform.startsWith('matrix3d(')) {
        return true;
      }
    } catch {
      return true;
    }
    current = current.parentElement;
    depth++;
  }
  return false;
}

function clampRectToViewport(rect: DOMRect, vw: number, vh: number): RectBox | null {
  const x1 = Math.max(0, rect.left);
  const y1 = Math.max(0, rect.top);
  const x2 = Math.min(vw, rect.right);
  const y2 = Math.min(vh, rect.bottom);
  const width = x2 - x1;
  const height = y2 - y1;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return null;
  }
  return { x: x1, y: y1, width, height };
}

/**
 * Scans the current viewport for visible sensitive fields and user-marked private regions.
 * If any visible sensitive element's coordinates cannot be reliably verified (for example,
 * unverifiable geometry, complex 3D transform, or unreadable sensitive container),
 * marks `maskVerification: 'unverified'` so the screenshot is skipped rather than leaked.
 */
export function detectVisibleSensitiveRegions(
  doc: Document,
  win: Window
): SensitiveScanResult {
  const vw = win.innerWidth;
  const vh = win.innerHeight;
  if (!Number.isFinite(vw) || !Number.isFinite(vh) || vw <= 0 || vh <= 0) {
    return {
      rects: [],
      maskVerification: 'unverified',
      unverifiedReason: 'Viewport dimensions could not be verified for safe masking.',
    };
  }

  const rects: RectBox[] = [];

  try {
    const candidates = doc.querySelectorAll(
      [
        'input',
        'textarea',
        'select',
        '[contenteditable="true"]',
        '[data-screenguide-private]',
        '[data-private]',
        '[data-sensitive]',
        '[data-redact]',
        '[data-mask]',
        '[data-sg-private]',
        '.screenguide-private',
        '.sg-private',
        'iframe',
      ].join(', ')
    );

    for (const el of Array.from(candidates)) {
      const tag = el.tagName.toLowerCase();

      if (tag === 'iframe') {
        const src = (el.getAttribute('src') || '') + ' ' + (el.getAttribute('name') || '') + ' ' + (el.getAttribute('title') || '');
        const isSensitiveIframe = PAYMENT_IFRAME_PATTERN.test(src) || hasPrivateMarker(el);
        if (!isSensitiveIframe) continue;
        if (!isElementVisible(el, win)) continue;

        const rect = el.getBoundingClientRect();
        if (!Number.isFinite(rect.left) || !Number.isFinite(rect.top) || rect.width <= 0 || rect.height <= 0) {
          return {
            rects: [],
            maskVerification: 'unverified',
            unverifiedReason: 'A sensitive embedded frame could not be reliably bounded for masking.',
          };
        }
        const clipped = clampRectToViewport(rect, vw, vh);
        if (clipped) {
          rects.push(clipped);
        }
        continue;
      }

      if (!isSensitiveNode(el)) continue;
      if (!isElementVisible(el, win)) continue;

      if (el.getAttribute('data-screenguide-unverifiable') === 'true') {
        return {
          rects: [],
          maskVerification: 'unverified',
          unverifiedReason: 'Sensitive element geometry could not be reliably verified.',
        };
      }

      if (hasComplex3DTransform(el, win)) {
        return {
          rects: [],
          maskVerification: 'unverified',
          unverifiedReason: 'Sensitive field is inside a 3D-transformed layer whose bounds cannot be guaranteed.',
        };
      }

      const rect = el.getBoundingClientRect();
      if (
        !Number.isFinite(rect.left) ||
        !Number.isFinite(rect.top) ||
        !Number.isFinite(rect.width) ||
        !Number.isFinite(rect.height)
      ) {
        return {
          rects: [],
          maskVerification: 'unverified',
          unverifiedReason: 'Sensitive field returned invalid coordinates.',
        };
      }

      // If element is visibly styled (not display:none) and is the active element or has non-zero offset size
      // yet returns 0x0 bounding rect, we cannot verify masking safely.
      if (rect.width <= 0 || rect.height <= 0) {
        const htmlEl = el as HTMLElement;
        if (
          doc.activeElement === el ||
          htmlEl.offsetWidth > 0 ||
          htmlEl.offsetHeight > 0
        ) {
          return {
            rects: [],
            maskVerification: 'unverified',
            unverifiedReason: 'Visible sensitive field could not be reliably measured.',
          };
        }
        continue;
      }

      const clipped = clampRectToViewport(rect, vw, vh);
      if (clipped) {
        rects.push(clipped);
      }
    }
  } catch {
    return {
      rects: [],
      maskVerification: 'unverified',
      unverifiedReason: 'Privacy scanner encountered an error while inspecting the page.',
    };
  }

  return {
    rects,
    maskVerification: 'verified',
  };
}
