// The drawings of the earnings page. Each takes the element it fills, and draws again when that element changes its width.
import { sunset } from './stats.js?v=1d77ad0f5a';

const SVG = 'http://www.w3.org/2000/svg';
const NOON = 12;
const MIDNIGHT = 24;
const REACH = 28; // px around a dot that still means the dot

function s(tag, attributes = {}, ...children) {
  const node = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  node.append(...children);
  return node;
}

const frame = (host, width, height) => {
  const svg = s('svg', { width, height, viewBox: `0 0 ${width} ${height}`, 'aria-hidden': 'true' });
  host.replaceChildren(svg);
  // A chart left empty must not answer with the values it had before.
  for (const name of ['onpointermove', 'onpointerdown', 'onpointerleave', 'onblur', 'onkeydown']) host[name] = null;
  return svg;
};

const redraws = new WeakMap();
const resized = new ResizeObserver((entries) => entries.forEach(({ target }) => redraws.get(target)?.()));
/** Draws now, and again whenever the width of [host] changes. */
function keepDrawn(host, draw) {
  let width = 0;
  redraws.set(host, () => {
    if (host.clientWidth === width) return;
    width = host.clientWidth;
    if (width) draw(width);
  });
  redraws.get(host)();
  resized.observe(host);
}

/** Pointer, touch and arrow keys choose one of the marks; [show] gets its index and place, or null when none is chosen. */
function choosable(host, { count, nearest, placeOf, show }) {
  let chosen = null;
  const choose = (index) => {
    chosen = index;
    show(index, index == null ? null : placeOf(index));
  };
  const at = (event) => {
    const box = host.getBoundingClientRect();
    choose(nearest(event.clientX - box.left, event.clientY - box.top));
  };
  host.onpointermove = at;
  host.onpointerdown = at;
  host.onpointerleave = (event) => event.pointerType === 'mouse' && choose(null);
  host.onblur = () => choose(null);
  host.onkeydown = (event) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (event.key === 'Escape') choose(null);
    if (!step || !count) return;
    event.preventDefault();
    choose(chosen == null ? (step > 0 ? 0 : count - 1) : Math.min(count - 1, Math.max(0, chosen + step)));
  };
}

/** All trips: the date from left to right, the time from noon (or the first trip, if earlier) down to midnight, night below the sunset line. */
export function drawNight(host, { trips, days, isChosen, monthLabel, onShow }) {
  keepDrawn(host, (width) => {
    const isSmall = width < 600;
    const height = isSmall ? 300 : 400;
    const [left, right, top, bottom] = [isSmall ? 34 : 48, 12, 30, 12];
    const step = (width - left - right) / days.length;
    const start = Math.min(NOON, ...trips.map(({ hour }) => Math.floor(hour / 3) * 3));
    const x = (date) => left + (days.indexOf(date) + 0.5) * step;
    const y = (hour) => top + ((hour - start) / (MIDNIGHT - start)) * (height - top - bottom);
    const biggest = Math.max(...trips.map(({ cents }) => cents));
    const radius = ({ cents }) => (isSmall ? 1.8 : 2.6) + (isSmall ? 5 : 8.4) * (cents / biggest);
    const svg = frame(host, width, height);

    const line = days.map((date, i) => `${left + (i + 0.5) * step},${y(sunset(date)).toFixed(1)}`);
    const [first, last] = [y(sunset(days[0])), y(sunset(days.at(-1)))];
    svg.append(s('path', { class: 'dark', d: `M0,${first}L${line.join('L')}L${width},${last}V${height}H0Z` }));
    for (let hour = start; hour <= MIDNIGHT; hour += 3) {
      svg.append(s('line', { class: 'hour', x1: left, x2: width - right, y1: y(hour), y2: y(hour) }), s('text', { class: 'on-night', x: 8, y: y(hour) + 4 }, `${hour}:00`.slice(0, isSmall ? 2 : 5)));
    }
    days.forEach((date, i) => {
      if (i && !date.endsWith('-01')) return;
      svg.append(s('text', { class: 'on-night month', x: left + i * step, y: 18 }, monthLabel(date)));
    });
    const dots = trips.map((trip) => ({ trip, x: x(trip.date), y: y(trip.hour), r: radius(trip) }));
    const nodes = dots.map(({ trip, ...dot }) => s('circle', { class: isChosen(trip) ? 'dot' : 'dot off', cx: dot.x, cy: dot.y, r: dot.r }));
    svg.append(...nodes);
    const ring = s('circle', { class: 'ring', r: 0 });
    svg.append(ring);

    choosable(host, {
      count: dots.length,
      nearest(px, py) {
        const distances = dots.map((dot) => Math.hypot(dot.x - px, dot.y - py) - dot.r);
        const best = distances.indexOf(Math.min(...distances));
        return distances[best] <= REACH ? best : null;
      },
      placeOf: (index) => dots[index],
      show(index, place) {
        ring.setAttribute('r', place ? place.r + 4 : 0);
        if (place) {
          ring.setAttribute('cx', place.x);
          ring.setAttribute('cy', place.y);
        }
        onShow(index == null ? null : trips[index], place);
      },
    });
  });
}

