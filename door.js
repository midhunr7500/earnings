// The way in: the private link or an account, and with an account the desk to add a recording. app.js draws what it opens.
import { AccountError, createAccount, MIN_PASSWORD, SignedOutError } from './account.js?v=1d77ad0f5a';
import { PUBLIC_KEY, SERVER } from './config.js?v=1d77ad0f5a';
import { keyFromText, openFeed } from './core.js?v=1d77ad0f5a';
import { $, h } from './dom.js?v=1d77ad0f5a';
import { readFiles } from './reader.js?v=1d77ad0f5a';
import { checkAgainst, mergeData } from './recording.js?v=1d77ad0f5a';

const DATA_FILE = 'earnings.bin';
const KEY_NAME = 'earnings.key';
const hasAccounts = Boolean(SERVER);
const account = createAccount({ server: SERVER, publicKey: PUBLIC_KEY });
const hash = new URLSearchParams(location.hash.slice(1));
const invite = hash.get('invite');
const door = { show: null, data: null, isNew: Boolean(invite), found: null, reading: null };
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const day = (date) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short' });
const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });

const say = (id, text, isError = false) => {
  $(id).textContent = text;
  $(id).classList.toggle('error', isError);
};
/** The words for a failure: ours as they are, anything unforeseen as [fallback]. */
const wordsFor = (error, fallback) => (error instanceof AccountError ? error.message : fallback);

// ---- the private link ----

function linkKey() {
  const fromLink = hash.get('k');
  try {
    if (keyFromText(fromLink)) localStorage.setItem(KEY_NAME, fromLink);
    return keyFromText(localStorage.getItem(KEY_NAME));
  } catch {
    return keyFromText(fromLink); // no storage in this browser: the link alone still opens the page
  }
}

async function loadLinkData(key) {
  const response = await fetch(`${DATA_FILE}?v=1d77ad0f5a`).catch(() => null);
  if (!response?.ok) throw new AccountError('The data did not load. Check your connection and reload the page.');
  const bytes = new Uint8Array(await response.arrayBuffer());
  return openFeed(key, bytes, DATA_FILE).catch(() => {
    throw new AccountError('This link does not open the data. Open the newest private link again.');
  });
}

/** The key in a pasted private link, or pasted alone; null when there is none. */
const keyIn = (text) => text.match(/(?:^|k=)([\w-]{43})(?![\w-])/)?.[1] ?? null;

function usePastedLink(event) {
  event.preventDefault();
  const text = keyIn($('pasted').value.trim());
  if (!text) say('gate-text', 'That is not the full link. Copy all of it, up to the last letter, and paste it again.', true);
  else if (location.hash === `#k=${text}`) location.reload();
  else location.hash = `k=${text}`; // the page starts again with it (hashchange)
}

// ---- signing in ----

function drawGate(message, isError = false) {
  $('app').hidden = true;
  $('desk').hidden = true;
  $('gate').hidden = false;
  $('account').hidden = !hasAccounts;
  $('link-way').hidden = false;
  $('link-way').open = !hasAccounts;
  $('new-account').hidden = !invite; // without an invitation there is only signing in
  $('new-account').textContent = door.isNew ? 'I have an account already' : 'Make a new account';
  $('enter').textContent = door.isNew ? 'Make my account' : 'Sign in';
  $('password').autocomplete = door.isNew ? 'new-password' : 'current-password';
  $('password-hint').hidden = !door.isNew;
  say('gate-text', message ?? (door.isNew ? 'Choose a username and a password. Only you can see your earnings.' : 'Sign in to see your earnings.'), isError);
}

async function enter(event) {
  event.preventDefault();
  const [username, password] = [$('username').value.trim().toLowerCase(), $('password').value];
  $('enter').disabled = true;
  say('gate-text', 'One moment…');
  try {
    if (door.isNew) {
      await account.signUp(username, password, invite);
      history.replaceState(null, '', location.pathname); // a reload should open the account, not the invitation
    }
    else await account.signIn(username, password);
    $('password').value = '';
    await openAccount();
  } catch (error) {
    drawGate(wordsFor(error, 'That did not work. Reload the page and try again.'), true);
  } finally {
    $('enter').disabled = false;
  }
}

