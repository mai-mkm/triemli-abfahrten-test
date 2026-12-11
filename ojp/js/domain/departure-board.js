import {MINUTE_MS, plausibleForecast, timestamp} from './forecast-policy.js?v=20261211-reliability';
import {stopEventKey} from './stop-event.js?v=20261211-reliability';

const DEPARTED_DISPLAY_MS = 10000;
const TERMINAL_PAIR_WINDOW = 3 * MINUTE_MS;

export function arrivalForecastExpiry(arrival, seenAt) {
  const expiry = seenAt + MINUTE_MS;
  // Let an arrival reached within the forecast's lifetime finish its minute and zero display.
  return arrival <= expiry ? Math.max(expiry, arrival + MINUTE_MS + DEPARTED_DISPLAY_MS) : expiry;
}

export function departureTiming(row) {
  const stop = row.stop ?? {};
  const planned = timestamp(stop.departure);
  const forecast = plausibleForecast(planned, timestamp(stop.prognosis?.departure));
  const cancelled = row.cancelled === true;
  const reportedDelay = stop.delay == null ? NaN : Number(stop.delay);
  const forecastFromDelay = plausibleForecast(planned, planned + reportedDelay * MINUTE_MS);
  const estimate = Number.isFinite(forecast) ? forecast : forecastFromDelay;
  const delayMs = Number.isFinite(estimate) ? estimate - planned : null;
  const delay = delayMs == null ? null : Math.round(delayMs / MINUTE_MS);
  const departure = cancelled ? planned
    : Number.isFinite(estimate) ? estimate : planned;
  return {planned, forecast, departure, delay, delayMs, cancelled};
}

export function departureKey(row) {
  const planned = timestamp(row.stop?.departure);
  const call = stopEventKey(row);
  if (call) return call;
  if (row.trip?.id) return JSON.stringify([row.trip.id, row.trip.date, planned]);
  return JSON.stringify([row.operator, row.category, row.number, row.name, row.to, planned]);
}

export function arrivalForecast(stop) {
  return plausibleForecast(timestamp(stop?.arrival), timestamp(stop?.prognosis?.arrival));
}

function onwardCallKey(row, stationId) {
  const [current, next] = row.passList ?? [];
  if (!row.trip?.id || !row.trip.date || String(current?.station?.id) !== String(stationId) || !next?.station?.id) {
    return null;
  }
  const nextTime = timestamp(next.arrival || next.departure);
  if (!Number.isFinite(nextTime)) return null;
  // The next scheduled call distinguishes repeated visits to the same station on a loop.
  return JSON.stringify([row.trip.id, row.trip.date, String(next.station.id), nextTime]);
}

export function throughArrivalRows(departures, arrivals, stationId) {
  const byOnwardCall = new Map();
  for (const row of arrivals) {
    const signature = onwardCallKey(row, stationId);
    if (!signature) continue;
    const key = departureKey(row);
    if (!byOnwardCall.has(signature)) byOnwardCall.set(signature, new Map());
    byOnwardCall.get(signature).set(key, row);
  }
  const matched = new Map();
  for (const row of departures) {
    const candidates = byOnwardCall.get(onwardCallKey(row, stationId));
    if (candidates?.size !== 1) continue;
    const [arrival] = candidates.values();
    if (departureTiming(arrival).planned <= departureTiming(row).planned) {
      matched.set(departureKey(row), arrival);
    }
  }
  return matched;
}

export function tripDepartureCall(trips, row, stationId) {
  const stopId = String(row.stop?.station?.id ?? stationId);
  const planned = timestamp(row.stop?.departure);
  for (const trip of trips ?? []) {
    if (trip.cancelled === true) continue;
    const stops = trip.passList ?? [];
    const index = stops.findIndex(stop => String(stop.station?.id) === stopId
      && timestamp(stop.departure) === planned);
    if (index >= 0) {
      const through = index > 0 && index < stops.length - 1;
      return { startsHere: index === 0 && stops.length > 1, arrival: through ? arrivalForecast(stops[index]) : NaN };
    }
  }
  return null;
}

function countdownTiming(row, arrivals, now) {
  const timing = departureTiming(row);
  if (timing.cancelled || row.noBoarding) {
    return { ...timing, countdownEnd: timing.departure, expiresAt: timing.departure + 1 };
  }

  const fromBoard = arrivalForecast(row.stop);
  const lookup = arrivals.get(departureKey(row));
  const forecastExpiry = lookup?.expiresAt ?? Infinity;
  const fresh = now < forecastExpiry;
  const estimated = lookup?.cancelled ? NaN
    : !fresh ? lookup.plannedArrival
    : Number.isFinite(fromBoard) ? fromBoard
    : lookup?.arrival;
  const terminalWindow = lookup?.plannedTurnaround || !fresh ? MINUTE_MS : TERMINAL_PAIR_WINDOW;
  const terminalPlausible = ((!lookup?.inferredTurnaround && !lookup?.plannedTurnaround) || estimated >= timing.departure - terminalWindow);
  const arrival = terminalPlausible && estimated <= timing.departure ? estimated : NaN;
  const countdownEnd = Number.isFinite(arrival)
    ? Math.max(timing.departure, arrival + MINUTE_MS)
    : timing.departure;
  const baseGreenFrom = Number.isFinite(arrival) ? Math.min(countdownEnd - MINUTE_MS, arrival) : countdownEnd - MINUTE_MS;
  const greenFrom = row.statusConflict || lookup?.cancelled ? Infinity : baseGreenFrom;
  const gapExpiry = row.missingSince != null && countdownEnd - row.missingSince > MINUTE_MS + DEPARTED_DISPLAY_MS
    ? row.missingSince + MINUTE_MS : Infinity;
  return {
    ...timing, arrival, countdownEnd, greenFrom, forecastExpiry,
    expiresAt: Math.min(countdownEnd + DEPARTED_DISPLAY_MS, gapExpiry),
  };
}

export function mergeDepartures(previous, incoming, now, arrivals = new Map()) {
  const merged = new Map(incoming.map(row => [departureKey(row), row]));
  for (const row of previous) {
    const key = departureKey(row);
    if (merged.has(key)) continue;
    const held = {...row, missingSince: row.missingSince ?? now};
    if (now < countdownTiming(held, arrivals, now).expiresAt) merged.set(key, held);
  }
  return [...merged.values()];
}

export function visibleDepartures(rows, now, horizon, arrivals) {
  const end = now + horizon * MINUTE_MS;
  return rows.flatMap(row => {
    const timing = countdownTiming(row, arrivals, now);
    if (!(now < timing.expiresAt && timing.departure <= end)) return [];
    if (timing.cancelled || row.noBoarding) return [{row, ...timing, nextChangeAt: timing.expiresAt}];

    const minutes = Math.max(0, Math.ceil((timing.countdownEnd - now) / MINUTE_MS));
    const green = now >= timing.greenFrom;
    const nextMinute = minutes > 0 ? timing.countdownEnd - (minutes - 1) * MINUTE_MS : timing.expiresAt;
    const forecastExpiry = timing.forecastExpiry > now ? timing.forecastExpiry : Infinity;
    const nextChangeAt = Math.min(nextMinute, green ? Infinity : timing.greenFrom, forecastExpiry, timing.expiresAt);
    return [{ row, ...timing, minutes, green, nextChangeAt }];
  }).sort((a, b) => a.departure - b.departure);
}
