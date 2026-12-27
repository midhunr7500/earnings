// Reads screen recordings and screenshots of the Uber app in this browser: nothing of them is sent anywhere. The text reader is
// Tesseract (tess/, Apache-2.0), served by this site too. What the text means is worked out in recording.js.
import { cardsIn, dataFrom, weekIn } from './recording.js?v=1d77ad0f5a';

const SEEK_STEP = 1 / 6; // seconds between two looks at a recording
const MOVE = 0.25; // the part of the screen the list moves on before it is read again: every trip is read about four times
const NO_FIT = 9; // how different two pictures are (of 255) when neither is the other one moved
const NOTHING_NEW = 0.4;
const NEW_DETAIL = 14;
const [LOOK_WIDTH, LOOK_HEIGHT] = [48, 360];
const [BLOCK_WIDTH, BLOCK_HEIGHT] = [8, 10];
const PAGE_WIDTH = 1250; // px at which the reader does best, whatever the recording has
const BADGE_SIZE = 96;
const DIGIT_SIZE = 120;
// Parts of the screen, as [left, right, top, bottom]: the list right of its pictures, and all below the status bar.
const LIST = [0.25, 0.91, 0.165, 0.965];
const SCREEN = [0.02, 0.98, 0.075, 0.9];

const canvas = (width, height) => Object.assign(document.createElement('canvas'), { width, height }).getContext('2d', { willReadFrequently: true });
const look = canvas(LOOK_WIDTH, LOOK_HEIGHT);
const page = canvas(1, 1); // one for all pictures: a phone soon has no memory left for a new one each time
const badge = canvas(BADGE_SIZE, BADGE_SIZE);
const digit = canvas(DIGIT_SIZE, DIGIT_SIZE);

// ---- which pictures of a recording to read ----

const heard = (video, name) => new Promise((resolve, reject) => {
  const fail = () => reject(new Error('This phone cannot open that video.'));
  video.addEventListener(name, () => {
    video.removeEventListener('error', fail);
    resolve();
  }, { once: true });
  video.addEventListener('error', fail, { once: true });
});

async function goTo(video, time) {
  const arrived = heard(video, 'seeked');
  video.currentTime = time;
  await arrived;
}

function lookAt(source, width, height) {
  look.drawImage(source, width * 0.22, height * 0.07, width * 0.7, height * 0.81, 0, 0, LOOK_WIDTH, LOOK_HEIGHT);
  const { data } = look.getImageData(0, 0, LOOK_WIDTH, LOOK_HEIGHT);
  return Float32Array.from({ length: LOOK_WIDTH * LOOK_HEIGHT }, (_, index) => data[index * 4 + 1]);
}

/** The mean difference of two looks when [b] is taken to be [a] moved up by [shift] lines. */
function difference(a, b, shift) {
  let total = 0;
  let points = 0;
  for (let y = Math.max(0, -shift); y < Math.min(LOOK_HEIGHT, LOOK_HEIGHT - shift); y += 2) {
    for (let x = 0; x < LOOK_WIDTH; x += 2) total += Math.abs(a[(y + shift) * LOOK_WIDTH + x] - b[y * LOOK_WIDTH + x]);
    points += LOOK_WIDTH / 2;
  }
  return total / points;
}

function movement(a, b) {
  let best = { shift: 0, off: difference(a, b, 0) };
  for (let shift = -Math.floor(LOOK_HEIGHT * 0.8); shift < LOOK_HEIGHT * 0.8; shift += 1) {
    const off = difference(a, b, shift);
    if (off < best.off) best = { shift, off };
  }
  return { part: Math.abs(best.shift) / LOOK_HEIGHT, isLost: best.off >= NO_FIT };
}

/** Whether a small part of the picture is new, like another amount on a page that stands still. */
function hasNewDetail(a, b) {
  for (let top = 0; top < LOOK_HEIGHT; top += BLOCK_HEIGHT) {
    for (let left = 0; left < LOOK_WIDTH; left += BLOCK_WIDTH) {
      let total = 0;
      for (let y = top; y < top + BLOCK_HEIGHT; y += 1) for (let x = left; x < left + BLOCK_WIDTH; x += 1) total += Math.abs(a[y * LOOK_WIDTH + x] - b[y * LOOK_WIDTH + x]);
      if (total / (BLOCK_WIDTH * BLOCK_HEIGHT) > NEW_DETAIL) return true;
    }
  }
  return false;
}

