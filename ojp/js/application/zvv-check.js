import {departureTiming} from '../domain/departure-board.js?v=20261211-reliability';
import {MINUTE_MS} from '../domain/forecast-policy.js?v=20261211-reliability';

const ENDPOINT = 'https://zvv.hafas.cloud/restproxy/departureBoard';
const ZVV_OPERATORS = new Set(['46', '78', '194', '196', '773', '838', '849', '882', '3849', '7248', '7251']);
const localTime = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Zurich', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

function needsCheck(station, departures, now) {
  if (!/^85\d{5}$/.test(station) || !departures.some(row => ZVV_OPERATORS.has(row.agency_id))) return false;
  return departures.some(row => {
    const {planned, departure, forecast} = departureTiming(row);
    const remaining = departure - now;
    return planned >= now - MINUTE_MS && remaining <= 15 * MINUTE_MS
      && (row.cancelled || row.deviation || row.unplanned || row.noBoarding
        || (remaining <= 3 * MINUTE_MS && !Number.isFinite(forecast)));
  });
}

function pairKey(id, minute) {
  return JSON.stringify([id, minute]);
}

function exactMatch(row, rows) {
  const {planned} = departureTiming(row);
  return row.trip?.id && Number.isFinite(planned) ? rows?.get(pairKey(row.trip.id, localTime.format(planned))) : null;
}

export function parseZvvBoard(data, station) {
  const rows = new Map();
  for (const item of data.Departure ?? []) {
    if (String(item.mainMastExtId ?? item.stopExtId ?? '') !== station || !item.date || !item.time) continue;
    const notes = item.Notes?.Note ?? [];
    const id = notes.find(note => note.type === 'I' && note.txtN?.startsWith('ch:1:sjyid:'))?.txtN;
    if (!id) continue;
    const key = pairKey(id, `${item.date} ${item.time.slice(0, 5)}`);
    if (rows.has(key)) {
      rows.set(key, null);
      continue;
    }
    rows.set(key, {
      cancelled: item.cancelled === true,
      confirmsDeparture: Boolean(item.rtTime),
      destination: item.direction,
      notices: notes.filter(note => note.type === 'R' && note.txtN).map(note => note.txtN),
    });
  }
  return rows;
}

async function fetchBoard(station, now, signal) {
  const [date, time] = localTime.format(now - 2 * MINUTE_MS).split(' ');
  const url = new URL(ENDPOINT);
  url.search = new URLSearchParams({
    format: 'json', accessId: 'OFPubique', type: 'DEP_STATION', duration: '33', id: station,
    date, time, maxJourneys: '100', baim: '1',
  });
  const response = await fetch(url, {signal, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer'});
  if (!response.ok) throw new Error(`ZVV HTTP ${response.status}`);
  const data = await response.json();
  if (!Array.isArray(data.Departure)) throw new Error('Ungültige ZVV-Abfahrtstafel');
  return parseZvvBoard(data, station);
}

export function createZvvCheck(readBoard = fetchBoard) {
  let lastRequest = -Infinity;
  let cached;
  return async function check(station, rows, now, signal) {
    const previous = cached?.station === station ? cached.rows : null;
    if (previous && now - cached.at < MINUTE_MS) return previous;
    const recheckCancellation = rows.some(row => departureTiming(row).planned >= now && exactMatch(row, previous)?.cancelled);
    if (signal?.aborted || now - lastRequest < MINUTE_MS
      || (!recheckCancellation && !needsCheck(station, rows, now))) return null;
    lastRequest = now;
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, {once: true});
    const timeout = setTimeout(abort, 4_000);
    try {
      const board = await readBoard(station, now, controller.signal);
      if (controller.signal.aborted) return null;
      cached = {station, at: now, rows: board};
      return board;
    } catch {
      return null;
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
    }
  };
}

export function applyZvvStatus(row, verification) {
  if (!verification) return row;
  const reported = exactMatch(row, verification);
  if (!reported) return row;
  const conflict = row.cancelled && !reported.cancelled && reported.confirmsDeparture;
  const notices = [...new Set([
    ...(row.notices ?? []),
    ...(reported.cancelled || conflict ? reported.notices.map(message => `ZVV: ${message}`) : []),
    ...(reported.cancelled && row.deviation && reported.destination && reported.destination !== row.to
      ? [`ZVV-Ziel: ${reported.destination}`] : []),
    ...(reported.cancelled && !row.cancelled && !reported.notices.length ? ['ZVV: Der Halt fällt aus.'] : []),
    ...(conflict ? ['OJP meldet einen Ausfall. Der ZVV führt die Fahrt mit Abfahrtsprognose.'] : []),
  ])];
  return {...row, cancelled: row.cancelled || reported.cancelled, statusConflict: row.statusConflict || conflict, notices};
}