function niceStep(max) {
  const rough = max / 3;
  const power = 10 ** Math.floor(Math.log10(rough));
  return [1, 2, 2.5, 5, 10].map((factor) => factor * power).find((candidate) => candidate >= rough);
}

/** Columns, or with [isLine] a line over a wash, one per item: { value, label? }. Values in euros. */
export function drawSeries(host, { items, isLine = false, onShow }) {
  keepDrawn(host, (width) => {
    const [height, left, right, top, bottom] = [240, 46, 8, 14, 26];
    const svg = frame(host, width, height);
    const max = Math.max(...items.map(({ value }) => value));
    if (!(max > 0)) return;
    const tick = niceStep(max);
    const ceiling = Math.ceil(max / tick) * tick;
    const slot = (width - left - right) / items.length;
    const x = (index) => left + (index + 0.5) * slot;
    const y = (value) => top + (1 - value / ceiling) * (height - top - bottom);
    for (let value = 0; value <= ceiling; value += tick) {
      svg.append(s('line', { class: 'grid', x1: left, x2: width - right, y1: y(value), y2: y(value) }), s('text', { class: 'tick end', x: left - 8, y: y(value) + 4 }, `€${value.toLocaleString('en-GB')}`));
    }
    items.forEach(({ label }, index) => label && svg.append(s('text', { class: slot > 26 ? 'tick mid' : 'tick', x: slot > 26 ? x(index) : x(index) - slot / 2, y: height - 6 }, label)));

    const bar = Math.max(2, Math.min(24, slot - 2));
    let marks = [];
    if (isLine) {
      const points = items.map(({ value }, index) => `${x(index).toFixed(1)},${y(value).toFixed(1)}`).join('L');
      svg.append(s('path', { class: 'wash', d: `M${x(0)},${y(0)}L${points}L${x(items.length - 1)},${y(0)}Z` }), s('path', { class: 'line', d: `M${points}` }));
    } else {
      marks = items.map(({ value }, index) => {
        const r = Math.min(4, bar / 2, y(0) - y(value));
        const [a, b] = [x(index) - bar / 2, x(index) + bar / 2];
        return s('path', { class: 'column', d: value ? `M${a},${y(0)}V${y(value) + r}Q${a},${y(value)} ${a + r},${y(value)}H${b - r}Q${b},${y(value)} ${b},${y(value) + r}V${y(0)}Z` : '' });
      });
      svg.append(...marks);
    }
    const cursor = s('line', { class: 'cursor', y1: top, y2: y(0), visibility: 'hidden' });
    const end = s('circle', { class: 'marker', r: 5, visibility: 'hidden' });
    svg.append(cursor, end);

    choosable(host, {
      count: items.length,
      nearest: (px) => Math.min(items.length - 1, Math.max(0, Math.floor((px - left) / slot))),
      placeOf: (index) => ({ x: x(index), y: y(items[index].value), r: 4 }),
      show(index, place) {
        marks.forEach((mark, i) => mark.classList.toggle('off', index != null && i !== index));
        for (const node of [cursor, end]) node.setAttribute('visibility', isLine && place ? 'visible' : 'hidden');
        if (place) {
          for (const name of ['x1', 'x2']) cursor.setAttribute(name, place.x);
          end.setAttribute('cx', place.x);
          end.setAttribute('cy', place.y);
        }
        onShow(index, place);
      },
    });
  });
}
