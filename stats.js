// The sums behind the earnings page, with no page in it (tests/web-earnings.test.mjs). Money is whole cents; dates are the
// local dates of the trips as text (2026-10-19), so no time zone of the reader can move a trip to another day.
const DAY_MS = 86_400_000;
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const CHAINS = ["McDonald's", 'KFC', 'Burger King', 'Subway', 'Pizza Hut', "L'Osteria", 'Hans im Glück', 'Sushi Tomo', 'Burgermeister',
  'Five Guys', 'dean&david', "Ruff's Burger", 'Türkitch', 'Strada del Goethe', 'Uncle Smash', 'LuBu', 'ECHTE BÄRLINER', 'Pepenero',
  'Kaimug', 'pureburrito', 'Goldies Smashburger', 'Min Ga', 'Shawarmery', 'Swaad', 'Linh Anh', 'Schnitzery'];
const MUNICH = { lat: 48.137, lng: 11.575 };
const MUNICH_CLOCK = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', hour: 'numeric', hourCycle: 'h23' });
const SALARY_START = '2026-10-19'; // a Monday
const SALARY_WEEKS = 5;
const OTHER_SALARY_WEEKS = { '2026-11-23': 4 }; // salaries of another length, by their first day

/** What is left of [cents] after 30% is taken off. */
export const afterCut = (cents) => Math.floor((cents * 7 + 5) / 10);

const dayNumber = (date) => Date.parse(`${date}T00:00:00Z`) / DAY_MS;
const dateOf = (number) => new Date(number * DAY_MS).toISOString().slice(0, 10);
const weekdayOf = (date) => (dayNumber(date) + 3) % 7; // 0 = Monday; day 0 (1970-01-01) was a Thursday
const sum = (items, pick) => items.reduce((total, item) => total + pick(item), 0);

/** Map.groupBy, for phones that do not have it yet. */
export function groups(items, keyOf) {
  const map = new Map();
  for (const item of items) map.set(keyOf(item), [...(map.get(keyOf(item)) ?? []), item]);
  return map;
}

/** The rows of the data file, [when, cents, orders, name, note], as trips. */
export const toTrips = (rows) => rows.map(([when, cents, orders, name, note]) => {
  const [date, clock] = when.split(' ');
  const [hour, minute] = clock.split(':').map(Number);
  return { date, clock, hour: hour + minute / 60, cents, orders, name, note };
});

/** The tips in the data file, [Monday of the week, cents, orders as Uber counts them]: Uber shows tips per week only. */
export const toTips = (rows) => rows.map(([date, cents, orders]) => ({ date, cents, orders }));

export const within = (items, { from, to }) => items.filter(({ date }) => date >= from && date <= to);

/** Trips without pay (canceled, unfulfilled) count for nothing. */
export function summarize(trips) {
  const paid = trips.filter(({ cents }) => cents > 0);
  return { cents: sum(paid, (t) => t.cents), trips: paid.length, orders: sum(paid, (t) => t.orders), days: new Set(paid.map((t) => t.date)).size };
}

/** The tips of the weeks that start in [range], or all of them, in cents. */
export const tipsOf = (tips, range) => sum(range ? within(tips, range) : tips, ({ cents }) => cents);

/** Periods of [weeks] whole weeks (Monday to Sunday), or as many as [others] says for their first day, counted from SALARY_START,
 * those without a trip included. */
function periods(trips, tips, weeks, others = {}) {
  const dates = [...trips, ...tips].map(({ date }) => date).sort();
  if (!dates.length) return [];
  const start = dayNumber(SALARY_START);
  const found = [];
  let first = start + Math.min(0, Math.floor((dayNumber(dates[0]) - start) / (weeks * 7))) * weeks * 7;
  while (dateOf(first) <= dates.at(-1)) {
    const next = first + (others[dateOf(first)] ?? weeks) * 7;
    const range = { from: dateOf(first), to: dateOf(next - 1) };
    if (range.to >= dates[0]) found.push({ ...range, ...summarize(within(trips, range)), tips: tipsOf(tips, range) });
    first = next;
  }
  return found;
}

export const byWeek = (trips, tips) => periods(trips, tips, 1);
export const bySalary = (trips, tips) => periods(trips, tips, SALARY_WEEKS, OTHER_SALARY_WEEKS);

