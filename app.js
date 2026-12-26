// The earnings page: opens the encrypted data with the key of the private link and draws it. core.js and dom.js are the ones of
// the rooms page (scripts/earnings-web.mjs puts them beside this file).
import { drawNight, drawSeries } from './charts.js?v=6100588a5d';
import { keyFromText, openFeed } from './core.js?v=6100588a5d';
import { $, h } from './dom.js?v=6100588a5d';
import { afterCut, byBatch, byDay, byHour, byPlace, bySalary, byWeek, byWeekday, daysWorked, perHour, summarize, sunset, tipsOf, toTips, toTrips, within } from './stats.js?v=6100588a5d';

const DATA_FILE = 'earnings.bin';
const KEY_NAME = 'earnings.key';
const PAGE_SIZE = 20;
const LONG_BREAK_DAYS = 7;
const euros = new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'EUR' });
const money = (cents) => euros.format(cents / 100);
const day = (date, options) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', ...options });
const shortDay = (date) => day(date, { day: 'numeric', month: 'short' });
const longDay = (date) => day(date, { weekday: 'short', day: 'numeric', month: 'short' });
const plural = (count, word, many = `${word}s`) => `${count} ${count === 1 ? word : many}`;
const span = ({ from, to }) => (from.slice(0, 7) === to.slice(0, 7) ? `${Number(from.slice(8))}–${shortDay(to)}` : `${shortDay(from)} – ${shortDay(to)}`);

const percent = (part, whole) => (whole ? `${((part / whole) * 100).toFixed(1)}%` : '–');
const withTips = ({ cents, tips }) => cents + tips;

const state = { data: null, trips: [], tips: [], range: null, open: new Set(), isAfterCut: true, isRunning: false, shown: PAGE_SIZE };
const pay = (cents) => (state.isAfterCut ? afterCut(cents) : cents);
const average = (cents, count) => (count ? pay(cents) / count : 0);
const isSame = (a, b) => a?.from === b?.from && a?.to === b?.to;

/** The chosen salary, cut to the days the recording covers; all of them when none is chosen. */
function chosenDays() {
  const { data, range } = state;
  if (!range) return { from: data.from, to: data.to };
  return { from: range.from < data.from ? data.from : range.from, to: range.to > data.to ? data.to : range.to };
}
const chosenTrips = () => within(state.trips, chosenDays());

function change(next) {
  Object.assign(state, { shown: PAGE_SIZE }, next);
  draw();
}

// ---- small pieces ----

function choices(host, options) {
  const focused = [...host.children].indexOf(document.activeElement);
  host.replaceChildren(...options.map(({ label, isOn, choose }) => h('button', { type: 'button', class: 'choice', 'aria-pressed': String(isOn), onclick: choose }, label)));
  if (focused >= 0) host.children[Math.min(focused, host.children.length - 1)].focus();
}

const hideTip = () => { $('tip').hidden = true; };

function tip(host, place, title, lines) {
  const box = $('tip');
  box.hidden = false;
  box.replaceChildren(h('strong', {}, title), ...lines.map((line) => h('span', {}, line)));
  $('spoken').textContent = [title, ...lines].join(', ');
  const area = host.getBoundingClientRect();
  const [x, y] = [area.left + place.x, area.top + place.y];
  box.style.left = `${Math.max(8, Math.min(innerWidth - box.offsetWidth - 8, x - box.offsetWidth / 2))}px`;
  const above = y - place.r - box.offsetHeight - 10;
  box.style.top = `${above > 8 ? above : y + place.r + 12}px`;
}

function rows(host, items) {
  const max = Math.max(...items.map(({ value }) => value), 1);
  host.replaceChildren(...items.map(({ label, value, note }) => {
    const bar = h('span', { class: 'bar' });
    bar.style.width = `${(value / max) * 100}%`;
    return h('div', { class: 'row' }, h('span', { class: 'row-label' }, label), h('span', { class: 'track' }, bar), h('span', { class: 'row-value' }, money(value)), h('span', { class: 'row-note' }, note));
  }));
}

const table = (host, heads, lines) => host.replaceChildren(
  h('thead', {}, h('tr', {}, heads.map(({ text, isNumber }) => h('th', { scope: 'col', class: isNumber && 'number' }, text)))),
  h('tbody', {}, lines.map((cells) => h('tr', {}, cells.map((cell, i) => h('td', { class: heads[i].isNumber && 'number' }, cell))))),
);

