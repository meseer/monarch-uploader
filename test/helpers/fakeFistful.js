import { createCipheriv, hkdfSync, randomBytes } from 'node:crypto';

const derive = (secret, purpose) => Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(32), `v1 ${purpose}`, 32));

/** What fistful.app's window leaves: the setup key, locked with the code it was opened with */
function lockHandover(code, setupKey) {
  const secret = Buffer.from(code, 'hex');
  const id = derive(secret, 'handover id').subarray(0, 16).toString('hex');
  const contents = Buffer.from(JSON.stringify({ setupKey }));
  const padded = Buffer.alloc(Math.ceil((contents.length + 4) / 64) * 64);
  padded.writeUInt32BE(contents.length);
  contents.copy(padded, 4);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', derive(secret, 'handover'), iv).setAAD(Buffer.from(`handover|${id}`));
  const locked = Buffer.concat([Buffer.from([1]), iv, cipher.update(padded), cipher.final(), cipher.getAuthTag()]);
  return { id, locked: locked.toString('hex') };
}

/**
 * A made-up Fistful for one person: keeps the setup in parts with versions,
 * the way the real one does. Browsers are plain objects in place of the
 * userscript storage; `use` says which one the script runs in.
 */
export function createFakeFistful() {
  const parts = new Map();
  const handovers = new Map();
  const requests = [];
  const saves = new Set();
  const state = { revision: 0, generation: 0, connection: null, isDown: false, before: null };

  const answers = {
    'GET connection': () => (state.connection ? [200, state.connection] : [401, { type: 'signed_out' }]),
    'DELETE connection': () => { state.connection = null; return [204]; },
    'GET handovers': (id) => (handovers.has(id) ? [200, { locked: handovers.get(id) }] : [404, { type: 'not_found' }]),
    'GET setup': (_id, _body, since) => [200, {
      revision: state.revision, generation: state.generation, parts: [...parts.values()].filter(({ version }) => version > since),
    }],
    'PUT setup': (save, { generation, changes }) => {
      if (generation !== state.generation) return [409, { type: 'key_changed' }];
      if (!saves.has(save)) state.revision += 1;
      saves.add(save);
      const saved = [];
      const changed = [];
      for (const { id, replaces, keepOld: _keepOld, ...contents } of changes) {
        const now = parts.get(id);
        if ((now?.version ?? 0) === replaces) {
          parts.set(id, { id, version: state.revision, ...contents });
          saved.push(id);
        } else changed.push(now);
      }
      return [200, { revision: state.revision, saved, changed }];
    },
  };

  const answer = ({ method, url, data, onload, onerror }) => {
    const { pathname, searchParams } = new URL(url);
    const [, , , what, ...rest] = pathname.split('/');
    const body = data && JSON.parse(data);
    requests.push({ what: `${method} ${what}`, body });
    if (state.isDown) { onerror({ statusText: 'offline' }); return; }
    state.before?.(`${method} ${what}`);
    const [status, result] = answers[`${method} ${what}`]?.(rest.at(-1), body, Number(searchParams.get('since'))) ?? [204];
    onload({ status, responseText: result ? JSON.stringify(result) : '', responseHeaders: '' });
  };

  return {
    state, parts, requests, handovers,
    use(stored) {
      global.GM_getValue = (key, fallback) => (key in stored ? structuredClone(stored[key]) : fallback);
      global.GM_setValue = (key, value) => { stored[key] = structuredClone(value); };
      global.GM_deleteValue = (key) => { delete stored[key]; };
      global.GM_listValues = () => Object.keys(stored);
      global.GM_xmlhttpRequest = answer;
    },
    /** What happens in fistful.app's window: the person signs in if need be, and it hands over the key */
    finishInWindow(address, { setupKey = '11'.repeat(32), id = 'browser' } = {}) {
      state.connection ??= { person: { id: 'sam', name: 'Sam Maple' }, browser: { id, label: 'Firefox on Linux', expiresAt: '2099-06-30T00:00:00.000Z' }, setup: true };
      const handover = lockHandover(new URL(address).hash.slice(1), setupKey);
      handovers.set(handover.id, handover.locked);
    },
    /** The person makes a new key: what was locked with the old one is gone */
    changeKey() {
      state.generation += 1;
      [...parts.values()].filter(({ locked }) => locked).forEach(({ id }) => parts.delete(id));
    },
  };
}
