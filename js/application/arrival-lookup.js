import { arrivalForecast, departureKey, departureTiming, tripDepartureCall } from '../domain/departure-board.js?v=20261208-2';
import { assignTerminalArrivals, lineKey, terminalArrivals } from '../domain/terminal-arrivals.js';

const MINUTE_MS = 60000;
const LOOKBACK_MS = 30 * MINUTE_MS;
const CACHE_MS = 30000;
const BOARD_LIMIT = 100;
const API = 'https://transport.opendata.ch/v1/';
const stationTime = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Zurich', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

async function get(path, params, signal) {
  const url = new URL(path, API);
  url.search = new URLSearchParams(params);
  const response = await fetch(url, { signal, cache: 'no-store' });
  if (!response.ok) throw Error('HTTP ' + response.status);
  return response.json();
}

export async function stationboard(stationId, signal, type, from) {
  const params = { id: stationId, limit: BOARD_LIMIT, showCancelled: 1 };
  if (type) params.type = type;
  if (from != null) params.datetime = stationTime.format(from);
  const data = await get('stationboard', params, signal);
  if (!Array.isArray(data.stationboard)) throw Error('Keine Abfahrtsliste erhalten');
  return data.stationboard;
}

async function boardWindow(stationId, signal, type, from, to) {
  const rows = new Map();
  while (from <= to) {
    const page = await stationboard(stationId, signal, type, from);
    let last = -Infinity;
    for (const row of page) {
      const { planned } = departureTiming(row);
      if (!Number.isFinite(planned)) continue;
      last = Math.max(last, planned);
      if (planned <= to) rows.set(departureKey(row), row);
    }
    if (page.length < BOARD_LIMIT || last < from) break;
    from = (Math.floor(last / MINUTE_MS) + 1) * MINUTE_MS;
  }
  return [...rows.values()];
}

export function createArrivalLookup() {
  const calls = new Map();
  const assignments = new Map();
  let history = { checkedAt: -Infinity, departures: [], arrivals: [] };

  return async function lookup(stationId, current, previous, horizon, signal) {
    const now = Date.now();
    const since = Math.floor((now - LOOKBACK_MS) / MINUTE_MS) * MINUTE_MS;
    const to = now + horizon * MINUTE_MS;
    if (now - history.checkedAt >= CACHE_MS) {
      const [departures, arrivals] = await Promise.allSettled([
        boardWindow(stationId, signal, undefined, since, now),
        boardWindow(stationId, signal, 'arrival', since, to),
      ]);
      if (departures.status === 'fulfilled' && arrivals.status === 'fulfilled') {
        history = { checkedAt: now, departures: departures.value, arrivals: arrivals.value };
      }
    }

    const departures = [...new Map(
      [...history.departures, ...previous, ...current].map(row => [departureKey(row), row]),
    ).values()].filter(row => {
      const { planned, departure } = departureTiming(row);
      return planned >= since && (planned <= to || departure <= to);
    });
    const endings = terminalArrivals(history.arrivals, stationId);
    const firstEnd = new Map();
    for (const { line, planned, cancelled } of endings.values()) {
      if (cancelled || planned < since) continue;
      firstEnd.set(line, Math.min(firstEnd.get(line) ?? Infinity, planned));
    }
    const firstThroughArrival = new Map();
    for (const row of history.arrivals) {
      if (row.cancelled || !row.trip?.id || !(row.passList?.length > 1)) continue;
      const trip = JSON.stringify([row.trip.id, row.trip.date]);
      const { planned } = departureTiming(row);
      firstThroughArrival.set(trip, Math.min(firstThroughArrival.get(trip) ?? Infinity, planned));
    }
    const tasks = [];
    for (const [key, call] of calls) {
      if (call.planned < since) calls.delete(key);
    }
    const verified = new Map(calls);
    for (const row of departures) {
      const { planned, departure, cancelled } = departureTiming(row);
      if (cancelled || !row.trip?.id || Number.isFinite(arrivalForecast(row.stop))) continue;

      const key = departureKey(row);
      const call = calls.get(key);
      const near = now <= departure && departure <= now + 5 * MINUTE_MS;
      const hasEnd = (firstEnd.get(lineKey(row)) ?? Infinity) <= planned;
      const trip = JSON.stringify([row.trip.id, row.trip.date]);
      if (!call && (firstThroughArrival.get(trip) ?? Infinity) <= planned) {
        verified.set(key, { startsHere: false });
      }
      if ((near && (!call || !call.startsHere && now - call.checkedAt >= CACHE_MS))
        || (hasEnd && !verified.has(key))) {
        tasks.push({ row, key, planned, near });
      }
    }

    // Prioritise the live board while bounding the number of simultaneous trip lookups.
    tasks.sort((a, b) => Number(b.near) - Number(a.near) || a.planned - b.planned);
    let index = 0;
    await Promise.all(Array.from({ length: Math.min(6, tasks.length) }, async () => {
      while (index < tasks.length && !signal.aborted) {
        const { row, key, planned } = tasks[index++];
        const params = { id: row.trip.id };
        if (row.trip.date) params.date = row.trip.date;
        try {
          const data = await get('trip', params, signal);
          const call = tripDepartureCall(data.trips, row, stationId);
          if (!call || signal.aborted) continue;
          const arrival = Number.isFinite(call.arrival) ? call.arrival : calls.get(key)?.arrival;
          const entry = { ...call, arrival, planned, checkedAt: now };
          calls.set(key, entry);
          verified.set(key, entry);
        } catch {
          // The countdown can use the last usable arrival or the departure alone.
        }
      }
    }));

    assignTerminalArrivals(departures, endings, verified, assignments, since);
    const forecasts = new Map(calls);
    for (const [key, arrival] of assignments) {
      if (!arrival.cancelled) forecasts.set(key, { arrival: arrival.arrival });
    }
    return forecasts;
  };
}
