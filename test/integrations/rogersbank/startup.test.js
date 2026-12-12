/**
 * @vitest-environment-options {"url": "https://selfserve.rogersbank.com/home"}
 */

/**
 * Startup on the Rogers Bank landing page (/home).
 *
 * The userscript runs at `@run-at document-start`. On Rogers Bank pages it
 * starts only the Rogers Bank auth monitoring (the network hooks) that early, so the requests the bank page
 * makes while it boots (they carry the credentials) are captured. The rest of
 * startup, including `initApp`, still runs 1 s after DOMContentLoaded, as it
 * did under `@run-at document-idle`.
 *
 * The real `src/index.ts` and every module it imports are loaded; only the
 * bank page (its XHR requests and its DOM) is simulated.
 */

import { createRequire } from 'node:module';
import {
  ACCOUNT_DETAIL_URL,
  CAPTURED,
  installFakeXhr,
  sendPageXhr,
  useInMemoryGmStorage,
  expectNoCredentialsInStorage,
  expectNoCredentialsInCalls,
  simulateDocumentStart,
} from '../../helpers/rogersBankPage';

const require = createRequire(import.meta.url);

const LANDING_PAGE_HTML = '<section aria-labelledby="master-card-section"></section>';

/** Evaluate the userscript bundle entry point, as the userscript manager does */
async function injectUserscript() {
  await import('../../../src/index');
}

const uploadButton = () => document.getElementById('generic-upload-button');
const institutionStatus = () => document.getElementById('institution-status-indicator');
const uploaderContainer = () => document.getElementById('rogersbank-balance-uploader-container');
const themeApplied = () => document.getElementById('monarch-uploader-theme') !== null;

describe('Rogers Bank startup at document-start', () => {
  let page;
  let gmStore;

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    gmStore = useInMemoryGmStorage();
    installFakeXhr();
    globalThis.fetch = vi.fn();
    page = simulateDocumentStart();
  });

  afterEach(() => {
    // Restore while fake timers are on, so the startup it may trigger is cleared
    page.restore();
    vi.clearAllTimers();
    vi.useRealTimers();
    document.getElementById('monarch-uploader-theme')?.remove();
    document.documentElement.removeAttribute('data-mu-theme');
  });

  test('the userscript header runs the script at document-start', () => {
    const generateMetadata = require('../../../src/userscript-metadata.cjs');

    expect(generateMetadata()).toMatch(/^\/\/ @run-at\s+document-start$/m);
  });

  test('installs only the network hooks before the page has loaded', async () => {
    const pageSend = XMLHttpRequest.prototype.send;

    await injectUserscript();

    expect(XMLHttpRequest.prototype.send).not.toBe(pageSend);
    expect(GM_registerMenuCommand).not.toHaveBeenCalled();
    expect(GM_setValue).not.toHaveBeenCalled();
    expect(themeApplied()).toBe(false);
  });

  test('captures the landing page boot requests and shows the upload button when the UI starts', async () => {
    await injectUserscript();

    // The bank page boots and loads the account shown on /home, long before
    // document-idle + 1 s, which is when the hooks used to be installed
    sendPageXhr(ACCOUNT_DETAIL_URL);
    page.finishParsing(LANDING_PAGE_HTML);
    await vi.advanceTimersByTimeAsync(999);
    expect(uploaderContainer()).toBeNull();

    await vi.advanceTimersByTimeAsync(1);

    expect(uploadButton()).not.toBeNull();
    expect(institutionStatus().textContent).toContain('Rogers Bank: Connected');
    const capture = await import('../../../src/integrations/rogersbank/source/credentialCapture');
    expect(capture.getRogersBankCredentials()).toEqual(expect.objectContaining(CAPTURED));
  });

  test('shows the upload button as soon as the page makes its first API request after the UI started', async () => {
    await injectUserscript();
    page.finishParsing(LANDING_PAGE_HTML);
    await vi.advanceTimersByTimeAsync(1000);

    expect(uploadButton()).toBeNull();
    expect(institutionStatus().textContent).toContain('Rogers Bank: Not connected');

    sendPageXhr(ACCOUNT_DETAIL_URL);
    await vi.advanceTimersByTimeAsync(0);

    expect(uploadButton()).not.toBeNull();
    expect(institutionStatus().textContent).toContain('Rogers Bank: Connected');
  });

  test('does not wrap XMLHttpRequest a second time when the Rogers Bank app starts', async () => {
    await injectUserscript();
    const hookedSend = XMLHttpRequest.prototype.send;

    page.finishParsing(LANDING_PAGE_HTML);
    await vi.advanceTimersByTimeAsync(1000);

    expect(uploaderContainer()).not.toBeNull();
    expect(XMLHttpRequest.prototype.send).toBe(hookedSend);
  });

  test('stores no credential captured during boot', async () => {
    await injectUserscript();
    sendPageXhr(ACCOUNT_DETAIL_URL);
    page.finishParsing(LANDING_PAGE_HTML);
    await vi.advanceTimersByTimeAsync(1000);

    expect(uploadButton()).not.toBeNull();
    expectNoCredentialsInStorage(gmStore);
    // Startup purges stored credentials, so also check nothing was ever written
    expectNoCredentialsInCalls(GM_setValue);
  });

  test('a boot request captured before the page has a body does not break it, even with debug toasts on', async () => {
    gmStore = useInMemoryGmStorage({ debug_log_level: 'debug' });
    const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => {});
    const sendSpy = vi.spyOn(XMLHttpRequest.prototype, 'send');
    await injectUserscript();

    expect(() => sendPageXhr(ACCOUNT_DETAIL_URL)).not.toThrow();

    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(document.body).toBeNull();
    consoleLog.mockRestore();
  });

  test('starts the Rogers Bank UI at the same time as before: 1 s after DOMContentLoaded', async () => {
    await injectUserscript();
    page.finishParsing(LANDING_PAGE_HTML);

    vi.advanceTimersByTime(0);
    expect(GM_registerMenuCommand).toHaveBeenCalled();
    expect(themeApplied()).toBe(false);

    vi.advanceTimersByTime(999);
    expect(themeApplied()).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(themeApplied()).toBe(true);
    expect(uploaderContainer()).not.toBeNull();
  });
});
