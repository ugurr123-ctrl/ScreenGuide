import type { GuideRecord } from './types';

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isSafeEmbeddedImageDataUrl(value: string | undefined): value is string {
  if (!value) return false;
  return /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(value);
}

/**
 * Produces a standalone, offline-ready HTML file containing embedded pixel-masked images,
 * strictly escaped plain-text titles/descriptions, zero external resources, and zero executable JavaScript.
 */
export function exportGuideToHtml(
  guide: GuideRecord,
  embeddedImagesByStepId: Record<string, string>
): string {
  const safeGuideTitle = escapeHtml(guide.title.trim() || 'Untitled Guide');
  const stepCountLabel = `${guide.steps.length} ${guide.steps.length === 1 ? 'step' : 'steps'}`;

  const stepsMarkup = guide.steps
    .map((step, index) => {
      const stepNum = index + 1;
      const safeTitle = escapeHtml(step.title.trim() || 'Click on the page');
      const safeDescription = step.description.trim()
        ? `<p class="step-desc">${escapeHtml(step.description.trim()).replace(/\n/g, '<br>')}</p>`
        : '';

      const rawDataUrl = embeddedImagesByStepId[step.id];
      const imageMarkup = isSafeEmbeddedImageDataUrl(rawDataUrl)
        ? `<figure class="step-figure"><img src="${rawDataUrl}" alt="${escapeHtml(
            `Step ${stepNum}: ${step.title.trim() || 'Screenshot'}`
          )}" class="step-image"></figure>`
        : '';

      return `      <article class="step-card">
        <div class="step-header">
          <span class="step-num">${stepNum}</span>
          <h2 class="step-title">${safeTitle}</h2>
        </div>
        ${safeDescription}
        ${imageMarkup}
      </article>`;
    })
    .join('\n');

  const emptyMarkup =
    guide.steps.length === 0
      ? '      <p class="empty-note">This guide currently has no steps.</p>'
      : '';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline';">
  <title>${safeGuideTitle} – Tavriqelo ScreenGuide</title>
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 40px 20px 64px;
      background: #F8F7FC;
      color: #131A36;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      line-height: 1.6;
    }
    .container {
      max-width: 880px;
      margin: 0 auto;
    }
    .doc-header {
      margin-bottom: 32px;
      padding-bottom: 20px;
      border-bottom: 1px solid #E5E2F0;
    }
    .brand {
      font-size: 13px;
      font-weight: 600;
      color: #6D28D9;
      margin: 0 0 8px;
    }
    .doc-title {
      font-size: 30px;
      font-weight: 700;
      letter-spacing: -0.02em;
      margin: 0 0 8px;
      color: #131A36;
    }
    .doc-meta {
      font-size: 13px;
      color: #565B73;
      margin: 0;
    }
    .steps {
      display: flex;
      flex-direction: column;
      gap: 24px;
    }
    .step-card {
      background: #FFFFFF;
      border: 1px solid #E5E2F0;
      border-radius: 12px;
      padding: 24px;
    }
    .step-header {
      display: flex;
      align-items: center;
      gap: 14px;
    }
    .step-num {
      flex-shrink: 0;
      width: 30px;
      height: 30px;
      border-radius: 999px;
      background: #6D28D9;
      color: #FFFFFF;
      font-size: 14px;
      font-weight: 700;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-variant-numeric: tabular-nums;
    }
    .step-title {
      margin: 0;
      font-size: 18px;
      font-weight: 600;
      color: #131A36;
    }
    .step-desc {
      margin: 12px 0 0 44px;
      font-size: 15px;
      color: #363C54;
    }
    .step-figure {
      margin: 18px 0 0;
      border: 1px solid #E5E2F0;
      border-radius: 8px;
      overflow: hidden;
      background: #F3F1FA;
    }
    .step-image {
      display: block;
      width: 100%;
      height: auto;
    }
    .empty-note {
      color: #565B73;
      font-size: 15px;
    }
    .doc-footer {
      margin-top: 40px;
      padding-top: 16px;
      border-top: 1px solid #E5E2F0;
      font-size: 12px;
      color: #565B73;
    }
  </style>
</head>
<body>
  <main class="container">
    <header class="doc-header">
      <p class="brand">Tavriqelo ScreenGuide</p>
      <h1 class="doc-title">${safeGuideTitle}</h1>
      <p class="doc-meta">${escapeHtml(stepCountLabel)}</p>
    </header>
    <section class="steps">
${stepsMarkup}${emptyMarkup}
    </section>
    <footer class="doc-footer">
      Created locally with Tavriqelo ScreenGuide.
    </footer>
  </main>
</body>
</html>
`;
}

/**
 * Exports the text portion of a guide as clean numbered Markdown.
 */
export function exportGuideToMarkdown(guide: GuideRecord): string {
  const title = guide.title.trim() || 'Untitled Guide';
  const lines: string[] = [`# ${title}`, ''];

  if (guide.steps.length === 0) {
    lines.push('_No steps yet._');
    return lines.join('\n');
  }

  guide.steps.forEach((step, index) => {
    const stepNum = index + 1;
    const stepTitle = step.title.trim() || 'Click on the page';
    lines.push(`${stepNum}. **${stepTitle}**`);
    const desc = step.description.trim();
    if (desc) {
      for (const descLine of desc.split('\n')) {
        lines.push(`   ${descLine}`);
      }
    }
    lines.push('');
  });

  return lines.join('\n').trimEnd() + '\n';
}

export function buildSafeFilename(guideTitle: string, extension = 'html'): string {
  const slug = guideTitle
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return `${slug || 'screenguide'}.${extension}`;
}
