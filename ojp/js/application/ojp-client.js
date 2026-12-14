import {locationRequest, parseBoard, parseLocations, parseTripInfo, stopEventRequest, tripInfoRequest} from './ojp-xml.js?v=20261214-stations';
import {loadStationDirectory} from '../domain/station-names.js?v=20261214-stations';
import {mergeStopEvent, stopEventKey} from '../domain/stop-event.js?v=20261211-reliability';

const API = 'https://api.opentransportdata.swiss/ojp20';
const KEY_NAME = 'fahrplan-ojp-device-key';
const MINUTE_MS = 60_000;
const PAGE_SIZE = 150;
let rateLimitedUntil = 0;
let nextTripInfoAt = 0;
let operatorNames;

export function deviceOjpKey() {
  try { return localStorage.getItem(KEY_NAME) || ''; } catch { return ''; }
}

async function post(xml, key, signal) {
  if (!key) throw new Error('Gib unter Informationen deinen OJP-Schlüssel ein');
  if (Date.now() < rateLimitedUntil) throw new Error('OJP-Abfragelimit erreicht');
  const response = await fetch(API, {
    method: 'POST', headers: {Authorization: `Bearer ${key}`, 'Content-Type': 'application/xml; charset=UTF-8'},
    body: xml, signal, mode: 'cors', credentials: 'omit', redirect: 'error', cache: 'no-store',
    referrerPolicy: 'no-referrer',
  });
  if (response.status === 401 || response.status === 403) {
    throw new Error('OJP 2.0 akzeptiert den API-Schlüssel nicht');
  }
  if (response.status === 429) {
    const retryAfter = response.headers.get('Retry-After');
    rateLimitedUntil = Date.now() + (/^\d+$/.test(retryAfter || '') ? Number(retryAfter) * 1000 : 30_000);
    throw new Error('OJP-Abfragelimit erreicht');
  }
  if (!response.ok) throw new Error(`OJP 2.0 meldet einen Fehler (HTTP ${response.status})`);
  return response.text();
}

export async function saveOjpKey(key) {
  if (!/^[\x21-\x7e]{1,4096}$/.test(key)) throw new Error('Gib einen gültigen OJP-API-Schlüssel ein');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await post(locationRequest({query: '8503610'}, new Date()), key, controller.signal);
    if (!parseLocations(response).length) throw new Error('OJP 2.0 hat den Testabruf nicht bestätigt');
    try { localStorage.setItem(KEY_NAME, key); }
    catch { throw new Error('Der Schlüssel konnte im Browser nicht gespeichert werden'); }
  } finally {
    clearTimeout(timeout);
  }
}

export async function getOjpLocations(params, signal) {
  const payload = locationRequest(params, new Date());
  const [response, directory] = await Promise.all([post(payload, deviceOjpKey(), signal), loadStationDirectory()]);
  return parseLocations(response, directory);
}

export async function getOjpTripCalls(trip, signal) {
  const now = new Date();
  if (+now < nextTripInfoAt || signal?.aborted) return null;
  nextTripInfoAt = +now + MINUTE_MS;
  return parseTripInfo(await post(tripInfoRequest(trip, now), deviceOjpKey(), signal), trip);
}

function loadOperators() {
  operatorNames ??= fetch(new URL('../../data/national-line-color-evidence.json', import.meta.url))
    .then(response => response.json())
    .then(data => Object.assign({}, ...Object.values(data.years).map(year => year.operators)))
    .catch(() => ({}));
  return operatorNames;
}

async function boardEvents(id, from, to, type, now, key, signal, operators, directory) {
  const results = new Map();
  let start = from;
  for (;;) {
    const request = stopEventRequest(id, new Date(start), PAGE_SIZE, type, now);
    const {rows, count} = parseBoard(await post(request, key, signal), id, type, operators, directory);
    let latest = start;
    for (const row of rows) {
      const planned = Date.parse(row.stop.departure);
      if (!Number.isFinite(planned)) continue;
      latest = Math.max(latest, planned);
      if (planned <= to) {
        const event = stopEventKey(row);
        results.set(event, mergeStopEvent(results.get(event), row));
      }
    }
    if (count < PAGE_SIZE || latest >= to || latest <= start) return [...results.values()];
    // Repeat the boundary second so departures with the same scheduled time are retained.
    start = latest;
  }
}

export async function getOjpBoard(id, minutes, signal) {
  const key = deviceOjpKey();
  if (!key) throw new Error('Gib unter Informationen deinen OJP-Schlüssel ein');
  const now = new Date();
  const from = +now - 30 * MINUTE_MS;
  const to = +now + minutes * MINUTE_MS;
  const [operators, directory] = await Promise.all([loadOperators(), loadStationDirectory()]);
  const [departures, arrivals] = await Promise.all([
    boardEvents(id, from, to, 'departure', now, key, signal, operators, directory),
    boardEvents(id, from, to, 'arrival', now, key, signal, operators, directory).catch(() => null),
  ]);
  return {departures, arrivals};
}