// ---- the parts of the page ----

function drawControls(salaries) {
  const { range, isAfterCut } = state;
  choices($('periods'), [
    ...salaries.map((salary) => ({ label: span(salary), isOn: isSame(salary, range), choose: () => change({ range: salary }) })).reverse(),
    { label: 'All', isOn: !range, choose: () => change({ range: null }) },
  ]);
  choices($('cut'), [
    { label: 'After 30%', isOn: isAfterCut, choose: () => change({ isAfterCut: true }) },
    { label: 'Before', isOn: !isAfterCut, choose: () => change({ isAfterCut: false }) },
  ]);
}

function drawHero(trips) {
  const all = summarize(trips);
  const tips = tipsOf(state.tips, state.range);
  const inApp = all.cents + tips;
  const kept = afterCut(inApp);
  const { from, to } = state.range ?? state.data;
  const lastDay = state.data.to;
  const name = !state.range ? 'All earnings' : to >= lastDay ? 'This month’s salary' : 'Salary';
  const until = to > lastDay ? `, counted up to ${shortDay(lastDay)}` : '';
  $('title').textContent = `${name}, ${day(from, { day: 'numeric', month: 'long' })} to ${day(to, { day: 'numeric', month: 'long', year: 'numeric' })}${until}`;
  $('total').textContent = money(pay(inApp));
  $('split').replaceChildren(h('span', { class: 'keep' }, '70%'), h('span', { class: 'cut' }, '30%'));
  $('split').setAttribute('aria-label', `${money(inApp)} in the app: ${money(kept)} kept, ${money(inApp - kept)} taken off`);
  $('split-key').replaceChildren(
    h('span', { class: 'k keep' }, h('b', {}, money(kept)), ' you keep'),
    h('span', { class: 'k cut' }, h('b', {}, money(inApp - kept)), ' taken off'),
    h('span', {}, h('b', {}, money(inApp)), ' in the app, tips included'),
  );
  const hourly = perHour(trips);
  const facts = [
    ['Trip pay', money(pay(all.cents))], ['Tips', money(pay(tips))],
    ['Trips', String(all.trips)], ['Orders delivered', String(all.orders)], ['Days worked', String(all.days)],
    ['Per day worked', money(average(all.cents, all.days))], ['Per trip', money(average(all.cents, all.trips))],
    ['Per hour, about', hourly == null ? '–' : money(pay(hourly))],
  ];
  $('facts').replaceChildren(...facts.map(([name, value]) => h('div', {}, h('dt', {}, name), h('dd', {}, value))));
}

function drawNightPanel() {
  const { data, trips } = state;
  const { from, to } = chosenDays();
  const host = $('night');
  drawNight(host, {
    trips: trips.filter(({ cents }) => cents > 0).sort(SORTS.old),
    days: byDay(trips, data.from, data.to).map(({ date }) => date),
    isChosen: ({ date }) => date >= from && date <= to,
    monthLabel: (date) => day(date, { month: 'short' }),
    onShow(trip, place) {
      if (!trip) return hideTip();
      return tip(host, place, money(pay(trip.cents)), [`${longDay(trip.date)}, ${trip.clock}`, trip.name, ...(trip.orders > 1 ? [plural(trip.orders, 'order')] : [])]);
    },
  });
}

/** A line of a money table. The button in [name] carries a data-key, by which moneyTable gives the focus back. */
function moneyLine(name, note, inApp, { tips = 0, bar = '', cls } = {}) {
  return h('tr', { role: 'row', class: cls },
    h('th', { scope: 'row', role: 'rowheader' }, name, note && h('small', {}, note)),
    h('td', { role: 'cell', class: 'bar-cell' }, bar),
    h('td', { role: 'cell', class: 'number' }, money(inApp), tips ? h('small', {}, `${money(tips)} tips`) : ''),
    h('td', { role: 'cell', class: 'number less' }, inApp ? `−${money(inApp - afterCut(inApp))}` : money(0)),
    h('td', { role: 'cell', class: 'number kept' }, money(afterCut(inApp))));
}

function periodNote({ trips, days, to }, unpaid = 0) {
  const { to: lastDay } = state.data;
  if (!trips) return unpaid ? `${unpaid} unpaid` : 'No trips';
  return `${plural(trips, 'trip')}, ${plural(days, 'day')}${unpaid ? `, ${unpaid} unpaid` : ''}${to > lastDay ? `, up to ${shortDay(lastDay)}` : ''}`;
}

