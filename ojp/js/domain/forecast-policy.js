export const MINUTE_MS = 60_000;
const MAX_EARLY_FORECAST = 5 * MINUTE_MS;

export function timestamp(value) {
  return value ? Date.parse(String(value).replace(/([+-]\d{2})(\d{2})$/, '$1:$2')) : NaN;
}

export function plausibleForecast(planned, forecast) {
  return Number.isFinite(planned) && Number.isFinite(forecast) && forecast >= planned - MAX_EARLY_FORECAST
    ? forecast : NaN;
}

export function arrivalFromTrip(road, row, stationId) {
  const departure = timestamp(row.stop?.departure);
  const matchingCalls = road.filter(call => call.stationId === String(stationId)
    && timestamp(call.departure) === departure && String(call.order) === String(row.callOrder));
  if (matchingCalls.length !== 1 || matchingCalls[0].cancelled) return NaN;
  const call = matchingCalls[0];
  const plannedArrival = timestamp(call.arrival);
  const direct = plausibleForecast(plannedArrival, timestamp(call.estimatedArrival));
  if (Number.isFinite(direct)) return direct;

  const previous = road[road.indexOf(call) - 1];
  if (!previous || previous.cancelled) return NaN;
  const previousDeparture = timestamp(previous.departure);
  const runtime = plannedArrival - previousDeparture;
  if (runtime <= 0) return NaN;
  const actual = plausibleForecast(previousDeparture, timestamp(previous.estimatedDeparture));
  return plausibleForecast(plannedArrival, actual + runtime);
}
