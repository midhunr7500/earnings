// A person's account (tests/web-earnings-account.test.mjs): a username and a password, no e-mail. The password never leaves the
// phone. Two keys are made from it: one signs in, the other encrypts the earnings, so the server only ever holds a sealed file.
// The price: nobody can reset a forgotten password.
import { keyFromText, openFeed, sealFeed } from './core.js?v=1d77ad0f5a';
import { mergeData } from './recording.js?v=1d77ad0f5a';

const ROUNDS = 600_000; // PBKDF2 with SHA-256, as OWASP advises
const KEY_BYTES = 32;
const VAULT = 'account.bin';
const STORED = 'earnings.account';
const MAIL_DOMAIN = 'users.midhunrajeev.de'; // Supabase wants an address; none is ever written to
const SAVE_TRIES = 3;
const CHUNK = 0x8000;
export const MIN_PASSWORD = 12;
export const USERNAME = /^[a-z0-9][a-z0-9_-]{2,23}$/;

const utf8 = new TextEncoder();
const toBase64 = (bytes) => btoa(Array.from({ length: Math.ceil(bytes.length / CHUNK) }, (_, i) => String.fromCharCode(...bytes.subarray(i * CHUNK, (i + 1) * CHUNK))).join(''));
const fromBase64 = (text) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
const toKeyText = (bytes) => toBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');

export class AccountError extends Error {}
/** The saved sign-in is over (or was never there): the person has to sign in again. */
export class SignedOutError extends AccountError {}

/** The two keys of a username and password, as text: login (what the server takes for a password) and data. */
export async function keysOf(username, password) {
  const secret = await crypto.subtle.importKey('raw', utf8.encode(password.normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
  const salt = utf8.encode(`earnings:${username}`);
  const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ROUNDS }, secret, KEY_BYTES * 16));
  return { login: toKeyText(bits.subarray(0, KEY_BYTES)), data: toKeyText(bits.subarray(KEY_BYTES)) };
}

const MESSAGES = {
  invalid_credentials: 'The username or the password is wrong.',
  user_already_exists: 'This username is taken. Choose another one.',
  email_exists: 'This username is taken. Choose another one.',
  over_request_rate_limit: 'Too many tries. Wait a few minutes and try again.',
};

export function createAccount({ server, publicKey, storage = globalThis.localStorage, fetchImpl = (...args) => fetch(...args) }) {
  let session = null; // { username, data, refresh, access }

  const keep = (next) => {
    session = next;
    if (!next) storage.removeItem(STORED);
    else storage.setItem(STORED, JSON.stringify({ username: next.username, data: next.data, refresh: next.refresh }));
  };

  async function call(path, { method = 'POST', body, access, headers = {} } = {}) {
    const response = await fetchImpl(`${server}${path}`, {
      method, headers: { apikey: publicKey, 'Content-Type': 'application/json', ...(access && { Authorization: `Bearer ${access}` }), ...headers }, ...(body && { body: JSON.stringify(body) }),
    }).catch(() => { throw new AccountError('The server did not answer. Check your connection and try again.'); });
    const answer = await response.json().catch(() => null);
    return { isOk: response.ok, status: response.status, answer };
  }

  function sessionFrom({ isOk, status, answer }, { username, data }) {
    if (isOk && answer?.access_token) return keep({ username, data, refresh: answer.refresh_token, access: answer.access_token });
    // The invitation check answers in its own words (scripts/earnings-accounts.sql).
    const refusal = status === 403 ? answer?.msg ?? answer?.message : null;
    throw new AccountError(MESSAGES[answer?.error_code] ?? refusal ?? 'That did not work. Try again in a minute.');
  }

  const addressOf = (username) => `${username}@${MAIL_DOMAIN}`;

  async function enter(path, username, password, more = {}) {
    if (!USERNAME.test(username)) throw new AccountError('A username has 3 to 24 letters or digits, and no spaces.');
    const { login, data } = await keysOf(username, password);
    sessionFrom(await call(path, { body: { email: addressOf(username), password: login, ...more } }), { username, data });
  }

  async function renew() {
    if (!session) throw new SignedOutError('Sign in to see your earnings.');
    const { isOk, status, answer } = await call('/auth/v1/token?grant_type=refresh_token', { body: { refresh_token: session.refresh } });
    if (isOk) keep({ ...session, refresh: answer.refresh_token, access: answer.access_token });
    else if (status >= 500 || status === 429) throw new AccountError('The server is not ready. Try again in a minute.');
    else {
      keep(null);
      throw new SignedOutError('You were signed out. Sign in again.');
    }
  }

  /** A request in the name of the signed-in person; an old ticket is renewed once. */
  async function asPerson(path, options) {
    if (!session?.access) await renew();
    let result = await call(path, { ...options, access: session.access });
    if (result.status === 401) {
      await renew();
      result = await call(path, { ...options, access: session.access });
    }
    if (!result.isOk) throw new AccountError('The server refused that. Try again in a minute.');
    return result.answer;
  }

  async function load() {
    const [row] = await asPerson('/rest/v1/vaults?select=sealed,version', { method: 'GET' });
    if (!row) return { data: null, version: 0 };
    const data = await openFeed(keyFromText(session.data), fromBase64(row.sealed), VAULT).catch(() => { throw new AccountError('Your earnings could not be opened with this password.'); });
    return { data, version: row.version };
  }

  return {
    get username() { return session?.username ?? null; },
    /** Takes up the sign-in kept on this device; false when there is none. */
    resume() {
      try {
        const kept = JSON.parse(storage.getItem(STORED));
        if (kept?.username && kept.refresh && keyFromText(kept.data)) session = { ...kept, access: null };
      } catch { /* a damaged entry counts as none */ }
      return Boolean(session);
    },
    signIn: (username, password) => enter('/auth/v1/token?grant_type=password', username, password),
    async signUp(username, password, invite) {
      if (password.length < MIN_PASSWORD) throw new AccountError(`Use at least ${MIN_PASSWORD} characters for the password.`);
      await enter('/auth/v1/signup', username, password, { data: { invite } });
    },
    async load() { return (await load()).data; },
    /** Adds trips and tips to what the account holds now, also when another device saved in the meantime. Gives the new data. */
    async add(added) {
      for (let tries = 0; tries < SAVE_TRIES; tries += 1) {
        const { data: old, version } = await load();
        const data = mergeData(old, added);
        const sealed = toBase64(await sealFeed(keyFromText(session.data), data, VAULT));
        const headers = { Prefer: version ? 'return=representation' : 'return=representation,resolution=ignore-duplicates' };
        const rows = version
          ? await asPerson(`/rest/v1/vaults?version=eq.${version}&select=version`, { method: 'PATCH', body: { sealed, version: version + 1 }, headers })
          : await asPerson('/rest/v1/vaults?select=version', { body: { sealed, version: 1 }, headers });
        if (rows?.length) return data;
      }
      throw new AccountError('Another device is saving at the same time. Try again.');
    },
    async signOut() {
      if (session?.access) await call('/auth/v1/logout?scope=local', { access: session.access }).catch(() => {});
      keep(null);
    },
    async remove() {
      await asPerson('/rest/v1/rpc/delete_my_account', { body: {} });
      keep(null);
    },
  };
}