function stack(period, max) {
  const bar = h('span', { class: 'stack' }, h('span', { class: 'keep' }), h('span', { class: 'cut' }));
  bar.style.width = `${(withTips(period) / max) * 100}%`;
  return withTips(period) ? bar : '';
}

// The rows are laid out as a grid (style.css), which makes some browsers forget that this is a table: hence the roles.
function moneyTable(host, first, lines, periods, isChoosing = false) {
  const { key } = host.contains(document.activeElement) ? document.activeElement.dataset : {};
  const heads = [[first], ['', 'bar-cell'], ['In the app', 'number'], ['30% off', 'number less'], ['You keep', 'number']];
  const total = periods.reduce((sum, period) => Object.fromEntries(['cents', 'tips', 'trips', 'days'].map((name) => [name, sum[name] + period[name]])), { cents: 0, tips: 0, trips: 0, days: 0 });
  host.setAttribute('role', 'table');
  host.replaceChildren(
    h('thead', { role: 'rowgroup' }, h('tr', { role: 'row' }, heads.map(([text, cls]) => h('th', { scope: 'col', role: 'columnheader', class: cls }, text)))),
    h('tbody', { role: 'rowgroup', class: isChoosing ? 'some' : null }, lines),
    h('tfoot', { role: 'rowgroup' }, moneyLine('Total', periodNote({ ...total, to: '' }), withTips(total), { tips: total.tips })),
  );
  if (key) host.querySelector(`[data-key="${key}"]`)?.focus();
}

function drawSalaries(salaries) {
  const max = Math.max(...salaries.map(withTips));
  const lines = salaries.map((salary) => {
    const isOn = isSame(salary, state.range);
    const name = h('button', { type: 'button', 'data-key': salary.from, 'aria-pressed': String(isOn), onclick: () => change({ range: isOn ? null : salary }) }, span(salary));
    return moneyLine(name, periodNote(salary), withTips(salary), { tips: salary.tips, bar: stack(salary, max), cls: isOn && 'on' });
  });
  moneyTable($('salaries'), 'Salary', lines, salaries, Boolean(state.range));
}

/** A button that opens and closes the lines below it. Several can be open, so nothing above the finger moves. */
function opener(key, label) {
  const isOpen = state.open.has(key);
  const toggle = () => {
    state.open = new Set(isOpen ? [...state.open].filter((other) => other !== key) : [...state.open, key]);
    drawWeeks();
  };
  return h('button', { type: 'button', class: 'opener', 'data-key': key, 'aria-expanded': String(isOpen), onclick: toggle }, label);
}

function dayLines({ date, cents, trips, orders, list }) {
  const key = `day-${date}`;
  const line = moneyLine(opener(key, longDay(date)), trips ? `${plural(trips, 'trip')}, ${plural(orders, 'order')}` : 'Nothing paid', cents, { cls: 'day' });
  if (!state.open.has(key)) return [line];
  return [line, ...list.map((trip) => moneyLine(
    [h('b', {}, trip.clock), ' ', trip.name], [trip.orders > 1 && plural(trip.orders, 'order'), trip.note].filter(Boolean).join(', '), trip.cents, { cls: 'trip' },
  ))];
}

function drawWeeks() {
  const { trips, tips, range } = state;
  const weeks = byWeek(trips, tips).filter(({ from, to }) => !range || (from >= range.from && to <= range.to));
  const max = Math.max(...weeks.map(withTips));
  const lines = weeks.flatMap((week) => {
    const key = `week-${week.from}`;
    const days = daysWorked(trips, week);
    const unpaid = days.reduce((count, { list }) => count + list.length, 0) - week.trips;
    const line = moneyLine(days.length || week.tips ? opener(key, span(week)) : span(week), periodNote(week, unpaid), withTips(week), { tips: week.tips, bar: stack(week, max) });
    if (!state.open.has(key)) return [line];
    return [line, ...days.flatMap(dayLines), ...(week.tips ? [moneyLine('Tips', 'Uber shows them per week', week.tips, { cls: 'day' })] : [])];
  });
  moneyTable($('weeks'), 'Week', lines, weeks);
}

function drawTips(weeks) {
  const { range } = state;
  rows($('tips'), weeks.filter((week) => withTips(week) && (!range || (week.from >= range.from && week.to <= range.to)))
    .map((week) => ({ label: span(week), value: pay(week.tips), note: `+${percent(week.tips, week.cents)}` })));
}

