// From the text on Uber's screens to trips and tips, with no page in it (tests/web-earnings-recording.test.mjs). A recording
// shows every trip in several pictures, so the readings of one trip vote, and what stays unsure is named for its owner to check.
import { groups } from './stats.js?v=1d77ad0f5a';

const MONTHS = { jan: 1, feb: 2, mar: 3, mär: 3, apr: 4, may: 5, mai: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, okt: 10, nov: 11, dec: 12, dez: 12 };
const MONTH = `(${Object.keys(MONTHS).join('|')})[a-zä]*\\.?`;
const CLOCK = String.raw`[^\d]{1,6}(\d{1,2}) ?[:.] ?(\d\d)(?: ?([ap])\.?m)?`;
const WHEN = new RegExp(`${MONTH} ?(\\d{1,2})${CLOCK}`, 'i');
const WHEN_GERMAN = new RegExp(`(\\d{1,2})\\. ?${MONTH}${CLOCK}`, 'i');
const DAY = `(?:${MONTH} ?(\\d{1,2})|(\\d{1,2})\\. ?${MONTH})`;
const WEEK = new RegExp(`${DAY} ?[-–—] ?${DAY}`, 'i');
const AMOUNTS = [/€ ?(\d[\d .,]*\d)\s*\S?$/, /(\d[\d.]*,\d\d) ?€/, /^\W*(\d{1,3}[.,]\d\d)$/];
const UNPAID = /unfulfilled|cancell?ed|storniert|nicht erfüllt/i;
const SURE_SHARE = 0.6;

const two = (value) => String(value).padStart(2, '0');
const dayOf = (month, day) => `${two(MONTHS[month.toLowerCase()])}-${two(day)}`;
/** Whole cents. The decimal point is often lost, so the last two digits are the cents. */
function centsIn(text) {
  const digits = AMOUNTS.map((form) => form.exec(text)?.[1]).find(Boolean)?.replace(/\D/g, '');
  return digits?.length >= 3 ? Number(digits) : null;
}

function whenIn(text) {
  const english = WHEN.exec(text);
  const [month, day, hour, minute, half] = english ? english.slice(1) : [WHEN_GERMAN.exec(text)].flatMap((m) => (m ? [m[2], m[1], m[3], m[4], m[5]] : []));
  if (!month) return null;
  const hours = half ? (Number(hour) % 12) + (half.toLowerCase() === 'p' ? 12 : 0) : Number(hour);
  return hours < 24 && Number(minute) < 60 && day >= 1 && day <= 31 ? `${dayOf(month, day)} ${two(hours)}:${minute}` : null;
}

// Specks beside the text are read as a sign or a single letter, set off by a wide gap.
const withoutSpecks = (text) => text.replace(/^(?:[^\p{L}\d]+|\S\s{2,})+/u, '').trim();
const joinName = (parts) => parts.reduce((name, part) => (name.endsWith('-') ? name + part : `${name} ${part}`), '').trim();

/** The trips on one picture of the list: { when: 'MM-DD HH:MM', cents (null when not seen), name, note?, line }. */
export function cardsIn(lines) {
  const cards = [];
  let open = { cents: null, names: [] };
  lines.forEach(({ text }, line) => {
    const when = whenIn(text);
    const cents = when ? null : centsIn(text);
    if (when) {
      const note = UNPAID.exec(text)?.[0].toLowerCase();
      cards.push({ when, cents: open.cents, name: open.cents == null ? '' : joinName(open.names), line, ...(note && { note }) });
      open = { cents: null, names: [] };
    } else if (cents != null) open = { cents, names: [] };
    else open = { ...open, names: [...open.names, withoutSpecks(text)].filter(Boolean) };
  });
  return cards;
}

