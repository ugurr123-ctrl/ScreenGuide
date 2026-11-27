import { describe, expect, it } from 'vitest';
import {
  buildStepTitle,
  ClickDeduplicator,
  resolveInteractiveTarget,
} from '../src/shared/click-classifier';
import {
  computeClickPointRatio,
  mapViewportPointToImage,
  mapViewportRectToImage,
} from '../src/shared/image-processor';
import {
  detectVisibleSensitiveRegions,
  isSensitiveTarget,
  looksLikeSensitiveText,
} from '../src/shared/privacy';
import { checkRestrictedUrl } from '../src/shared/restricted-urls';

describe('Click classification & privacy guards', () => {
  it('builds concise step titles from accessible labels and button text without reading input values', () => {
    document.body.innerHTML = `
      <button id="btn-settings"><span>Settings</span></button>
      <button id="btn-icon" aria-label="Close panel"><svg></svg></button>
      <div id="plain-box"></div>
      <label for="display-name">Display name</label>
      <input id="display-name" type="text" value="Typed Secret Value Should Never Appear" />
    `;

    const spanInsideBtn = document.querySelector('#btn-settings span')!;
    const resolvedBtn = resolveInteractiveTarget(spanInsideBtn);
    expect(buildStepTitle(resolvedBtn)).toBe('Click Settings');

    const iconBtn = document.querySelector('#btn-icon')!;
    expect(buildStepTitle(iconBtn)).toBe('Click Close panel');

    const plainBox = document.querySelector('#plain-box')!;
    expect(buildStepTitle(plainBox)).toBe('Click on the page');

    const nameInput = document.querySelector('#display-name') as HTMLInputElement;
    nameInput.value = 'User typed text 12345';
    const title = buildStepTitle(nameInput);
    expect(title).toBe('Click Display name');
    expect(title).not.toContain('User typed text');
  });

  it('excludes password, OTP, payment, and user-marked private fields', () => {
    document.body.innerHTML = `
      <input id="pw" type="password" value="my-secret-pw" />
      <input id="otp" name="verification_code" autocomplete="one-time-code" value="482910" />
      <input id="card" autocomplete="cc-number" value="4242424242424242" />
      <input id="cvv" placeholder="Security Code (CVV)" value="999" />
      <div id="priv-wrap" data-screenguide-private="true">
        <button id="priv-btn">Reveal Secret Key</button>
      </div>
      <label for="pw" id="pw-lbl">Password</label>
    `;

    expect(isSensitiveTarget(document.getElementById('pw'))).toBe(true);
    expect(isSensitiveTarget(document.getElementById('otp'))).toBe(true);
    expect(isSensitiveTarget(document.getElementById('card'))).toBe(true);
    expect(isSensitiveTarget(document.getElementById('cvv'))).toBe(true);
    expect(isSensitiveTarget(document.getElementById('priv-btn'))).toBe(true);
    expect(isSensitiveTarget(document.getElementById('pw-lbl'))).toBe(true);

    expect(looksLikeSensitiveText('4242 4242 4242 4242')).toBe(true);
    expect(looksLikeSensitiveText('sk_live_abc123456789')).toBe(true);
    expect(looksLikeSensitiveText('Settings')).toBe(false);
  });

  it('detects visible sensitive regions and flags unverifiable geometry safely', () => {
    document.body.innerHTML = `
      <input id="pw-visible" type="password" />
    `;
    const pw = document.getElementById('pw-visible') as HTMLInputElement;
    pw.getBoundingClientRect = () =>
      ({
        left: 100,
        top: 200,
        right: 340,
        bottom: 240,
        width: 240,
        height: 40,
        x: 100,
        y: 200,
        toJSON: () => ({}),
      }) as DOMRect;

    Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 720, configurable: true });

    const verifiedScan = detectVisibleSensitiveRegions(document, window);
    expect(verifiedScan.maskVerification).toBe('verified');
    expect(verifiedScan.rects).toHaveLength(1);
    expect(verifiedScan.rects[0]).toEqual({ x: 100, y: 200, width: 240, height: 40 });

    // Simulate unverifiable 3D transform on sensitive container
    pw.style.transform = 'matrix3d(1,0,0,0, 0,1,0,0, 0,0,1,0, 10,20,30,1)';
    const unverifiedScan = detectVisibleSensitiveRegions(document, window);
    expect(unverifiedScan.maskVerification).toBe('unverified');
  });

  it('deduplicates rapid identical clicks while keeping distinct clicks', () => {
    const dedup = new ClickDeduplicator(250, 4);

    expect(
      dedup.isDuplicate({
        timestamp: 1000,
        clientX: 120,
        clientY: 200,
        title: 'Click Save',
        tagName: 'button',
      })
    ).toBe(false);

    // Duplicate event 20ms later on same coordinates
    expect(
      dedup.isDuplicate({
        timestamp: 1020,
        clientX: 121,
        clientY: 200,
        title: 'Click Save',
        tagName: 'button',
      })
    ).toBe(true);

    // Distinct button click 30ms later at different coordinates
    expect(
      dedup.isDuplicate({
        timestamp: 1050,
        clientX: 300,
        clientY: 200,
        title: 'Click Confirm',
        tagName: 'button',
      })
    ).toBe(false);
  });

  it('maps scrolled viewport click coordinates accurately across DPR scales', () => {
    // Viewport 1000x800, Retina 2x screenshot = 2000x1600
    const mapped = mapViewportPointToImage(250, 400, 1000, 800, 2000, 1600);
    expect(mapped).toEqual({ x: 500, y: 800 });

    const ratio = computeClickPointRatio(250, 400, 1000, 800);
    expect(ratio).toEqual({ xRatio: 0.25, yRatio: 0.5 });

    const maskRect = mapViewportRectToImage(
      { x: 100, y: 200, width: 200, height: 40 },
      1000,
      800,
      2000,
      1600,
      4
    );
    expect(maskRect).toEqual({ x: 192, y: 392, width: 416, height: 96 });
  });

  it('identifies restricted Chrome internal and Web Store URLs', () => {
    expect(checkRestrictedUrl('chrome://extensions').restricted).toBe(true);
    expect(checkRestrictedUrl('chrome-extension://abc/popup.html').restricted).toBe(true);
    expect(checkRestrictedUrl('https://chromewebstore.google.com/detail/xyz').restricted).toBe(true);
    expect(checkRestrictedUrl('about:blank').restricted).toBe(true);
    expect(checkRestrictedUrl('https://example.com/dashboard').restricted).toBe(false);
  });
});