function showDesk({ isReader }) {
  $('gate').hidden = true;
  $('desk').hidden = false;
  $('who').textContent = isReader ? 'Private link' : account.username;
  $('sign-out').hidden = isReader;
  $('leave').hidden = isReader;
}

function showData(data) {
  door.data = data;
  if (data?.trips.length || data?.tips.length) door.show(data);
}

async function openAccount() {
  const data = await account.load();
  showDesk({ isReader: false });
  showData(data);
  $('add').hidden = Boolean(data);
  $('take-over').hidden = Boolean(data) || !linkKey();
}

// ---- adding a recording ----

function drawStep(step) {
  for (const id of ['choose', 'working', 'review']) $(id).hidden = id !== step;
}

const rowsInDoubt = () => door.found.trips.filter(([when]) => door.found.doubts.includes(when));

function drawReview() {
  const { trips, tips, jumps } = door.found;
  const before = door.data?.trips.length ?? 0;
  const fresh = mergeData(door.data, { ...door.found, trips: door.found.trips.filter(([when]) => !door.found.unlikely.includes(when)) }).trips.length - before;
  const [first, last] = [trips[0], trips.at(-1)].map((trip) => trip && day(trip[0].slice(0, 10)));
  const parts = [trips.length && `${plural(trips.length, 'trip')} from ${first} to ${last}, ${fresh} of them new`, tips.length && `the tips of ${plural(tips.length, 'week')}`].filter(Boolean);
  say('review-text', `Found ${parts.join(', and ')}.`);
  $('jumped').hidden = !jumps;
  $('jumped').textContent = `The list moved too fast in ${plural(jumps, 'place')}, so trips may be missing there. Save this, then add a slower recording: no trip is counted twice.`;
  const doubts = rowsInDoubt();
  $('doubts-text').hidden = !doubts.length;
  $('unlikely-text').hidden = !door.found.unlikely.length;
  $('doubts').replaceChildren(...doubts.map((trip) => {
    const [when, cents, , name, note] = trip;
    const amount = h('input', { type: 'text', inputMode: 'decimal', value: cents || note ? (cents / 100).toFixed(2) : '', placeholder: '0.00', 'aria-label': `Amount in euros, ${day(when.slice(0, 10))} ${when.slice(11)}` });
    const isRight = h('input', { type: 'checkbox', checked: !door.found.unlikely.includes(when) });
    door.edits.set(trip, () => (isRight.checked ? amount.value : null));
    return h('li', {}, h('label', {}, isRight, ` ${day(when.slice(0, 10))}, ${when.slice(11)}`), h('span', {}, name || 'No name read'), amount);
  }));
}

/** What was found, with the owner's corrections; throws when an amount is not one. */
function corrected() {
  const { trips, tips, repeated } = door.found;
  const right = trips.flatMap((trip) => {
    if (!door.edits.has(trip)) return [trip];
    const typed = door.edits.get(trip)();
    if (typed === null) return [];
    if (!/^\s*\d{1,4}([.,]\d{1,2})?\s*$/.test(typed)) throw new AccountError(`${typed.trim() ? `“${typed}” is not an amount.` : `The amount of ${day(trip[0].slice(0, 10))}, ${trip[0].slice(11)} could not be read.`} Write it like 12.73.`);
    return [[trip[0], Math.round(Number(typed.replace(',', '.')) * 100), ...trip.slice(2)]];
  });
  return { trips: right, tips, repeated };
}