/** The week of tips on one picture: { ends: its two 'MM-DD', from Monday to Monday, cents, orders }, or null when it shows none, or not all of it yet. */
export function weekIn(lines) {
  const weeks = lines.map(({ text }) => WEEK.exec(text)).filter(Boolean);
  if (weeks.length !== 1) return null;
  const [, ...parts] = weeks[0];
  const ends = [parts.slice(0, 4), parts.slice(4)].map(([month, day, germanDay, germanMonth]) => dayOf(month ?? germanMonth, day ?? germanDay));
  const after = (label) => {
    const at = lines.findIndex(({ text }) => label.test(text));
    return at < 0 ? [] : [lines[at].text, lines[at + 1]?.text ?? ''];
  };
  const orders = after(/^\W*(trips|fahrten|lieferungen)\b/i).map((text) => /(\d+)\s*$/.exec(text)?.[1]).find(Boolean);
  const tip = after(/^\W*(tips?|trinkgeld(er)?)\b/i).slice(0, 1).map(centsIn)[0] ?? null;
  if (orders == null || (tip == null && Number(orders) > 0)) return null;
  return { ends, cents: tip ?? 0, orders: Number(orders) };
}

const addDays = (date, days) => {
  const time = Date.parse(`${date}T00:00:00Z`);
  return Number.isNaN(time) ? null : new Date(time + days * 86_400_000).toISOString().slice(0, 10);
};
const isMonday = (date) => new Date(`${date}T00:00:00Z`).getUTCDay() === 1;

const count = (values) => values.reduce((votes, value) => votes.set(value, (votes.get(value) ?? 0) + 1), new Map());
/** The value read most often, the longer text of two equals, and its share of the readings. */
function vote(values) {
  const ranked = [...count(values)].sort(([a, m], [b, n]) => n - m || String(b).length - String(a).length);
  return ranked.length ? { value: ranked[0][0], share: ranked[0][1] / values.length } : { value: null, share: 0 };
}

/** Whether [a] is likely [b] with one digit misread, or with its AM or PM lost. */
function isMisreadingOf(a, b) {
  const different = [...a].filter((letter, index) => letter !== b[index]).length;
  const clock = a.length - 5; // with a year in front or without
  const isSameElse = a.slice(0, clock) === b.slice(0, clock) && a.slice(-3) === b.slice(-3);
  return different === 1 || (isSameElse && Math.abs(Number(a.slice(clock, -3)) - Number(b.slice(clock, -3))) === 12);
}

function groupTrips(frames) {
  const readings = frames.flatMap((cards, frame) => cards.map((card) => ({ ...card, frame })));
  const times = groups(readings, ({ when }) => when);
  return [...times].flatMap(([when, own]) => {
    // Two trips in one minute stand side by side in the same picture, with an amount each.
    const pairs = [...groups(own.filter(({ cents }) => cents != null), ({ frame }) => frame).values()].filter((cards) => new Set(cards.map(({ cents }) => cents)).size > 1);
    const amounts = pairs.length > 1 ? [...count(pairs.flat().map(({ cents }) => cents))].filter(([, times_]) => times_ > 1).map(([cents]) => cents) : [];
    return amounts.length > 1 ? amounts.map((cents) => ({ when, own: own.filter((card) => card.cents === cents) })) : [{ when, own }];
  });
}

const isTwice = (own) => [...groups(own.filter(({ cents }) => cents != null), ({ frame }) => frame).values()].filter((cards) => cards.length > 1).length > 1;

/**
 * The page's data from all pictures: frames = the cards of each picture, weeks = the weeks of tips in the order they were seen.
 * doubts names (by time) the trips read too seldom or too differently to be sure; unlikely those of them that look like another
 * trip with its time misread.
 */
