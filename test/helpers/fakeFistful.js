import { createCipheriv, hkdfSync, randomBytes } from 'node:crypto';

const derive = (secret, purpose) => Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(32), `v1 ${purpose}`, 32));

/** What fistful.app's window leaves: the setup key and more, locked with the code it was opened with */
function lockHandover(code, handedOver) {
  const secret = Buffer.from(code, 'hex');
  const id = derive(secret, 'handover id').subarray(0, 16).toString('hex');
  const contents = Buffer.from(JSON.stringify(handedOver));
  const padded = Buffer.alloc(Math.ceil((contents.length + 4) / 64) * 64);
  padded.writeUInt32BE(contents.length);
  contents.copy(padded, 4);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', derive(secret, 'handover'), iv).setAAD(Buffer.from(`handover|${id}`));
  const locked = Buffer.concat([Buffer.from([1]), iv, cipher.update(padded), cipher.final(), cipher.getAuthTag()]);
  return { id, locked: locked.toString('hex') };
}

const TURN_SECONDS = 180;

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
  const turns = new Map();
  const batches = new Map();
  const sent = [];
  const state = {
    fetchFrom: undefined,
    mayUpload: false,
    revision: 0,
    generation: 0,
    connection: null,
    isDown: false,
    before: null,
    now: 0,
  };
  const isRemoved = ({ open, locked }) => open === undefined && locked === undefined;
  const isRunning = (account, turn) => turns.get(account)?.turn === turn && turns.get(account).endsAt > state.now;

  const answers = {
    'GET connection': () => (state.connection ? [200, state.connection] : [401, { type: 'signed_out' }]),
    'DELETE connection': () => {
      state.connection = null;
      return [204];
    },
    'PUT uploads': (_id, { household }) => {
      state.mayUpload = household;
      return [200, {}];
    },
    'GET handovers': (id) => (handovers.has(id) ? [200, { locked: handovers.get(id) }] : [404, { type: 'not_found' }]),
    'GET setup': (_id, _body, since) => [
      200,
      {
        revision: state.revision,
        generation: state.generation,
        // Removed parts are told only to somebody who may know them
        parts: [...parts.values()].filter((part) => part.version > since && (since > 0 || !isRemoved(part))),
      },
    ],
    'PUT setup': (save, { generation, changes }) => {
      if (generation !== state.generation) return [409, { type: 'key_changed' }];
      if (!saves.has(save)) state.revision += 1;
      saves.add(save);
      const saved = [];
      const changed = [];
      for (const { id, replaces, keepOld: _keepOld, ...contents } of changes) {
        const now = parts.get(id);
        // One that was removed counts as none
        if ((now?.version ?? 0) === replaces || (replaces === 0 && isRemoved(now))) {
          parts.set(id, { id, version: state.revision, ...contents });
          saved.push(id);
        } else changed.push(now);
      }
      return [200, { revision: state.revision, saved, changed }];
    },
    'PUT accounts/turns': ({ account, id: turn }, { renew }) => {
      const now = turns.get(account);
      const isOver = !now || now.endsAt <= state.now;
      const isFree = renew ? now?.turn === turn && now.endsAt > 0 : now?.turn === turn ? now.endsAt > 0 : isOver;
      if (isFree) turns.set(account, { turn, endsAt: state.now + TURN_SECONDS });
      const yours = turns.get(account).turn === turn && isFree;
      return [
        200,
        {
          yours,
          secondsLeft: Math.max(0, turns.get(account).endsAt - state.now),
          ...(yours ? {} : { browser: 'Firefox on Linux' }),
        },
      ];
    },
    'DELETE accounts/turns': ({ account, id: turn }) => {
      if (turns.get(account)?.turn === turn) turns.set(account, { turn, endsAt: 0 });
      return [204];
    },
    'GET accounts/batches': ({ account }) => [
      200,
      {
        batches: [...batches.values()]
          .filter((batch) => batch.account === account)
          .map(({ id, locked, uploaded }) => ({ id, locked, uploaded })),
      },
    ],
    'PUT accounts/batches': ({ account, id }, { turn, generation, locked, keepUntil }) => {
      if (!isRunning(account, turn)) return [412, { type: 'changed_elsewhere' }];
      if (generation !== state.generation) return [409, { type: 'key_changed' }];
      if (batches.has(id)) return batches.get(id).turn === turn ? [204] : [403, { type: 'not_allowed' }];
      batches.set(id, { account, id, turn, locked, keepUntil, uploaded: false });
      return [204];
    },
    'PUT accounts/outcome': ({ id }, { turn, arrived }) => {
      const batch = batches.get(id);
      if (!batch) return arrived ? [404, { type: 'not_found' }] : [204];
      if (batch.turn !== turn || (batch.uploaded && !arrived)) return [403, { type: 'not_allowed' }];
      if (arrived) batch.uploaded = true;
      else batches.delete(id);
      return [204];
    },
  };

  /** What takes transactions: a browser needs a permission of its own first */
  const answerUpload = (method, path, body) => {
    if (method === 'DELETE') {
      state.mayUpload = false;
      return [204];
    }
    if (!state.mayUpload) return [401, { type: 'signed_out' }];
    if (state.refuses) return state.refuses;
    sent.push({ step: path.split('/').slice(2).join('/') || 'start', ...body });
    if (path.endsWith('/finish')) return [200, { removed: 0 }];
    if (path.includes('/parts/')) return [200, { added: body.transactions?.length ?? 0, changed: 0 }];
    return [200, state.fetchFrom ? { fetchFrom: state.fetchFrom } : {}];
  };

  const answer = ({ method, url, data, onload, onerror }) => {
    const { pathname, searchParams } = new URL(url);
    const [, service, , first, ...rest] = pathname.split('/');
    // accounts/{account}/batches/{id}/outcome
    const [account, kind, id, outcome] = rest;
    const what = first === 'accounts' ? `accounts/${outcome ?? kind}` : first;
    const body = data && JSON.parse(data);
    requests.push({ what: `${method} ${what}`, body });
    if (state.isDown) {
      onerror({ statusText: 'offline' });
      return;
    }
    state.before?.(`${method} ${what}`);
    if (service === 'upload') {
      const [status, result] = answerUpload(method, [first, ...rest].join('/'), body);
      onload({ status, responseText: result ? JSON.stringify(result) : '', responseHeaders: '' });
      return;
    }
    const [status, result] = answers[`${method} ${what}`]?.(
      first === 'accounts' ? { account, id } : rest.at(-1),
      body,
      Number(searchParams.get('since')),
    ) ?? [204];
    onload({ status, responseText: result ? JSON.stringify(result) : '', responseHeaders: '' });
  };

  return {
    state,
    parts,
    requests,
    sent,
    handovers,
    batches,
    turns,
    use(stored) {
      global.GM_getValue = (key, fallback) => (key in stored ? structuredClone(stored[key]) : fallback);
      global.GM_setValue = (key, value) => {
        stored[key] = structuredClone(value);
      };
      global.GM_deleteValue = (key) => {
        delete stored[key];
      };
      global.GM_listValues = () => Object.keys(stored);
      global.GM_xmlhttpRequest = answer;
    },
    /** What happens in fistful.app's window: the person signs in if need be, and it hands over the key */
    finishInWindow(address, { setupKey = '11'.repeat(32), id = 'browser', uploads } = {}) {
      state.connection ??= {
        person: { id: 'sam', name: 'Sam Maple' },
        browser: { id, label: 'Firefox on Linux', expiresAt: '2099-06-30T00:00:00.000Z' },
        setup: true,
        uploads: true,
      };
      const handover = lockHandover(new URL(address).hash.slice(1), { setupKey, uploads });
      handovers.set(handover.id, handover.locked);
    },
    /** The person makes a new key: what was locked with the old one is gone */
    changeKey() {
      state.generation += 1;
      [...parts.values()].filter(({ locked }) => locked).forEach(({ id }) => parts.delete(id));
      batches.clear();
    },
  };
}
