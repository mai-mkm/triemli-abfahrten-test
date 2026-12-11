import { arrivalForecast, departureKey, departureTiming } from './departure-board.js?v=20261211-reliability';

export function lineKey(row) {
  const { operator, category, number, trip } = row;
  if (!operator || !category || !number || !trip?.date) return null;
  return JSON.stringify([operator.trim().toUpperCase(), category.toUpperCase(), String(number).trim(), trip.date]);
}

export function terminalArrivals(rows, stationId) {
  const byKey = new Map();
  for (const row of rows) {
    const terminal = row.passList?.length === 1 && String(row.passList[0]?.station?.id) === String(stationId);
    const cancelledHere = row.cancelled && String(row.stop?.station?.id) === String(stationId);
    if (!row.trip?.id || (!terminal && !cancelledHere)) {
      continue;
    }
    const line = lineKey(row);
    const { planned, departure, forecast, delay, cancelled } = departureTiming(row);
    if (!line || !Number.isFinite(planned)) continue;
    // On the arrival board, the stop's departure fields describe the requested arrival event.
    const key = departureKey(row);
    const realtime = Number.isFinite(forecast) || Number.isFinite(delay);
    byKey.set(key, {key, line, planned, arrival: departure, cancelled, realtime, vehicleRef: row.vehicleRef});
  }
  return byKey;
}

export function assignTerminalArrivals(departures, arrivals, calls, assignments, since, haveRecentHistory = true) {
  const cancelledDepartures = new Set(departures.filter(row => row.cancelled).map(departureKey));
  const departureRows = new Map(departures.map(row => [departureKey(row), row]));
  // Keep past assignments while their arrivals can still appear in the queried window.
  for (const [key, arrival] of assignments) {
    const updated = arrivals.get(arrival.key);
    const arrivingVehicle = (updated ?? arrival).vehicleRef;
    const departingVehicle = departureRows.get(key)?.vehicleRef;
    const differentVehicle = arrivingVehicle && departingVehicle && arrivingVehicle !== departingVehicle;
    if (arrival.planned < since || cancelledDepartures.has(key) || updated?.cancelled || differentVehicle) {
      assignments.delete(key);
    } else if (updated) {
      assignments.set(key, updated);
    }
  }
  if (!haveRecentHistory) return;
  const used = new Set(Array.from(assignments.values(), arrival => arrival.key));
  const queues = new Map();
  for (const arrival of [...arrivals.values()].sort((a, b) => a.planned - b.planned || a.key.localeCompare(b.key))) {
    if (arrival.cancelled || used.has(arrival.key) || arrival.planned < since) continue;
    if (!queues.has(arrival.line)) queues.set(arrival.line, []);
    queues.get(arrival.line).push(arrival);
  }

  const pendingLines = new Set();
  const ordered = departures.map(row => ({ row, key: departureKey(row), ...departureTiming(row) }))
    .sort((a, b) => a.planned - b.planned || a.key.localeCompare(b.key));
  for (const { row, key, planned, cancelled } of ordered) {
    if (cancelled || assignments.has(key)) continue;
    const line = lineKey(row);
    const queue = queues.get(line);
    if (!queue?.length || queue[0].planned > planned || pendingLines.has(line)) continue;
    const call = calls.get(key);
    if (!call && !Number.isFinite(arrivalForecast(row.stop))) {
      // A still unresolved older departure may consume the first arrival.
      pendingLines.add(line);
    } else if (call?.startsHere && !row.noBoarding) {
      const sameVehicle = row.vehicleRef
        ? queue.findIndex(arrival => arrival.vehicleRef === row.vehicleRef && arrival.planned <= planned)
        : -1;
      const index = sameVehicle >= 0 ? sameVehicle
        : !row.vehicleRef || !queue[0].vehicleRef ? 0 : -1;
      if (index >= 0) assignments.set(key, queue.splice(index, 1)[0]);
    }
  }
}