/** Every day from [from] to [to] with its pay and the running total. */
export function byDay(trips, from, to) {
  const ofDay = groups(trips, ({ date }) => date);
  let running = 0;
  return Array.from({ length: dayNumber(to) - dayNumber(from) + 1 }, (_, index) => {
    const date = dateOf(dayNumber(from) + index);
    const day = summarize(ofDay.get(date) ?? []);
    running += day.cents;
    return { date, ...day, running };
  });
}

/** The days of [range] with a trip in the list, unpaid ones too, each with its trips from first to last. */
export function daysWorked(trips, range) {
  return [...groups(within(trips, range), ({ date }) => date)]
    .map(([date, own]) => ({ date, ...summarize(own), list: [...own].sort((a, b) => a.hour - b.hour) }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

export function byWeekday(trips) {
  const ofWeekday = groups(trips, ({ date }) => weekdayOf(date));
  return WEEKDAYS.map((label, index) => ({ label, ...summarize(ofWeekday.get(index) ?? []) }));
}

export function byHour(trips) {
  const paid = trips.filter(({ cents }) => cents > 0);
  if (!paid.length) return [];
  const hours = paid.map((t) => Math.floor(t.hour));
  const first = Math.min(...hours);
  return Array.from({ length: Math.max(...hours) - first + 1 }, (_, index) => {
    const inHour = paid.filter((_trip, i) => hours[i] === first + index);
    return { hour: first + index, cents: sum(inHour, (t) => t.cents), trips: inHour.length };
  });
}

export function byBatch(trips) {
  const sizes = groups(trips, ({ orders }) => Math.min(orders, 4));
  return ['1 order', '2 orders', '3 orders', '4 or 5 orders'].map((label, index) => ({ label, ...summarize(sizes.get(index + 1) ?? []) }));
}

// Uber cuts long names, and lists a batch by all its stops: the first stop is the only one always there.
const placeOf = ({ name }) => {
  const first = name.split(', ')[0];
  return CHAINS.find((chain) => first.toLowerCase().startsWith(chain.toLowerCase())) ?? first;
};

export function byPlace(trips) {
  return [...groups(trips, placeOf)].map(([place, own]) => ({ place, ...summarize(own) }))
    .map(({ place, cents, trips: count }) => ({ place, cents, trips: count })).sort((a, b) => b.cents - a.cents);
}

/** Cents per hour between the first and the last trip of a day; the last one is left out, as its own length is unknown. */
export function perHour(trips) {
  const shifts = [...groups(trips.filter(({ cents }) => cents > 0), ({ date }) => date).values()]
    .map((day) => [...day].sort((a, b) => a.hour - b.hour)).filter((day) => day.length > 1);
  const hours = sum(shifts, (day) => day.at(-1).hour - day[0].hour);
  return hours ? sum(shifts, (day) => sum(day.slice(0, -1), (t) => t.cents)) / hours : null;
}

/** When the sun sets in Munich on [date], as an hour of the local clock (the usual sunrise equation, good to a few minutes). */
export function sunset(date) {
  const rad = Math.PI / 180;
  const cycle = dayNumber(date) - dayNumber('2000-01-01') - MUNICH.lng / 360;
  const anomaly = (357.5291 + 0.98560028 * cycle) % 360;
  const center = 1.9148 * Math.sin(anomaly * rad) + 0.02 * Math.sin(2 * anomaly * rad);
  const ecliptic = (anomaly + center + 282.9372) % 360;
  const declination = Math.asin(Math.sin(ecliptic * rad) * Math.sin(23.44 * rad));
  const noon = 12 - MUNICH.lng / 15 + 24 * (0.0053 * Math.sin(anomaly * rad) - 0.0069 * Math.sin(2 * ecliptic * rad));
  const angle = Math.acos((Math.sin(-0.833 * rad) - Math.sin(MUNICH.lat * rad) * Math.sin(declination)) / (Math.cos(MUNICH.lat * rad) * Math.cos(declination)));
  return noon + angle / rad / 15 + Number(MUNICH_CLOCK.format(new Date(`${date}T12:00:00Z`))) - 12;
}
