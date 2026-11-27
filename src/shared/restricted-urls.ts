export interface RestrictedUrlCheck {
  restricted: boolean;
  reason: string | null;
}

const RESTRICTED_PROTOCOLS = [
  'chrome:',
  'chrome-extension:',
  'edge:',
  'about:',
  'devtools:',
  'view-source:',
  'chrome-search:',
  'chrome-untrusted:',
  'data:',
  'javascript:',
];

const RESTRICTED_HOSTS = [
  'chrome.google.com/webstore',
  'chromewebstore.google.com',
  'microsoftedge.microsoft.com/addons',
];

export function checkRestrictedUrl(url: string | undefined | null): RestrictedUrlCheck {
  if (!url || typeof url !== 'string' || url.trim() === '') {
    return {
      restricted: true,
      reason: 'Chrome restricts extensions on empty or system tabs. Open a standard web page to record.',
    };
  }

  const trimmed = url.trim();
  const lower = trimmed.toLowerCase();

  for (const proto of RESTRICTED_PROTOCOLS) {
    if (lower.startsWith(proto)) {
      return {
        restricted: true,
        reason: `Chrome does not allow recording on internal browser pages (${proto}//). Open a regular website to start recording.`,
      };
    }
  }

  for (const hostPath of RESTRICTED_HOSTS) {
    if (lower.includes(hostPath)) {
      return {
        restricted: true,
        reason: 'Chrome blocks extensions from running on Chrome Web Store pages. Open another web page to start recording.',
      };
    }
  }

  if (lower.startsWith('file://')) {
    return {
      restricted: false,
      reason: null,
    };
  }

  if (!lower.startsWith('http://') && !lower.startsWith('https://')) {
    return {
      restricted: true,
      reason: 'Recording is only supported on standard web pages (http or https).',
    };
  }

  return {
    restricted: false,
    reason: null,
  };
}
