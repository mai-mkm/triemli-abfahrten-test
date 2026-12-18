const neutral = ['#FFFFFF', '#000000'];
const cacheKey = 'national-line-colors-v1';
const serviceDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Zurich', dateStyle: 'short' });
const operatorAliases = {
  sbb: '11', cff: '11', ffs: '11', bls: '33', flp: '47', rhb: '72', szu: '78',
  rbs: '88', tl: '151', transn: '153', snl: '190', zsg: '194', pag: '801',
  postauto: '801', postbus: '801', carpostal: '801', bvb: '823',
  bernmobil: '827', vzo: '838', vbz: '849',
};

function normalize(value) {
  return String(value ?? '').normalize('NFKD').replace(/\p{M}/gu, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function timetableYear(departure) {
  const scheduled = new Date(departure.stop?.departure ?? NaN);
  const date = departure.trip?.date || (Number.isFinite(+scheduled) ? serviceDate.format(scheduled) : '');
  if (date >= '2025-12-14' && date < '2026-12-13') return '2026';
  if (date >= '2026-12-13' && date < '2027-12-12') return '2027';
}

function modeGroup(mode) {
  return mode === '401' ? mode : String(Math.floor(Number(mode) / 100) * 100);
}

function catalogLineReference(routeId) {
  const match = /^(\d{2})-([\w+]{1,3})(?:-([\w+]))?-j\d{2}-1$/.exec(routeId);
  if (!match) return null;
  const [, network, line, variant = ''] = match;
  return `${network}${line.padStart(3, '0')}:${variant}`;
}

function ojpLineReference(value) {
  if (!value?.startsWith('ojp:')) return null;
  return value.slice(4).replace(/_x([\da-f]{4})_/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))).trim();
}

function indexColors(index, key, colors) {
  if (!index.has(key)) index.set(key, colors);
  else if (index.get(key)?.join() !== colors.join()) index.set(key, null);
}

export function createLineColorLookup(catalog, evidence) {
  const { background, foreground } = catalog?.defaultColors ?? {};
  const defaults = background && foreground ? [background, foreground] : neutral;
  const { postAuto, aerialLift, funicular } = catalog?.displayPolicies ?? {};
  const postAutoAgencies = new Set(postAuto?.agencyIds);
  const years = new Map();

  for (const [year, agencies] of Object.entries(catalog?.years ?? {})) {
    const routes = new Map();
    const lineRefs = new Map();
    const labels = new Map();
    const operators = new Map();
    const yearEvidence = evidence?.years?.[year];
    const foreignAgencies = new Set(Object.entries(yearEvidence?.foreign_operators ?? {}).flatMap(([id, info]) => (
      info.atlas_sboid ? [id, info.atlas_sboid.split(':').at(-1)] : [id]
    )));

    for (const [agency, name] of Object.entries(yearEvidence?.operators ?? {})) {
      const key = normalize(name);
      operators.set(key, operators.has(key) ? null : agency);
    }
    for (const [agency, modes] of Object.entries(agencies)) {
      for (const [mode, entries] of Object.entries(modes)) {
        const group = modeGroup(mode);
        for (const [id, entry] of Object.entries(entries)) {
          const colors = entry.colors ?? defaults;
          routes.set(id, colors);
          const lineRef = catalogLineReference(id);
          if (lineRef) indexColors(lineRefs, lineRef, colors);
          indexColors(labels, [agency, group, normalize(entry.line)].join('/'), colors);
        }
      }
    }
    years.set(year, { routes, lineRefs, labels, operators, foreignAgencies });
  }

  return (departure, label, vehicle) => {
    const match = /^\.ojp-([^.]+)\..*\.j(\d{2})$/i.exec(departure.trip?.id ?? '');
    const routeId = departure.route_id ?? departure.routeId
      ?? (match ? `${match[1]}-j${match[2]}-1` : '');
    const routeYear = /-j(\d{2})-\d+$/.exec(routeId)?.[1];
    const index = years.get(routeYear ? `20${routeYear}` : timetableYear(departure));
    const operator = normalize(departure.operator);
    const agency = String(departure.agency_id ?? departure.agencyId
      ?? operatorAliases[operator] ?? index?.operators.get(operator) ?? '');
    if (index?.foreignAgencies.has(agency)) return neutral;
    if (vehicle === 'Seilbahn' && aerialLift?.colors) return aerialLift.colors;
    if (vehicle === 'Standseilbahn' && funicular?.colors) return funicular.colors;
    if (postAuto?.colors && postAutoAgencies.has(agency)) return postAuto.colors;
    if (!index) return defaults;
    if (routeId) return index.routes.get(routeId) ?? defaults;

    const colors = index.lineRefs.get(ojpLineReference(departure.lineRef));
    if (colors) return colors;

    const mode = { Bus: '700', Tram: '900', Metro: '401', Zug: '100', 'S-Bahn': '100',
      Schiff: '1000', Fähre: '1000', Standseilbahn: '1400', Seilbahn: '1300' }[vehicle];
    return index.labels.get([agency, mode, normalize(label)].join('/')) ?? defaults;
  };
}

export async function loadLineColorLookup(storage) {
  const dataUrl = new URL('../../data/', import.meta.url);
  const read = async (file) => {
    const response = await fetch(new URL(file, dataUrl), { cache: 'no-cache' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  };

  let cached;
  try { cached = JSON.parse(storage.getItem(cacheKey)); } catch {}
  try {
    const catalog = await read('national-line-colors.json');
    if (!catalog.years || !catalog.defaultColors?.background || !catalog.defaultColors?.foreground) throw new Error('Invalid line color catalog');
    const evidence = await read('national-line-color-evidence.json').catch(() => cached?.evidence);
    try { storage.setItem(cacheKey, JSON.stringify({ catalog, evidence })); } catch {}
    return createLineColorLookup(catalog, evidence);
  } catch {
    return createLineColorLookup(cached?.catalog, cached?.evidence);
  }
}
