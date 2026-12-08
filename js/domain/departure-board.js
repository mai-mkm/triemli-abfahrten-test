const MINUTE_MS = 60000;
const DEPARTED_DISPLAY_MS = 10000;

export function arrivalForecastExpiry(arrival, seenAt) {
  const expiry = seenAt + MINUTE_MS;
  // Let an arrival reached within the forecast's lifetime finish its minute and zero display.
  return arrival <= expiry ? Math.max(expiry, arrival + MINUTE_MS + DEPARTED_DISPLAY_MS) : expiry;
}

function timestamp(value) {
  return value ? Date.parse(String(value).replace(/([+-]\d{2})(\d{2})$/, '$1:$2')) : NaN;
}

export function departureTiming(row) {
  const stop = row.stop ?? {};
  const planned = timestamp(stop.departure);
  const forecast = timestamp(stop.prognosis?.departure);
  const cancelled = row.cancelled === true;
  let delay = stop.delay == null ? null : Number(stop.delay);
  if (Number.isFinite(forecast) && Number.isFinite(planned)) {
    delay = Math.round((forecast - planned) / 60000);
  }
  const departure = cancelled ? planned
    : Number.isFinite(forecast) ? forecast
    : Number.isFinite(delay) ? planned + delay * 60000
    : planned;
  return { planned, forecast, departure, delay, cancelled };
}

export function departureKey(row) {
  const planned = timestamp(row.stop?.departure);
  if (row.trip?.id) return JSON.stringify([row.trip.id, row.trip.date, planned]);
  return JSON.stringify([row.operator, row.category, row.number, row.name, row.to, planned]);
}

export function arrivalForecast(stop) {
  // The stationboard can populate prognosis.arrival even when it has no arrival at this call.
  return Number.isFinite(timestamp(stop?.arrival)) ? timestamp(stop?.prognosis?.arrival) : NaN;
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
  if (timing.cancelled) {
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
  const arrival = estimated <= timing.departure ? estimated : NaN;
  const countdownEnd = Number.isFinite(arrival)
    ? Math.max(timing.departure, arrival + MINUTE_MS)
    : timing.departure;
  const greenFrom = Number.isFinite(arrival) ? Math.min(countdownEnd - MINUTE_MS, arrival) : countdownEnd - MINUTE_MS;
  return { ...timing, arrival, countdownEnd, greenFrom, forecastExpiry, expiresAt: countdownEnd + DEPARTED_DISPLAY_MS };
}

export function mergeDepartures(previous, incoming, now, arrivals = new Map()) {
  const merged = new Map(incoming.map(row => [departureKey(row), row]));
  for (const row of previous) {
    const key = departureKey(row);
    if (merged.has(key)) continue;
    const timing = countdownTiming(row, arrivals, now);
    const hasTiming = timing.cancelled || Number.isFinite(timing.forecast)
      || Number.isFinite(timing.delay) || Number.isFinite(timing.arrival);
    if (now < timing.expiresAt && (hasTiming || timing.countdownEnd - now <= MINUTE_MS)) {
      merged.set(key, row);
    }
  }
  return [...merged.values()];
}

export function visibleDepartures(rows, now, horizon, arrivals) {
  const end = now + horizon * MINUTE_MS;
  return rows.flatMap(row => {
    const timing = countdownTiming(row, arrivals, now);
    if (!(now < timing.expiresAt && timing.departure <= end)) return [];
    if (timing.cancelled) return [{ row, ...timing, nextChangeAt: timing.expiresAt }];

    const minutes = Math.max(0, Math.ceil((timing.countdownEnd - now) / MINUTE_MS));
    const green = now >= timing.greenFrom;
    const nextMinute = minutes > 0 ? timing.countdownEnd - (minutes - 1) * MINUTE_MS : timing.expiresAt;
    const forecastExpiry = timing.forecastExpiry > now ? timing.forecastExpiry : Infinity;
    const nextChangeAt = Math.min(nextMinute, green ? Infinity : timing.greenFrom, forecastExpiry);
    return [{ row, ...timing, minutes, green, nextChangeAt }];
  }).sort((a, b) => a.departure - b.departure);
}