function longestBreak(trips) {
  const dates = [...new Set(trips.map(({ date }) => date))].sort();
  const breaks = dates.slice(1).map((to, i) => ({ from: dates[i], to, days: byDay([], dates[i], to).length - 2 }));
  return breaks.sort((a, b) => b.days - a.days)[0];
}

function notableFacts(paid) {
  const all = summarize(paid);
  const tips = tipsOf(state.tips, state.range);
  const best = (list, value = ({ cents }) => cents) => [...list].sort((a, b) => value(b) - value(a))[0];
  const { from, to } = chosenDays();
  const topDay = best(byDay(paid, from, to));
  const topTrip = best(paid);
  const dark = paid.filter(({ date, hour }) => hour > sunset(date)).length;
  const [single, , triple] = byBatch(paid);
  const facts = [
    [`${longDay(topDay.date)} was the best day`, `${money(pay(topDay.cents))} from ${plural(topDay.trips, 'trip')}. An average day brought ${money(average(all.cents, all.days))}, without tips.`],
    [`Tips added ${percent(tips, all.cents)} to the trip pay`, `${money(pay(tips))} for ${plural(all.orders, 'order')}, or ${money(average(tips, all.orders))} an order.`],
    [`The best trip paid ${money(pay(topTrip.cents))}`, `${plural(topTrip.orders, 'order')} on ${longDay(topTrip.date)} at ${topTrip.clock}, starting at ${topTrip.name.split(', ')[0]}.`],
    [`${Math.round((dark / paid.length) * 100)}% of trips were after dark`, `${dark} of ${paid.length} trips came after sunset in Munich.`],
  ];
  if (single.trips && triple.trips) {
    facts.push(['Batches pay more per trip, less per order', `Three orders together paid ${money(average(triple.cents, triple.trips))} on average, a single order ${money(average(single.cents, single.trips))}. Per order, the three come to ${money(average(triple.cents, triple.orders))} each.`]);
  }
  if (state.range) return facts;
  const week = best(byWeek(paid, state.tips), withTips);
  const rest = longestBreak(paid);
  return [
    ...facts, [`${span(week)} was the best week`, `${money(pay(withTips(week)))} in ${plural(week.days, 'day')}, tips included.`],
    ...(rest?.days >= LONG_BREAK_DAYS ? [[`${rest.days} days without a trip`, `Nothing is listed between ${shortDay(rest.from)} and ${shortDay(rest.to)}.`]] : []),
  ];
}

function drawNotable(trips) {
  const paid = trips.filter(({ cents }) => cents > 0);
  $('notable').replaceChildren(...(paid.length ? notableFacts(paid) : []).map(([title, text]) => h('li', {}, h('strong', {}, title), h('span', {}, text))));
}

function drawDays(trips) {
  const { isRunning } = state;
  const { from, to } = chosenDays();
  const days = byDay(trips, from, to);
  const host = $('days');
  choices($('day-mode'), [
    { label: 'Each day', isOn: !isRunning, choose: () => change({ isRunning: false }) },
    { label: 'Running total', isOn: isRunning, choose: () => change({ isRunning: true }) },
  ]);
  const every = days.length > 31 ? 14 : 7;
  drawSeries(host, {
    isLine: isRunning,
    items: days.map(({ date, cents, running }, index) => ({
      value: pay(isRunning ? running : cents) / 100,
      label: days.length <= 7 ? day(date, { weekday: 'short' }) : index % every === 0 && shortDay(date),
    })),
    onShow(index, place) {
      if (!place) return hideTip();
      const { date, cents, trips: count, running } = days[index];
      return tip(host, place, longDay(date), [count ? `${money(pay(cents))} from ${plural(count, 'trip')}` : 'No trips', `${money(pay(running))} so far`]);
    },
  });
}

function drawHours(trips) {
  const hours = byHour(trips);
  const host = $('hours');
  drawSeries(host, {
    items: hours.map(({ hour, cents }) => ({ value: pay(cents) / 100, label: String(hour) })),
    onShow(index, place) {
      if (!place) return hideTip();
      const { hour, cents, trips: count } = hours[index];
      return tip(host, place, `${hour}:00 to ${hour + 1}:00`, [`${money(pay(cents))} from ${plural(count, 'trip')}`, `${money(average(cents, count))} a trip`]);
    },
  });
}

