export const DEFAULT_STOP = {id: '8503610', name: 'Zürich, Triemliplatz'};

let stationNames;

export function loadStationNames() {
  stationNames ??= fetch(new URL('../../data/station-names.json?v=20261214-triemliplatz', import.meta.url), {cache: 'no-cache'})
    .then(response => response.ok ? response.json() : {})
    .then(data => data.names ?? {})
    .catch(() => ({}));
  return stationNames;
}

export function stationName(names, id, fallback = '') {
  if (typeof names[id] === 'string') return names[id];
  return String(id) === DEFAULT_STOP.id ? DEFAULT_STOP.name : fallback;
}

function nameWords(name) {
  return name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/\ba\.\s*a\.(?=\s|,|$)/g, 'am albis')
    .replace(/\bbhf\b/g, 'bahnhof')
    .match(/[\p{L}\p{N}]+/gu) ?? [];
}

export function destinationName(names, id, label) {
  const official = stationName(names, id);
  if (!label) return official;
  if (!official) return label;
  if (String(id) === DEFAULT_STOP.id && /^(zürich,\s*)?triemli(?:platz)?$/i.test(label.trim())) return official;

  // An OJP destination reference can point to the end of a leg, while its text names the onward destination.
  const supplied = nameWords(label);
  const registered = nameWords(official);
  return supplied.length && supplied.every(word => registered.includes(word)) ? official : label;
}
