const MINUTE_MS = 60000;
const DEPARTED_DISPLAY_MS = 10000;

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

function countdownTiming(row, arrivals) {
  const timing = departureTiming(row);
  if (timing.cancelled) {
    return { ...timing, countdownEnd: timing.departure, expiresAt: timing.departure + 1 };
  }

  const fromBoard = arrivalForecast(row.stop);
  const estimated = Number.isFinite(fromBoard) ? fromBoard : arrivals.get(departureKey(row))?.arrival;
  const arrival = estimated <= timing.departure ? estimated : NaN;
  const countdownEnd = Number.isFinite(arrival)
    ? Math.max(timing.departure, arrival + MINUTE_MS)
    : timing.departure;
  const greenFrom = Number.isFinite(arrival) ? Math.min(countdownEnd - MINUTE_MS, arrival) : countdownEnd - MINUTE_MS;
  return { ...timing, arrival, countdownEnd, greenFrom, expiresAt: countdownEnd + DEPARTED_DISPLAY_MS };
}

export function mergeDepartures(previous, incoming, now, arrivals = new Map()) {
  const merged = new Map(incoming.map(row => [departureKey(row), row]));
  for (const row of previous) {
    const key = departureKey(row);
    if (merged.has(key)) continue;
    const timing = countdownTiming(row, arrivals);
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
    const timing = countdownTiming(row, arrivals);
    if (!(now < timing.expiresAt && timing.departure <= end)) return [];
    if (timing.cancelled) return [{ row, ...timing, nextChangeAt: timing.expiresAt }];

    const minutes = Math.max(0, Math.ceil((timing.countdownEnd - now) / MINUTE_MS));
    const green = now >= timing.greenFrom;
    const nextMinute = minutes > 0 ? timing.countdownEnd - (minutes - 1) * MINUTE_MS : timing.expiresAt;
    const nextChangeAt = green ? nextMinute : Math.min(nextMinute, timing.greenFrom);
    return [{ row, ...timing, minutes, green, nextChangeAt }];
  }).sort((a, b) => a.departure - b.departure);
}