function drawPatterns(trips) {
  rows($('weekday'), byWeekday(trips).map(({ label, cents, days }) => ({ label, value: average(cents, days), note: days ? plural(days, 'day') : 'not worked' })));
  table($('batch'), [{ text: 'Trip with' }, { text: 'Trips', isNumber: true }, { text: 'Per trip', isNumber: true }, { text: 'Per order', isNumber: true }],
    byBatch(trips).filter((size) => size.trips).map(({ label, cents, trips: count, orders }) => [label, String(count), money(average(cents, count)), money(average(cents, orders))]));
  rows($('places'), byPlace(trips).filter(({ cents }) => cents).slice(0, 10).map(({ place, cents, trips: count }) => ({ label: place, value: pay(cents), note: plural(count, 'trip') })));
}

const SORTS = {
  new: (a, b) => b.date.localeCompare(a.date) || b.hour - a.hour,
  old: (a, b) => a.date.localeCompare(b.date) || a.hour - b.hour,
  high: (a, b) => b.cents - a.cents,
  low: (a, b) => a.cents - b.cents,
};
const plain = (text) => text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replaceAll('ß', 'ss');

function drawTrips(trips) {
  const word = plain($('find').value.trim());
  const found = trips.filter(({ name }) => plain(name).includes(word)).sort(SORTS[$('sort').value]);
  const { cents: together, trips: paid } = summarize(found);
  const unpaid = found.length - paid ? `, ${found.length - paid} of them unpaid` : '';
  $('found').textContent = found.length ? `${plural(found.length, 'trip')}${unpaid}, ${money(pay(together))} together` : 'No trip matches. Try a shorter word.';
  const heads = [{ text: 'When' }, { text: 'Where' }, { text: 'Orders', isNumber: true }, { text: state.isAfterCut ? 'After 30%' : 'Before', isNumber: true }];
  table($('trips'), heads, found.slice(0, state.shown).map(({ date, clock, name, note, orders, cents }) => [
    [h('span', { class: 'when' }, longDay(date)), ' ', h('span', { class: 'when' }, clock)],
    note ? `${name} (${note})` : name, String(orders), money(pay(cents)),
  ]));
  $('more').hidden = found.length <= state.shown;
  $('more').textContent = `Show all ${found.length} trips`;
}

function drawMethod() {
  const { trips, tips, data: { from, to, repeated } } = state;
  const salary = bySalary(trips, tips).at(-1);
  const unpaid = trips.filter(({ cents }) => !cents);
  const lastFullDay = byWeek(trips, tips).filter((week) => week.to <= to).at(-1)?.to ?? '';
  const [counted, listed] = [tips, trips].map((items) => items.filter(({ date }) => date <= lastFullDay).reduce((total, { orders }) => total + orders, 0));
  const twice = repeated.reduce((total, [, cents]) => total + cents, 0);
  const lines = [
    `The amounts come from two screen recordings of the Uber app: the trip list, with ${trips.length + repeated.length} entries from ${shortDay(from)} to ${shortDay(to)}, and the tips of ${plural(tips.length, 'week')}.`,
    'A salary is five weeks from Monday to Sunday, counted from 19 October.',
    salary?.to > to && `The last salary runs until ${shortDay(salary.to)}. Trips and tips after ${shortDay(to)} are not in it yet.`,
    repeated.length && `${plural(repeated.length, 'batch', 'batches')} stood in the list twice, with the same places, minute and amount: ${repeated.map(([when, cents]) => `${shortDay(when.slice(0, 10))} (${money(cents)})`).join(', ')}. Each is counted once. If Uber did pay them twice, add ${money(twice)}, or ${money(afterCut(twice))} after 30%.`,
    counted > listed && `Up to ${shortDay(lastFullDay)} Uber counts ${counted} orders, and its trip list shows ${listed}, unpaid ones included. Any pay for the other ${counted - listed} is not in these totals.`,
    unpaid.length && `${plural(unpaid.length, 'trip')} paid nothing and is not in the number of trips: ${unpaid.map(({ date, name, note }) => `${name.split(' (')[0]} on ${shortDay(date)} (${note})`).join(', ')}.`.replace('trips paid nothing and is', 'trips paid nothing and are'),
    '“After 30%” is every amount times 0.7, tips too. Rows are rounded to the cent, so adding them up can differ from the total by a few cents.',
    'Uber shows tips per week, not per trip or day. So days, hours, restaurants, single trips and averages are trip pay without tips.',
    'Pay per hour is an estimate: the time from the first to the last trip of each day, breaks included, without the last trip itself.',
    'Uber shortens long names, so a batch can have more stops than its name shows. Its whole pay counts for its first pick-up.',
  ];
  $('method').replaceChildren(...lines.filter(Boolean).map((text) => h('li', {}, text)));
}

