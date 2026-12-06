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

export function tripArrivalForecast(trips, row, stationId) {
  const stopId = String(row.stop?.station?.id ?? stationId);
  const planned = timestamp(row.stop?.departure);
  for (const trip of trips ?? []) {
    if (trip.cancelled === true) continue;
    const call = trip.passList?.find(stop => String(stop.station?.id) === stopId
      && timestamp(stop.departure) === planned);
    if (call) return arrivalForecast(call);
  }
  return NaN;
}

export function mergeDepartures(previous, incoming, now) {
  const merged = new Map(incoming.map(row => [departureKey(row), row]));
  for (const row of previous) {
    const key = departureKey(row);
    const { cancelled, departure, forecast, delay } = departureTiming(row);
    const expiry = cancelled || Number.isFinite(forecast) || Number.isFinite(delay) ? departure : NaN;
    if (!merged.has(key) && expiry >= now) merged.set(key, row);
  }
  return [...merged.values()];
}

export function visibleDepartures(rows, now, horizon, arrivals) {
  const end = now + horizon * 60000;
  return rows.flatMap(row => {
    const timing = departureTiming(row);
    if (!(now <= timing.departure && timing.departure <= end)) return [];
    const fromBoard = arrivalForecast(row.stop);
    const arrival = Number.isFinite(fromBoard) ? fromBoard : arrivals.get(departureKey(row))?.arrival;
    const hasArrivalWindow = arrival < timing.departure;
    const remaining = timing.departure - now;
    const atStop = !timing.cancelled && hasArrivalWindow && arrival <= now && remaining > 0;
    const imminent = !timing.cancelled && !hasArrivalWindow && remaining > 0 && remaining <= 30000;
    return [{ row, ...timing, atStop, imminent, remaining }];
  }).sort((a, b) => a.departure - b.departure);
}
