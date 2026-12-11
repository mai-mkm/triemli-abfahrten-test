// A station can be visited twice by the same journey, including at the same advertised minute.
export function stopEventKey(row) {
  return row.trip?.id && row.trip.date && row.callOrder && row.stop?.station?.id
    ? JSON.stringify([row.trip.id, row.trip.date, String(row.stop.station.id), String(row.callOrder)]) : null;
}

export function mergeStopEvent(first, second) {
  if (!first) return second;
  const current = first.cancelled && !second.cancelled ? first : second;
  return {
    ...current,
    alert: current.alert || first.statusConflict || second.statusConflict || Boolean(first.cancelled) !== Boolean(second.cancelled),
    statusConflict: first.statusConflict || second.statusConflict || Boolean(first.cancelled) !== Boolean(second.cancelled),
    notices: [...new Set([...(first.notices ?? []), ...(second.notices ?? [])])],
  };
}
