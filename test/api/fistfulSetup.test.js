import { readStoredSetup, saveStoredSetup, takeHandover } from '../../src/api/fistfulSetup';

const answerWith = (status, body) => {
  global.GM_xmlhttpRequest = vi.fn(({ onload }) =>
    onload({ status, responseText: typeof body === 'string' ? body : JSON.stringify(body), responseHeaders: '' }),
  );
};
const request = () => global.GM_xmlhttpRequest.mock.calls[0][0];

describe('Fistful setup client', () => {
  it('asks only for what is new, and sends no credential of its own', async () => {
    const setup = { revision: 4, generation: 0, parts: [] };
    answerWith(200, setup);
    await expect(readStoredSetup(3)).resolves.toEqual(setup);
    expect(request()).toMatchObject({
      method: 'GET',
      url: 'https://fistful.app/uploader/v1/setup?since=3',
      headers: {},
    });
    expect(request().cookie).toBeUndefined();
  });

  it('saves under the id it is given, so that sending it again saves it once', async () => {
    answerWith(200, { revision: 5, saved: ['a'], changed: [] });
    await saveStoredSetup('save-1', 2, [{ id: 'a', replaces: 0, format: 1, open: '{}' }]);
    expect(request()).toMatchObject({ method: 'PUT', url: 'https://fistful.app/uploader/v1/setup/saves/save-1' });
    expect(JSON.parse(request().data)).toEqual({
      generation: 2,
      changes: [{ id: 'a', replaces: 0, format: 1, open: '{}' }],
    });
  });

  it('says why Fistful refused', async () => {
    answerWith(409, { type: 'key_changed' });
    await expect(saveStoredSetup('s', 0, [])).rejects.toMatchObject({
      name: 'FistfulRefusedError',
      type: 'key_changed',
    });
    answerWith(502, '<html>');
    await expect(readStoredSetup(0)).rejects.toMatchObject({ type: 'unknown' });
  });

  it.each(['<html>Sign in to this Wi-Fi</html>', '[]', '{"revision":1}'])(
    'does not take %s for a setup',
    async (body) => {
      answerWith(200, body);
      await expect(readStoredSetup(0)).rejects.toThrow('unexpected answer');
    },
  );

  it('waits for the key without an error, and passes on any other refusal', async () => {
    answerWith(404, { type: 'not_found' });
    await expect(takeHandover('h')).resolves.toBeNull();
    answerWith(200, { locked: '01ab' });
    await expect(takeHandover('h')).resolves.toBe('01ab');
    answerWith(401, { type: 'signed_out' });
    await expect(takeHandover('h')).rejects.toMatchObject({ type: 'signed_out' });
  });
});
