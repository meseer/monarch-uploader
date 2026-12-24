import { deleteFistfulConnection, fetchFistfulConnection } from '../../src/api/fistful';

const URL = 'https://fistful.app/upload/v1/connection';
const SIGNED_OUT = JSON.stringify({ type: 'signed_out', title: 'Sign in on the website to connect this browser', status: 401 });
const CONNECTED = JSON.stringify({
  household: { id: 'h1', name: "Sam's household" },
  uploader: { id: 'u1', label: 'Firefox on Linux', connectedAt: '2026-01-01T00:00:00.000Z', expiresAt: '2026-06-30T00:00:00.000Z' },
});

function answerWith(status, responseText = '') {
  global.GM_xmlhttpRequest = vi.fn(({ onload }) => onload({
    status, responseText, responseHeaders: '', response: responseText,
  }));
}

describe('Fistful API client', () => {
  describe('fetchFistfulConnection', () => {
    it('returns the household this browser uploads to', async () => {
      answerWith(200, CONNECTED);
      await expect(fetchFistfulConnection()).resolves.toEqual({
        householdName: "Sam's household", browserLabel: 'Firefox on Linux', expiresAt: '2026-06-30T00:00:00.000Z',
      });
    });

    it('lets the browser attach the cookie, and sends no credential of its own', async () => {
      answerWith(200, CONNECTED);
      await fetchFistfulConnection();
      const request = global.GM_xmlhttpRequest.mock.calls[0][0];
      expect(request).toMatchObject({ method: 'GET', url: URL, headers: {} });
      expect(request.anonymous).toBeUndefined();
      expect(request.cookie).toBeUndefined();
    });

    it('returns null when Fistful says this browser is not connected', async () => {
      answerWith(401, SIGNED_OUT);
      await expect(fetchFistfulConnection()).resolves.toBeNull();
    });

    it('does not take somebody else\'s 401 for an answer about the connection', async () => {
      answerWith(401, '<html>Hotel Wi-Fi</html>');
      await expect(fetchFistfulConnection()).rejects.toThrow('status 401');
      answerWith(401, '{"error":"proxy"}');
      await expect(fetchFistfulConnection()).rejects.toThrow('status 401');
    });

    it.each([
      [503, '', 'status 503'],
      [200, '<html></html>', 'other than JSON'],
      [200, '{}', 'unexpected answer'],
      [200, '{"household":{"name":"x"}}', 'unexpected answer'],
    ])('fails on %s with body %j', async (status, body, message) => {
      answerWith(status, body);
      await expect(fetchFistfulConnection()).rejects.toThrow(message);
    });

    it('fails when Fistful cannot be reached', async () => {
      global.GM_xmlhttpRequest = vi.fn(({ onerror }) => onerror({ statusText: '' }));
      await expect(fetchFistfulConnection()).rejects.toThrow('HTTP request failed');
    });
  });

  describe('deleteFistfulConnection', () => {
    it('asks Fistful to end the connection', async () => {
      answerWith(204);
      await deleteFistfulConnection();
      expect(global.GM_xmlhttpRequest.mock.calls[0][0]).toMatchObject({ method: 'DELETE', url: URL });
    });

    it('is done when there was no connection', async () => {
      answerWith(401, SIGNED_OUT);
      await expect(deleteFistfulConnection()).resolves.toBeUndefined();
    });

    it('fails when Fistful did not confirm', async () => {
      answerWith(503);
      await expect(deleteFistfulConnection()).rejects.toThrow('status 503');
    });
  });
});