function draw() {
  const salaries = bySalary(state.trips, state.tips);
  const weeks = byWeek(state.trips, state.tips);
  const trips = chosenTrips();
  hideTip();
  drawControls(salaries);
  drawHero(trips);
  drawNightPanel();
  drawSalaries(salaries);
  drawWeeks();
  drawTips(weeks);
  drawNotable(trips);
  drawDays(trips);
  drawHours(trips);
  drawPatterns(trips);
  drawTrips(trips);
}

function downloadCsv() {
  // A leading = + - or @ would run as a formula in a spreadsheet.
  const cell = (value) => `"${value.replace(/^[=+\-@]/, "'$&").replaceAll('"', '""')}"`;
  const euro = (cents) => (cents / 100).toFixed(2);
  const lines = chosenTrips().sort(SORTS.old).map((trip) => [trip.date, trip.clock, cell(trip.name), trip.orders, euro(trip.cents), euro(afterCut(trip.cents))].join(','));
  const tips = (state.range ? within(state.tips, state.range) : state.tips).map(({ date, cents }) => [date, '', cell('Tips of the week from this Monday'), '', euro(cents), euro(afterCut(cents))].join(','));
  const text = ['\ufeffDate,Time,Places,Orders,In the app (EUR),After 30% (EUR)', ...lines, ...tips, ''].join('\n');
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
  h('a', { href: url, download: 'uber-earnings.csv' }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

// ---- opening ----

/** The key of the private link, kept on this device so that the bare address opens too. */
function readKey() {
  const fromLink = new URLSearchParams(location.hash.slice(1)).get('k');
  try {
    if (keyFromText(fromLink)) localStorage.setItem(KEY_NAME, fromLink);
    return keyFromText(localStorage.getItem(KEY_NAME));
  } catch {
    return keyFromText(fromLink); // no storage in this browser: the link alone still opens the page
  }
}

/** The key in a pasted private link, or pasted alone; null when there is none. */
const keyIn = (text) => text.match(/(?:^|k=)([\w-]{43})(?![\w-])/)?.[1] ?? null;

function askForLink(message) {
  $('gate-text').textContent = message;
  $('unlock').hidden = false;
  $('unlock').onsubmit = (event) => {
    event.preventDefault();
    const text = keyIn($('pasted').value.trim());
    if (!text) $('gate-text').textContent = 'That is not the full link. Copy all of it, up to the last letter, and paste it again.';
    else if (location.hash === `#k=${text}`) location.reload();
    else location.hash = `k=${text}`; // the page starts again with it (hashchange)
  };
}

async function loadData(key) {
  const response = await fetch(`${DATA_FILE}?v=6100588a5d`).catch(() => null);
  if (!response?.ok) throw new Error('The data did not load. Check your connection and reload the page.');
  const bytes = new Uint8Array(await response.arrayBuffer());
  return openFeed(key, bytes, DATA_FILE).catch(() => {
    throw new Error('This link does not open the data. Open the newest private link again.');
  });
}

async function start() {
  try {
    const key = readKey();
    if (!key) throw new Error('This page is locked. Copy your full private link, paste it here, and this device stays unlocked.');
    state.data = await loadData(key);
  } catch (error) {
    askForLink(error.message);
    return;
  }
  state.trips = toTrips(state.data.trips);
  state.tips = toTips(state.data.tips);
  $('gate').hidden = true;
  $('app').hidden = false;
  state.range = bySalary(state.trips, state.tips).at(-1) ?? null;
  drawMethod();
  draw();
  $('find').addEventListener('input', () => drawTrips(chosenTrips()));
  $('sort').addEventListener('change', () => drawTrips(chosenTrips()));
  $('more').addEventListener('click', () => {
    state.shown = Infinity;
    drawTrips(chosenTrips());
    $('found').focus(); // the button that had the focus is gone
  });
  $('csv').addEventListener('click', downloadCsv);
  addEventListener('scroll', hideTip, { passive: true });
}

addEventListener('hashchange', () => location.reload());
start();
