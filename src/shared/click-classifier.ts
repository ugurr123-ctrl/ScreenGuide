import { isSensitiveTarget, looksLikeSensitiveText } from './privacy';

const INTERACTIVE_SELECTOR = [
  'button',
  'a[href]',
  '[role="button"]',
  '[role="menuitem"]',
  '[role="menuitemcheckbox"]',
  '[role="menuitemradio"]',
  '[role="tab"]',
  '[role="link"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="switch"]',
  '[role="option"]',
  '[role="treeitem"]',
  'summary',
  'input',
  'select',
  'textarea',
  'label',
].join(', ');

const MAX_LABEL_LENGTH = 56;

function normalizeWhitespace(input: string): string {
  return input.replace(/\s+/g, ' ').trim();
}

function sanitizeLabel(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = normalizeWhitespace(raw);
  if (!cleaned) return null;
  if (cleaned.length > MAX_LABEL_LENGTH * 2) {
    // Avoid capturing paragraphs or large page text
    return null;
  }
  if (looksLikeSensitiveText(cleaned)) {
    return null;
  }
  if (cleaned.length > MAX_LABEL_LENGTH) {
    return cleaned.slice(0, MAX_LABEL_LENGTH - 1).trimEnd() + '…';
  }
  return cleaned;
}

export function resolveInteractiveTarget(rawTarget: EventTarget | null): Element | null {
  if (!rawTarget || !(rawTarget instanceof Element)) {
    return null;
  }
  const interactive = rawTarget.closest(INTERACTIVE_SELECTOR);
  return interactive || rawTarget;
}

function getAriaLabelledByText(el: Element): string | null {
  const ids = el.getAttribute('aria-labelledby');
  if (!ids || !el.ownerDocument) return null;
  const parts: string[] = [];
  for (const id of ids.split(/\s+/)) {
    if (!id) continue;
    const ref = el.ownerDocument.getElementById(id);
    if (ref && !isSensitiveTarget(ref) && ref.textContent) {
      parts.push(ref.textContent);
    }
  }
  return sanitizeLabel(parts.join(' '));
}

function getLabelForControl(el: Element): string | null {
  const id = el.getAttribute('id');
  if (id && el.ownerDocument) {
    try {
      const escaped = id.replace(/(["\\])/g, '\\$1');
      const lbl = el.ownerDocument.querySelector(`label[for="${escaped}"]`);
      if (lbl && !isSensitiveTarget(lbl)) {
        const txt = sanitizeLabel(lbl.textContent);
        if (txt) return txt;
      }
    } catch {
      // ignore invalid selector
    }
  }
  const wrapping = el.closest('label');
  if (wrapping && !isSensitiveTarget(wrapping)) {
    // Clone or read non-input text nodes so we never read input values
    const textParts: string[] = [];
    for (const node of Array.from(wrapping.childNodes)) {
      if (node.nodeType === 3 /* TEXT_NODE */ && node.textContent) {
        textParts.push(node.textContent);
      } else if (
        node.nodeType === 1 /* ELEMENT_NODE */ &&
        !['input', 'textarea', 'select'].includes((node as Element).tagName.toLowerCase()) &&
        !isSensitiveTarget(node as Element)
      ) {
        textParts.push((node as Element).textContent || '');
      }
    }
    const txt = sanitizeLabel(textParts.join(' '));
    if (txt) return txt;
  }
  return null;
}

function getSafeShortVisibleText(el: Element): string | null {
  const tag = el.tagName.toLowerCase();
  // Never read text/value from form input elements directly
  if (tag === 'input' || tag === 'textarea' || tag === 'select') {
    if (tag === 'input') {
      const type = (el.getAttribute('type') || 'text').toLowerCase();
      if (type === 'submit' || type === 'button' || type === 'reset') {
        return sanitizeLabel(el.getAttribute('value'));
      }
    }
    return null;
  }

  // Only read direct or compact interactive element text (never whole containers/sections)
  if (el.childElementCount > 6) {
    return null;
  }

  // Ensure no sensitive child is included
  if (el.querySelector('input[type="password"], [data-screenguide-private], [data-private], [data-sensitive]')) {
    return null;
  }

  const rawText = (el as HTMLElement).innerText || el.textContent || '';
  return sanitizeLabel(rawText);
}

/**
 * Derives a concise, safe step title like "Click Settings" from an interactive element's
 * accessible name, explicit label, or short visible text. Never reads user-typed input
 * values or stores page HTML / full page text.
 */
export function buildStepTitle(target: Element | null): string {
  if (!target || isSensitiveTarget(target)) {
    return 'Click on the page';
  }

  // 1. aria-label
  const ariaLabel = sanitizeLabel(target.getAttribute('aria-label'));
  if (ariaLabel) return `Click ${ariaLabel}`;

  // 2. aria-labelledby
  const labelledBy = getAriaLabelledByText(target);
  if (labelledBy) return `Click ${labelledBy}`;

  // 3. Associated <label> for form controls
  const tag = target.tagName.toLowerCase();
  if (tag === 'input' || tag === 'select' || tag === 'textarea') {
    const controlLabel = getLabelForControl(target);
    if (controlLabel) return `Click ${controlLabel}`;

    const placeholder = sanitizeLabel(target.getAttribute('placeholder'));
    if (placeholder) return `Click ${placeholder}`;
  }

  // 4. Short visible text on buttons, links, menu items, tabs, labels, summaries
  const shortText = getSafeShortVisibleText(target);
  if (shortText) return `Click ${shortText}`;

  // 5. title attribute or nested img alt
  const titleAttr = sanitizeLabel(target.getAttribute('title'));
  if (titleAttr) return `Click ${titleAttr}`;

  const imgAlt = sanitizeLabel(target.querySelector('img[alt]')?.getAttribute('alt'));
  if (imgAlt) return `Click ${imgAlt}`;

  return 'Click on the page';
}

export interface ClickSignature {
  timestamp: number;
  clientX: number;
  clientY: number;
  title: string;
  tagName: string;
}

/**
 * Prevents duplicate step creation when the same physical click triggers
 * synthetic/bubbled duplicates (for example, clicking a <label> forwarding to its <input>).
 */
export class ClickDeduplicator {
  private last: ClickSignature | null = null;
  private readonly windowMs: number;
  private readonly maxCoordDelta: number;

  constructor(windowMs = 250, maxCoordDelta = 4) {
    this.windowMs = windowMs;
    this.maxCoordDelta = maxCoordDelta;
  }

  isDuplicate(sig: ClickSignature): boolean {
    if (!this.last) {
      this.last = sig;
      return false;
    }

    const dt = sig.timestamp - this.last.timestamp;
    const dx = Math.abs(sig.clientX - this.last.clientX);
    const dy = Math.abs(sig.clientY - this.last.clientY);

    const sameSpot = dx <= this.maxCoordDelta && dy <= this.maxCoordDelta;
    const sameLabel = sig.title === this.last.title;

    if (dt >= 0 && dt <= this.windowMs && sameSpot && sameLabel) {
      return true;
    }

    this.last = sig;
    return false;
  }

  reset(): void {
    this.last = null;
  }
}
