import {arrivalForecast, arrivalForecastExpiry, departureKey, departureTiming} from '../domain/departure-board.js?v=20261208-3';
import {assignTerminalArrivals, terminalArrivals} from '../domain/terminal-arrivals.js?v=20261208-3';
import {getOjpBoard} from './ojp-client.js?v=20261209-colors';

const MINUTE_MS = 60_000;
const LOOKBACK_MS = 30 * MINUTE_MS;
const FORECAST_HOLD_MS = MINUTE_MS;

function callKey({trip, callOrder}) {
  return trip?.id && trip.date && callOrder ? JSON.stringify([trip.id, trip.date, callOrder]) : null;
}

function rememberArrival(cache, key, arrival, seenAt) {
  if (Number.isFinite(arrival)) {
    cache.set(key, {arrival, expiresAt: arrivalForecastExpiry(arrival, seenAt)});
  }
}

function expireArrivals(cache, now) {
  for (const [key, forecast] of cache) {
    if (now >= forecast.expiresAt) cache.delete(key);
  }
}

export function createArrivalLookup(readBoard = getOjpBoard) {
  const assignments = new Map();
  const throughForecasts = new Map();
  const terminalForecasts = new Map();
  const cancelledArrivals = new Map();
  let lastArrivalBoard = [];
  let arrivalBoardSeenAt = -Infinity;

  return async function lookup(stationId, previous, horizon, signal) {
    const {departures, arrivals} = await readBoard(stationId, horizon, signal);
    const now = Date.now();
    const since = now - LOOKBACK_MS;
    const to = now + horizon * MINUTE_MS;
    const current = new Map(departures.map(row => [departureKey(row), row]));
    const history = new Map([...previous, ...departures].map(row => [departureKey(row), row]));
    if (Array.isArray(arrivals)) {
      lastArrivalBoard = arrivals;
      arrivalBoardSeenAt = now;
    }
    const haveRecentHistory = now - arrivalBoardSeenAt < FORECAST_HOLD_MS;
    const arrivalBoard = haveRecentHistory ? lastArrivalBoard : [];
    const knownArrivals = new Map(arrivalBoard.map(row => [callKey(row), row]).filter(([key]) => key !== null));
    for (const [key, planned] of cancelledArrivals) {
      if (planned < since) cancelledArrivals.delete(key);
    }
    const endings = terminalArrivals(arrivalBoard, stationId);
    for (const {key, planned, arrival, realtime, cancelled} of endings.values()) {
      if (cancelled) terminalForecasts.delete(key);
      else if (Array.isArray(arrivals) && planned >= since && realtime) rememberArrival(terminalForecasts, key, arrival, now);
    }
    expireArrivals(terminalForecasts, now);

    const verified = new Map();
    const blocked = new Set();
    const recentDepartures = [];
    for (const [key, row] of history) {
      const {planned, departure, cancelled} = departureTiming(row);
      if (planned < since || (planned > to && departure > to)) continue;
      verified.set(key, {startsHere: row.startsHere});
      recentDepartures.push(row);
      if (cancelled) {
        throughForecasts.delete(key);
        continue;
      }
      const match = row.startsHere ? undefined : knownArrivals.get(callKey(row));
      if (match?.cancelled) cancelledArrivals.set(key, planned);
      else if (match) cancelledArrivals.delete(key);
      if (cancelledArrivals.has(key)) {
        throughForecasts.delete(key);
        blocked.add(key);
        continue;
      }
      if (!match || match.endsHere) continue;
      const target = current.get(key);
      if (target && Array.isArray(arrivals)) {
        target.stop.arrival = match.stop.departure;
        target.stop.prognosis.arrival = match.stop.prognosis.departure;
        rememberArrival(throughForecasts, key, arrivalForecast(target.stop), now);
      }
    }

    assignTerminalArrivals(recentDepartures, endings, verified, assignments, since, haveRecentHistory);
    expireArrivals(throughForecasts, now);
    const forecasts = new Map(throughForecasts);
    for (const [key, arrival] of assignments) {
      forecasts.set(key, {arrival: arrival.planned, ...terminalForecasts.get(arrival.key), plannedArrival: arrival.planned});
    }
    for (const key of blocked) forecasts.set(key, {cancelled: true});
    return {departures: [...current.values()], forecasts};
  };
}
