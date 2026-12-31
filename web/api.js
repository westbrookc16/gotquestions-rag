const siteKey = document.querySelector('meta[name="turnstile-site-key"]')?.content;
let loadingTurnstile;
let verifying;
let sessionVersion = 0;

export class BrowserVerificationError extends Error {}

function loadTurnstile() {
  loadingTurnstile ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=onGotQuestionsTurnstileLoad';
    const cleanup = () => {
      clearTimeout(timeout);
      delete window.onGotQuestionsTurnstileLoad;
    };
    const fail = () => {
      cleanup();
      script.remove();
      reject(new BrowserVerificationError('Could not load browser verification. Please try again.'));
    };
    const timeout = setTimeout(fail, 15_000);
    window.onGotQuestionsTurnstileLoad = () => {
      cleanup();
      resolve(window.turnstile);
    };
    script.onerror = fail;
    document.head.append(script);
  }).catch(error => {
    loadingTurnstile = undefined;
    throw error;
  });
  return loadingTurnstile;
}

async function verifyBrowser() {
  const turnstile = await loadTurnstile();
  const container = document.querySelector('#browserCheck');
  container.hidden = false;
  let widget;
  let timeout;
  try {
    const token = await new Promise((resolve, reject) => {
      const fail = () => reject(new BrowserVerificationError('Browser verification did not complete. Please try again.'));
      timeout = setTimeout(fail, 120_000);
      widget = turnstile.render(container, {
        sitekey: siteKey,
        action: 'api_session',
        appearance: 'interaction-only',
        retry: 'never',
        callback: resolve,
        'error-callback': fail,
        'expired-callback': fail,
        'timeout-callback': fail,
      });
    });
    const response = await fetch('/api/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) throw new BrowserVerificationError('Browser verification failed. Please try again.');
    sessionVersion++;
  } catch (error) {
    if (error instanceof BrowserVerificationError) throw error;
    throw new BrowserVerificationError('Browser verification failed. Please try again.');
  } finally {
    clearTimeout(timeout);
    if (widget !== undefined) turnstile.remove(widget);
    container.hidden = true;
  }
}

export async function apiFetch(url, options) {
  const version = sessionVersion;
  const response = await fetch(url, options);
  if (response.status !== 401 || !siteKey) return response;
  options.signal?.throwIfAborted();
  if (version === sessionVersion) {
    verifying ??= verifyBrowser().finally(() => { verifying = undefined; });
    await verifying;
  }
  return fetch(url, options);
}
