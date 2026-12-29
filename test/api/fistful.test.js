import scriptInfo from '../../src/scriptInfo.json';
import {
  deleteFistfulConnection,
  fetchFistfulConnection,
  FistfulUpdateNeededError,
  reportFistfulUse,
  sendSyncOutcome,
} from '../../src/api/fistful';

const URL = 'https://fistful.app/uploader/v1/connection';
const SIGNED_OUT = JSON.stringify({
  type: 'signed_out',
  title: 'Sign in on the website to connect this browser',
  status: 401,
});
const CONNECTED = JSON.stringify({
  person: { name: 'Sam Maple' },
  browser: {
    id: 'u1',
    label: 'Firefox on Linux',
    connectedAt: '2026-01-01T00:00:00.000Z',
    expiresAt: '2026-06-30T00:00:00.000Z',
  },
});

function answerWith(status, responseText = '') {
  global.GM_xmlhttpRequest = vi.fn(({ onload }) =>
    onload({
      status,
      responseText,
      responseHeaders: '',
      response: responseText,
    }),
  );
}

describe('Fistful API client', () => {
  describe('fetchFistfulConnection', () => {
    it('returns who this browser is connected to', async () => {
      answerWith(200, CONNECTED);
      await expect(fetchFistfulConnection()).resolves.toEqual({
        personName: 'Sam Maple',
        browserLabel: 'Firefox on Linux',
        expiresAt: '2026-06-30T00:00:00.000Z',
      });
    });

    it.each([
      ['https://lh3.googleusercontent.com/a/x=s96-c', { pictureUrl: 'https://lh3.googleusercontent.com/a/x=s96-c' }],
      ['javascript:alert(1)', {}],
      [7, {}],
    ])('takes the picture %j only if it is a web address', async (picture, expected) => {
      const answer = JSON.parse(CONNECTED);
      answerWith(200, JSON.stringify({ ...answer, person: { ...answer.person, picture } }));
      const { pictureUrl } = await fetchFistfulConnection();
      expect({ ...(pictureUrl === undefined ? {} : { pictureUrl }) }).toEqual(expected);
    });

    it('says which households are there only when it understands the answer', async () => {
      const ask = async (households) => {
        answerWith(200, JSON.stringify({ ...JSON.parse(CONNECTED), households }));
        return (await fetchFistfulConnection()).households;
      };
      expect(await ask(['a', 'b'])).toEqual(['a', 'b']);
      expect(await ask([])).toEqual([]);
      expect(await ask([{ id: 'a' }])).toBeUndefined();
      expect(await ask('a')).toBeUndefined();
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

    it("does not take somebody else's 401 for an answer about the connection", async () => {
      answerWith(401, '<html>Hotel Wi-Fi</html>');
      await expect(fetchFistfulConnection()).rejects.toThrow('status 401');
      answerWith(401, '{"error":"proxy"}');
      await expect(fetchFistfulConnection()).rejects.toThrow('status 401');
    });

    it.each([
      [503, '', 'status 503'],
      [200, '<html></html>', 'other than JSON'],
      [200, '{}', 'unexpected answer'],
      [200, 'null', 'unexpected answer'],
      [200, '{"person":{"name":"x"}}', 'unexpected answer'],
      [200, '{"person":{},"browser":{"label":"x","expiresAt":"2026-06-30T00:00:00.000Z"}}', 'unexpected answer'],
      [200, '{"person":{"name":"x"},"browser":{"label":"x","expiresAt":"soon"}}', 'unexpected answer'],
      [410, '<html></html>', 'status 410'],
    ])('fails on %s with body %j', async (status, body, message) => {
      answerWith(status, body);
      await expect(fetchFistfulConnection()).rejects.toThrow(message);
    });

    it('says that an update is needed once Fistful has retired this version', async () => {
      answerWith(410, '{"type":"version_retired","title":"Update the uploader","status":410}');
      await expect(fetchFistfulConnection()).rejects.toBeInstanceOf(FistfulUpdateNeededError);
      await expect(deleteFistfulConnection()).rejects.toBeInstanceOf(FistfulUpdateNeededError);
    });

    it('does not wait for ever', async () => {
      global.GM_xmlhttpRequest = vi.fn(({ ontimeout }) => ontimeout());
      await expect(fetchFistfulConnection()).rejects.toThrow('timed out');
      expect(global.GM_xmlhttpRequest.mock.calls[0][0].timeout).toBe(15000);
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

  describe('reportFistfulUse', () => {
    it('sends the number and the version, without cookies', async () => {
      answerWith(204);
      await reportFistfulUse('some-number', false);
      const request = global.GM_xmlhttpRequest.mock.calls[0][0];
      expect(request).toMatchObject({
        method: 'POST',
        url: 'https://fistful.app/telemetry/v1/reports',
        anonymous: true,
      });
      expect(JSON.parse(request.data)).toEqual({
        program: 'uploader',
        version: scriptInfo.version,
        device: 'some-number',
        events: [{ type: 'used', signedIn: false, daily: true }],
      });
    });

    it('fails when Fistful did not take it', async () => {
      answerWith(429);
      await expect(reportFistfulUse('some-number', true)).rejects.toThrow('status 429');
    });
  });

  it('sends how a sync went with a new number each time, and never the number of the device', async () => {
    answerWith(204);
    const outcome = { institution: 'neo', result: 'complete', seconds: 4, accounts: 1, transactions: 2 };
    await sendSyncOutcome(outcome);
    await sendSyncOutcome(outcome);
    const [first, second] = global.GM_xmlhttpRequest.mock.calls.map(([request]) => JSON.parse(request.data));
    expect(first).toEqual({
      program: 'uploader',
      version: scriptInfo.version,
      events: [{ type: 'synced', id: expect.any(String), ...outcome }],
    });
    expect(second.events[0].id).not.toBe(first.events[0].id);
    expect(global.GM_xmlhttpRequest.mock.calls[0][0].anonymous).toBe(true);
  });
});
