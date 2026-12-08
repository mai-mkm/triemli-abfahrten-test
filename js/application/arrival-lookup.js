import { arrivalForecast, arrivalForecastExpiry, departureKey, departureTiming, throughArrivalRows, tripDepartureCall } from '../domain/departure-board.js?v=20261208-3';
import { assignTerminalArrivals, lineKey, terminalArrivals } from '../domain/terminal-arrivals.js?v=20261208-3';

const MINUTE_MS = 60000;
const LOOKBACK_MS = 30 * MINUTE_MS;
const CACHE_MS = 30000;
const FORECAST_HOLD_MS = 2 * CACHE_MS;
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

async function stationboard(stationId, signal, type, from) {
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

function rememberArrival(cache, key, arrival, seenAt) {
  const previous = cache.get(key);
  if (Number.isFinite(arrival) && (!previous || previous.seenAt <= seenAt)) {
    cache.set(key, { arrival, seenAt, expiresAt: arrivalForecastExpiry(arrival, seenAt) });
  }
}

function expireArrivals(cache, now) {
  for (const [key, forecast] of cache) {
    if (now >= forecast.expiresAt) cache.delete(key);
  }
}

export function createArrivalLookup() {
  const calls = new Map();
  const assignments = new Map();
  const throughLinks = new Map();
  const throughForecasts = new Map();
  const terminalForecasts = new Map();
  let pastDepartures = { checkedAt: -Infinity, rows: [] };
  let arrivalBoard = { checkedAt: -Infinity, rows: [] };

  return async function lookup(stationId, previous, horizon, signal) {
    const now = Date.now();
    const since = Math.floor((now - LOOKBACK_MS) / MINUTE_MS) * MINUTE_MS;
    const to = now + horizon * MINUTE_MS;
    // Refresh the arrival board in the same request cycle as the live departure board.
    const [current, history, arrivals] = await Promise.all([
      stationboard(stationId, signal),
      now - pastDepartures.checkedAt >= CACHE_MS
        ? boardWindow(stationId, signal, undefined, since, now).catch(() => null) : null,
      now - arrivalBoard.checkedAt >= CACHE_MS
        ? boardWindow(stationId, signal, 'arrival', since, to).catch(() => null) : null,
    ]);
    if (history) pastDepartures = { checkedAt: now, rows: history };
    if (arrivals) arrivalBoard = { checkedAt: now, rows: arrivals };

    const currentByKey = new Map(current.map(row => [departureKey(row), row]));
    const byDeparture = new Map(
      [...pastDepartures.rows, ...previous, ...current].map(row => [departureKey(row), row]),
    );
    const previousKeys = new Set(previous.map(departureKey));
    for (const row of pastDepartures.rows) {
      if (!row.cancelled) continue;
      const key = departureKey(row);
      if (currentByKey.has(key)) continue;
      byDeparture.set(key, row);
      if (previousKeys.has(key)) currentByKey.set(key, row);
    }
    const departures = [...byDeparture.values()].filter(row => {
      const { planned, departure } = departureTiming(row);
      return planned >= since && (planned <= to || departure <= to);
    });

    const endings = terminalArrivals(arrivalBoard.rows, stationId);
    const firstEnd = new Map();
    for (const { key, line, planned, arrival, realtime, cancelled } of endings.values()) {
      if (cancelled) {
        terminalForecasts.delete(key);
      } else if (planned >= since) {
        if (realtime) rememberArrival(terminalForecasts, key, arrival, arrivalBoard.checkedAt);
        firstEnd.set(line, Math.min(firstEnd.get(line) ?? Infinity, planned));
      }
    }
    expireArrivals(terminalForecasts, now);

    const matchingArrivals = throughArrivalRows(departures, arrivalBoard.rows, stationId);
    const arrivalsByKey = new Map(arrivalBoard.rows.map(row => [departureKey(row), row]));
    const blockedArrivals = new Set();
    const tasks = [];
    for (const [key, call] of calls) {
      if (call.planned < since) calls.delete(key);
    }
    for (const [key, link] of throughLinks) {
      if (link.planned < since) throughLinks.delete(key);
    }
    const verified = new Map(calls);
    for (const row of departures) {
      const { planned, departure, cancelled } = departureTiming(row);
      const key = departureKey(row);
      if (cancelled) {
        throughForecasts.delete(key);
        continue;
      }

      const call = calls.get(key);
      const match = call?.startsHere ? null : matchingArrivals.get(key);
      if (match) throughLinks.set(key, { arrivalKey: departureKey(match), planned });
      const link = throughLinks.get(key);
      if (link) {
        verified.set(key, { startsHere: false });
        const arrival = arrivalsByKey.get(link.arrivalKey);
        if (arrival) link.cancelled = arrival.cancelled === true;
      }
      if (link?.cancelled) {
        throughForecasts.delete(key);
        blockedArrivals.add(key);
        continue;
      }

      let fromArrivalBoard = NaN;
      if (match && now - arrivalBoard.checkedAt < FORECAST_HOLD_MS) {
        const event = departureTiming(match);
        // An arrival-board row describes arrival in its departure and delay fields.
        if (Number.isFinite(event.forecast) || Number.isFinite(event.delay)) {
          fromArrivalBoard = event.departure;
          rememberArrival(throughForecasts, key, fromArrivalBoard, arrivalBoard.checkedAt);
        }
      }
      const ownArrival = arrivalForecast(row.stop);
      if (currentByKey.has(key)) rememberArrival(throughForecasts, key, ownArrival, now);
      if (!row.trip?.id || Number.isFinite(ownArrival)) continue;

      const near = now <= departure && departure <= now + 5 * MINUTE_MS;
      const hasEnd = (firstEnd.get(lineKey(row)) ?? Infinity) <= planned;
      if ((near && !(fromArrivalBoard <= departure) && !call?.startsHere
        && now - (call?.checkedAt ?? -Infinity) >= CACHE_MS) || (hasEnd && !verified.has(key))) {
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
          const entry = { startsHere: call.startsHere, planned, checkedAt: now };
          calls.set(key, entry);
          verified.set(key, entry);
          if (call.startsHere) {
            throughLinks.delete(key);
            throughForecasts.delete(key);
          }
          rememberArrival(throughForecasts, key, call.arrival, now);
        } catch {
          // The countdown can use the last usable arrival or the departure alone.
        }
      }
    }));

    const haveRecentHistory = now - pastDepartures.checkedAt < FORECAST_HOLD_MS
      && now - arrivalBoard.checkedAt < FORECAST_HOLD_MS;
    assignTerminalArrivals(departures, endings, verified, assignments, since, haveRecentHistory);
    expireArrivals(throughForecasts, now);
    const forecasts = new Map(throughForecasts);
    for (const [key, arrival] of assignments) {
      forecasts.set(key, { arrival: arrival.planned, ...terminalForecasts.get(arrival.key), plannedArrival: arrival.planned });
    }
    for (const key of blockedArrivals) forecasts.set(key, { cancelled: true });
    return { departures: [...currentByKey.values()], forecasts };
  };
}