/** Stops [video] at every picture worth reading, and gives { progress, isJump }: isJump when no part of the last one is left. */
async function* stops(video) {
  const lookNow = () => lookAt(video, video.videoWidth, video.videoHeight);
  let read = null; // the look of the last picture given out
  let before = null;
  let skipped = null;
  for (let time = 0.05; time < video.duration; time += SEEK_STEP) {
    await goTo(video, time);
    const now = lookNow();
    const isStill = before && difference(before, now, 0) < NOTHING_NEW && !hasNewDetail(before, now);
    before = now;
    const progress = time / video.duration;
    if (!read) {
      read = now;
      yield { progress, isJump: false };
    } else if (isStill) {
      if (skipped != null && hasNewDetail(read, now)) {
        [read, skipped] = [now, null];
        yield { progress, isJump: false };
      }
    } else {
      const { part, isLost } = movement(read, now);
      if (part < MOVE && !isLost) skipped = time;
      else {
        [read, skipped] = [now, null];
        yield { progress, isJump: isLost };
      }
    }
  }
  if (skipped == null) return;
  await goTo(video, skipped); // where the list came to its end
  yield { progress: 1, isJump: false };
}

// ---- reading one picture ----

/** Draws [part] of the picture black on white, whatever the phone's colours are, and gives the scale it was drawn at. */
function drawClean(source, width, height, [left, right, top, bottom]) {
  const scale = PAGE_WIDTH / width;
  const [w, h] = [Math.round((right - left) * PAGE_WIDTH), Math.round((bottom - top) * height * scale)];
  if (page.canvas.width !== w || page.canvas.height !== h) Object.assign(page.canvas, { width: w, height: h });
  page.imageSmoothingQuality = 'high';
  page.drawImage(source, left * width, top * height, (right - left) * width, (bottom - top) * height, 0, 0, w, h);
  const image = page.getImageData(0, 0, w, h);
  const { data } = image;
  const shades = new Uint32Array(256);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = (data[i] * 3 + data[i + 1] * 6 + data[i + 2]) / 10;
    shades[data[i]] += 1;
  }
  const points = w * h;
  const shadeAt = (share, order) => {
    let sum = 0;
    return order.find((shade) => (sum += shades[shade]) > points * share);
  };
  const upwards = Array.from({ length: 256 }, (_, shade) => shade);
  const paper = shadeAt(0.5, upwards);
  const ink = shadeAt(0.004, paper < 128 ? upwards.toReversed() : upwards);
  for (let i = 0; i < data.length; i += 4) data[i] = data[i + 1] = data[i + 2] = 255 * (1 - Math.max(0, Math.min(1, (data[i] - paper) / (ink - paper || 1))));
  page.putImageData(image, 0, 0);
  return scale;
}

async function linesOf(worker, source) {
  const { data } = await worker.recognize(source, {}, { blocks: true });
  return (data.blocks ?? []).flatMap(({ paragraphs }) => paragraphs.flatMap(({ lines }) => lines))
    .map(({ text, bbox }) => ({ text: text.trim(), middle: (bbox.y0 + bbox.y1) / 2 })).filter(({ text }) => text);
}

/** The number in the badge at the corner of a trip's picture, next to the line with its time; 1 without a badge, null when unread. */
async function ordersAt(worker, source, width, y) {
  const side = Math.round(0.075 * width);
  badge.drawImage(source, 0.176 * width, y - side * 0.62, side, side, 0, 0, BADGE_SIZE, BADGE_SIZE);
  const { data } = badge.getImageData(75, 0, 1, BADGE_SIZE); // a line right of the picture, where only a badge reaches
  const bright = Array.from({ length: BADGE_SIZE }, (_, row) => row).filter((row) => data[row * 4] + data[row * 4 + 1] + data[row * 4 + 2] > 360);
  if (bright.length < 18) return 1;
  if (bright.length > 60) return null; // a light screen: no way to tell the badge from the page
  const middle = (bright[0] + bright.at(-1)) / 2;
  digit.fillStyle = '#fff';
  digit.fillRect(0, 0, DIGIT_SIZE, DIGIT_SIZE);
  digit.drawImage(badge.canvas, 38, middle - 15, 27, 30, 20, 16, 80, 88);
  const image = digit.getImageData(0, 0, DIGIT_SIZE, DIGIT_SIZE);
  for (let i = 0; i < image.data.length; i += 4) image.data[i] = image.data[i + 1] = image.data[i + 2] = Math.max(0, Math.min(255, (image.data[i + 1] - 60) * 2.6));
  digit.putImageData(image, 0, 0);
  const { data: { text } } = await worker.recognize(digit.canvas);
  return Number(text.trim()) || null;
}