async function read(files) {
  door.reading = new AbortController();
  drawStep('working');
  say('add-text', '');
  $('bar').value = 0;
  say('working-text', 'Getting the reader ready…');
  const lock = await navigator.wakeLock?.request('screen').catch(() => null); // a phone that falls asleep stops reading
  try {
    door.found = await readFiles(files, {
      today: today(), signal: door.reading.signal,
      onProgress(part, trips) {
        $('bar').value = part;
        say('working-text', `${Math.round(part * 100)}% read, ${plural(trips, 'trip')} so far. Keep this page open.`);
      },
    });
    door.edits = new Map();
    door.found = checkAgainst(door.data?.trips ?? [], door.found);
    if (!door.found.trips.length && !door.found.tips.length) throw new Error('No trips or tips could be read. Record the trip list, or the weekly tips page, of the Uber app.');
    drawReview();
    drawStep('review');
    $('review-text').focus();
  } catch (error) {
    drawStep('choose');
    say('add-text', error.name === 'AbortError' ? 'Stopped. Nothing was saved.' : error.message, error.name !== 'AbortError');
  } finally {
    $('files').value = '';
    await lock?.release();
  }
}

async function save(added) {
  $('save').disabled = true;
  try {
    showData(await account.add(added ?? corrected()));
    $('add').hidden = true;
    $('take-over').hidden = true;
    drawStep('choose');
    say('desk-text', 'Saved.');
    scrollTo(0, 0);
  } catch (error) {
    if (error instanceof SignedOutError) drawGate(error.message, true);
    else say(added ? 'add-text' : 'save-text', wordsFor(error, 'Saving did not work. Try again in a minute.'), true);
  } finally {
    $('save').disabled = false;
  }
}

function openAdd() {
  if (!account.username) return drawGate(hasAccounts ? 'Sign in to add a recording to your earnings.' : 'Adding recordings needs an account, and accounts are not ready yet.');
  say('desk-text', '');
  say('save-text', '');
  $('add').hidden = !$('add').hidden;
  return undefined;
}

async function leave() {
  if (!confirm('Delete your account and all your earnings for good? This cannot be undone.')) return;
  try {
    await account.remove();
    location.reload();
  } catch (error) {
    say('desk-text', wordsFor(error, 'Deleting did not work. Try again in a minute.'), true);
  }
}

function listen() {
  $('unlock').addEventListener('submit', usePastedLink);
  $('account').addEventListener('submit', enter);
  $('password-hint').textContent = `At least ${MIN_PASSWORD} characters. Write it down: nobody can reset it, because your earnings are stored locked with it.`;
  $('new-account').addEventListener('click', () => {
    door.isNew = !door.isNew;
    drawGate();
  });
  $('add-open').hidden = !hasAccounts;
  $('add-open').addEventListener('click', openAdd);
  $('files').addEventListener('change', () => $('files').files.length && read([...$('files').files]));
  $('stop').addEventListener('click', () => door.reading.abort());
  $('save').addEventListener('click', () => save());
  $('discard').addEventListener('click', () => {
    drawStep('choose');
    say('add-text', 'Nothing was saved.');
  });
  $('take-over').addEventListener('click', () => loadLinkData(linkKey()).then(save, (error) => say('add-text', wordsFor(error, 'That did not work. Try again in a minute.'), true)));
  $('sign-out').addEventListener('click', async () => {
    await account.signOut();
    location.reload();
  });
  $('leave').addEventListener('click', leave);
  addEventListener('hashchange', () => location.reload());
}

/** Opens the page and calls [show] with the data, now and after each change. */
export async function open(show) {
  door.show = show;
  listen();
  try {
    // A private link in the address wins over the account kept on this device: it was opened on purpose.
    if (hasAccounts && !hash.get('k') && !invite && account.resume()) return await openAccount();
    const key = invite ? null : linkKey();
    if (!key) return drawGate(hasAccounts ? undefined : 'This page is locked. Copy your full private link, paste it here, and this device stays unlocked.');
    const data = await loadLinkData(key);
    showDesk({ isReader: true });
    return showData(data);
  } catch (error) {
    return drawGate(wordsFor(error, 'The page did not open. Reload it.'), true);
  }
}
