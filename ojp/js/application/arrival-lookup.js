import {arrivalForecastExpiry, departureKey, departureTiming} from '../domain/departure-board.js?v=20261211-reliability';
import {arrivalFromTrip, MINUTE_MS} from '../domain/forecast-policy.js?v=20261211-reliability';
import {mergeStopEvent, stopEventKey} from '../domain/stop-event.js?v=20261211-reliability';
import {assignTerminalArrivals, terminalArrivals} from '../domain/terminal-arrivals.js?v=20261211-reliability';
import {getOjpBoard, getOjpTripCalls} from './ojp-client.js?v=20261214-triemliplatz';
import {applyZvvStatus, createZvvCheck} from './zvv-check.js?v=20261211-reliability';

const LOOKBACK_MS = 30 * MINUTE_MS;
const FORECAST_HOLD_MS = MINUTE_MS;
const verifyZvv = createZvvCheck();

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

function byDeparture(rows) {
  const unique = new Map();
  for (const row of rows) {
    const key = departureKey(row);
    unique.set(key, mergeStopEvent(unique.get(key), row));
  }
  return unique;
}

export function createArrivalLookup(readBoard = getOjpBoard, {checkZvv = verifyZvv, readTrip = getOjpTripCalls} = {}) {
  const assignments = new Map();
  const throughForecasts = new Map();
  const terminalForecasts = new Map();
  const cancelledArrivals = new Map();
  const checkedTrips = new Map();
  let nextDetailAt = 0;
  let pendingDetail = null;
  let arrivalBoardSeenAt = -Infinity;
  let lastArrivalBoard = [];

  function requestPreviousStop(row, stationId, now) {
    nextDetailAt = now + MINUTE_MS;
    const key = departureKey(row);
    pendingDetail = key;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 6_000);
    void readTrip(row.trip, controller.signal).then(calls => {
      if (calls == null || controller.signal.aborted) return;
      checkedTrips.set(key, departureTiming(row).planned);
      if (cancelledArrivals.has(key)) return;
      const forecast = arrivalFromTrip(calls, row, stationId);
      const departure = departureTiming(row).departure;
      if (!throughForecasts.has(key) && forecast <= departure) rememberArrival(throughForecasts, key, forecast, Date.now());
    }).catch(() => {}).finally(() => {
      clearTimeout(timeout);
      if (pendingDetail === key) pendingDetail = null;
    });
  }

  return async function lookup(stationId, previous, horizon, signal) {
    const {departures, arrivals} = await readBoard(stationId, horizon, signal);
    const verification = await checkZvv(stationId, departures, Date.now(), signal);
    const now = Date.now();
    const since = now - LOOKBACK_MS;
    const to = now + horizon * MINUTE_MS;
    const current = byDeparture(departures.map(row => applyZvvStatus(row, verification)));
    const history = new Map([...previous.map(row => [departureKey(row), row]), ...current]);
    const arrivalsAvailable = Array.isArray(arrivals);
    if (arrivalsAvailable) {
      lastArrivalBoard = arrivals;
      arrivalBoardSeenAt = now;
    }
    const haveRecentHistory = now - arrivalBoardSeenAt < FORECAST_HOLD_MS;
    const arrivalBoard = haveRecentHistory ? lastArrivalBoard : [];
    const knownArrivals = new Map();
    for (const row of arrivalBoard) {
      const key = stopEventKey(row);
      if (key) knownArrivals.set(key, mergeStopEvent(knownArrivals.get(key), row));
    }
    for (const cache of [cancelledArrivals, checkedTrips]) {
      for (const [key, planned] of cache) {
        if (planned < since) cache.delete(key);
      }
    }
    expireArrivals(throughForecasts, now);
    const endings = terminalArrivals(arrivalBoard, stationId);
    for (const {key, planned, arrival, realtime, cancelled} of endings.values()) {
      if (cancelled) terminalForecasts.delete(key);
      else if (arrivalsAvailable && planned >= since && realtime) rememberArrival(terminalForecasts, key, arrival, now);
    }
    expireArrivals(terminalForecasts, now);

    const verified = new Map();
    const blocked = new Set();
    const recentDepartures = [];
    const details = [];
    for (const [key, row] of history) {
      const {planned, departure, cancelled} = departureTiming(row);
      if (planned < since || (planned > to && departure > to)) continue;
      verified.set(key, {startsHere: row.startsHere});
      recentDepartures.push(row);
      if (cancelled || row.noBoarding) {
        throughForecasts.delete(key);
        continue;
      }
      if (row.startsHere) continue;
      const match = knownArrivals.get(stopEventKey(row));
      if (match?.cancelled) cancelledArrivals.set(key, planned);
      else if (match) cancelledArrivals.delete(key);
      if (cancelledArrivals.has(key)) {
        throughForecasts.delete(key);
        blocked.add(key);
        continue;
      }
      const target = current.get(key);
      const forecast = match && !match.endsHere ? departureTiming(match).forecast : NaN;
      if (target && arrivalsAvailable && forecast <= departure) {
        rememberArrival(throughForecasts, key, forecast, now);
      }
      if (forecast > departure) {
        throughForecasts.delete(key);
        blocked.add(key);
      }
      if (target && row.trip?.id && stopEventKey(row) && !row.statusConflict
        && !throughForecasts.has(key) && !checkedTrips.has(key) && departure >= now && departure <= now + 2 * MINUTE_MS) {
        details.push({row, departure});
      }
    }

    if (details.length && now >= nextDetailAt && !signal?.aborted) {
      details.sort((a, b) => a.departure - b.departure);
      requestPreviousStop(details[0].row, stationId, now);
    }
    if (pendingDetail && !throughForecasts.has(pendingDetail)) blocked.add(pendingDetail);

    assignTerminalArrivals(recentDepartures, endings, verified, assignments, since, haveRecentHistory);
    const forecasts = new Map(throughForecasts);
    for (const [key, arrival] of assignments) {
      const terminal = terminalForecasts.get(arrival.key);
      const dep = history.get(key);
      forecasts.set(key, {
        arrival: arrival.planned, ...terminal, plannedArrival: arrival.planned,
        inferredTurnaround: !dep?.vehicleRef || dep.vehicleRef !== arrival.vehicleRef,
        plannedTurnaround: !terminal,
      });
    }
    for (const key of blocked) forecasts.set(key, {cancelled: true});
    return {departures: [...current.values()], forecasts, arrivalsAvailable};
  };
}