/** Without a badge that can be read, a batch still shows by its places: "A, B" is two orders at least. */
const ordersByName = (name) => (name ? name.split(', ').length : 1);

async function readPicture({ text, digits }, source, width, height, wasTips) {
  const readList = async () => {
    const scale = drawClean(source, width, height, LIST);
    const lines = await linesOf(text, page.canvas);
    const cards = [];
    for (const { line, ...card } of cardsIn(lines)) {
      const orders = await ordersAt(digits, source, width, LIST[2] * height + lines[line].middle / scale);
      cards.push({ ...card, orders: orders ?? ordersByName(card.name) });
    }
    return { cards, week: null };
  };
  const readTips = async () => {
    drawClean(source, width, height, SCREEN);
    return { cards: [], week: weekIn(await linesOf(text, page.canvas)) };
  };
  const [first, second] = wasTips ? [readTips, readList] : [readList, readTips];
  const result = await first();
  return result.cards.length || result.week ? result : second();
}

// ---- all files ----

async function startReader() {
  const { default: Tesseract } = await import('./tess/tesseract.esm.min.js');
  const at = (path) => new URL(`tess/${path}`, import.meta.url).href;
  const start = async (parameters) => {
    const worker = await Tesseract.createWorker('deu', 1, { workerPath: at('worker.min.js'), corePath: at('').slice(0, -1), langPath: at('').slice(0, -1), workerBlobURL: false, cacheMethod: 'none' });
    await worker.setParameters(parameters);
    return worker;
  };
  const text = await start({ tessedit_pageseg_mode: '6', preserve_interword_spaces: '1' });
  return { text, digits: await start({ tessedit_pageseg_mode: '10', tessedit_char_whitelist: '0123456789' }) };
}

async function* picturesOf(file) {
  const url = URL.createObjectURL(file);
  try {
    if (file.type.startsWith('image/')) {
      const image = Object.assign(new Image(), { src: url });
      await image.decode().catch(() => { throw new Error('This phone cannot open that picture.'); });
      yield { source: image, width: image.naturalWidth, height: image.naturalHeight, progress: 1, isJump: false };
      return;
    }
    const video = Object.assign(document.createElement('video'), { muted: true, playsInline: true, preload: 'auto', src: url });
    await heard(video, 'loadeddata');
    for await (const stop of stops(video)) yield { source: video, width: video.videoWidth, height: video.videoHeight, ...stop };
    video.removeAttribute('src');
    video.load();
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Trips and tips in [files], as dataFrom() gives them. onProgress gets the part done (0 to 1) and the trips seen so far.
 * jumps counts the places where the list moved by more than a screen between two looks, so that trips may be missing.
 */
export async function readFiles(files, { today, onProgress, signal }) {
  const workers = await startReader();
  const [frames, weeks, seen] = [[], [], new Set()];
  let jumps = 0;
  try {
    for (const [index, file] of files.entries()) {
      let last = null;
      for await (const { source, width, height, progress, isJump } of picturesOf(file)) {
        signal?.throwIfAborted();
        const { cards, week } = await readPicture(workers, source, width, height, Boolean(last?.week));
        if (isJump && cards.length && last?.cards.length) jumps += 1;
        last = { cards, week };
        if (cards.length) frames.push(cards);
        if (week) weeks.push(week);
        cards.forEach(({ when }) => seen.add(when));
        onProgress?.((index + progress) / files.length, seen.size);
      }
    }
  } finally {
    await Promise.all(Object.values(workers).map((worker) => worker.terminate()));
  }
  return { ...dataFrom({ frames, weeks }, today), jumps };
}