export function dataFrom({ frames, weeks }, today) {
  const yearOf = (day) => (`${today.slice(0, 4)}-${day}` <= today ? Number(today.slice(0, 4)) : Number(today.slice(0, 4)) - 1);
  const found = groupTrips(frames);
  const isStray = ({ when, own }) => own.length === 1 && found.some((other) => other.own.length > 1 && isMisreadingOf(when, other.when)
    && (own[0].cents == null || other.own.some(({ cents }) => cents === own[0].cents)));
  const trips = found.map((group) => {
    const { when, own } = group;
    const isUnlikely = isStray(group);
    const seen = own.filter(({ cents }) => cents != null);
    const amount = vote(seen.map(({ cents }) => cents));
    const right = seen.filter(({ cents }) => cents === amount.value);
    const orders = vote(right.map((card) => card.orders).filter(Boolean)).value ?? 1;
    const note = own.find((card) => card.note)?.note;
    const row = [`${yearOf(when.slice(0, 5))}-${when}`, amount.value ?? 0, orders, vote(right.map(({ name }) => name)).value ?? '', ...(note ? [note] : [])];
    return { row, isTwice: isTwice(own), isUnlikely, isSure: !isUnlikely && seen.length > 1 && amount.share >= SURE_SHARE };
  }).sort((a, b) => a.row[0].localeCompare(b.row[0]) || a.row[1] - b.row[1]);
  // One end of a week may be misread: the one that is a Monday tells the other.
  const mondayOf = ([start, end]) => {
    const first = `${yearOf(start)}-${start}`;
    const before = addDays(`${yearOf(start) + (end < start ? 1 : 0)}-${end}`, -7);
    return [first, before].find((date) => date && isMonday(date)) ?? null;
  };
  const tips = new Map(weeks.map(({ ends, cents, orders }) => [mondayOf(ends), [cents, orders]]).filter(([monday]) => monday));
  return {
    trips: trips.map(({ row }) => row),
    tips: [...tips].map(([monday, rest]) => [monday, ...rest]).sort(([a], [b]) => a.localeCompare(b)),
    repeated: trips.filter((trip) => trip.isTwice).map(({ row }) => row),
    doubts: trips.filter(({ isSure }) => !isSure).map(({ row }) => row[0]),
    unlikely: trips.filter(({ isUnlikely }) => isUnlikely).map(({ row }) => row[0]),
  };
}

/** What is left to check of [found] when [saved] trips are known: those are settled, and a near copy of one is a new doubt. */
export function checkAgainst(saved, found) {
  const known = new Set(saved.map(([when]) => when));
  const copies = found.trips.filter(([when, cents]) => !known.has(when) && saved.some((trip) => trip[1] === cents && isMisreadingOf(when, trip[0]))).map(([when]) => when);
  const open = (times) => [...new Set([...times, ...copies])].filter((when) => !known.has(when));
  return { ...found, doubts: open(found.doubts), unlikely: open(found.unlikely) };
}

/** [added] put into [old] (null for a new account) as new data: known trips stay as they are, and of a week's tips those with
 * more orders, as an older recording may show the week before it was over. */
export function mergeData(old, added) {
  const known = old ?? { trips: [], tips: [], repeated: [] };
  const byTime = (a, b) => a[0].localeCompare(b[0]) || a[1] - b[1];
  const amounts = groups(known.trips, ([when]) => when);
  const isNew = ([when, cents]) => !amounts.has(when) || (added.trips.filter((trip) => trip[0] === when).length > amounts.get(when).length && !amounts.get(when).some((trip) => trip[1] === cents));
  const trips = [...known.trips, ...added.trips.filter(isNew)].sort(byTime);
  const tips = [...groups([...known.tips, ...added.tips], ([monday]) => monday).values()].map((weeks) => weeks.reduce((best, week) => (week[2] >= best[2] ? week : best))).sort(byTime);
  const repeated = [...new Map([...known.repeated, ...added.repeated].map((trip) => [trip[0], trip])).values()].sort(byTime);
  const days = [...[...trips, ...tips].map(([when]) => when.slice(0, 10)), known.from, added.from].filter(Boolean).sort();
  return { from: days[0], to: [...trips.map(([when]) => when.slice(0, 10)), known.to, added.to, days[0]].filter(Boolean).sort().at(-1), trips, tips, repeated };
}
