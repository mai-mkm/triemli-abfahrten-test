import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createLineColorLookup } from '../js/domain/line-colors.js';

import { createLineColorLookup as createOjpLineColorLookup } from '../ojp/js/domain/line-colors.js';

const catalog = JSON.parse(readFileSync(new URL('../data/national-line-colors.json', import.meta.url)));
const neutral = ['#FFFFFF', '#000000'];

test('resolves every catalog entry from the stationboard OJP trip reference', () => {
  const lookup = createLineColorLookup(catalog);
  for (const [year, agencies] of Object.entries(catalog.years)) {
    for (const modes of Object.values(agencies)) {
      for (const entries of Object.values(modes)) {
        for (const [routeId, entry] of Object.entries(entries)) {
          const shortYear = year.slice(-2);
          const route = routeId.replace(new RegExp(`-j${shortYear}-1$`), '');
          const departure = { trip: { id: `.ojp-${route}.1.TA.403.j${shortYear}` } };
          assert.deepEqual(lookup(departure, entry.line, 'Bus'), entry.colors ?? neutral, routeId);
        }
      }
    }
  }
});

test('uses the Swiss timetable change and leaves conflicting or unknown routes neutral', () => {
  const colors = ['#FDD500', '#1B1B1B'];
  const lookup = createLineColorLookup({
    years: {
      2026: {},
      2027: { 801: { 700: {
        'one-j27-1': { line: '502', colors },
        'two-j27-1': { line: '505', colors },
        'three-j27-1': { line: '505', colors: ['#111111', '#FFFFFF'] },
      } } },
    },
  });
  const departure = { operator: 'PostAuto', stop: { departure: '2026-12-12T23:05:00Z' } };
  assert.deepEqual(lookup(departure, '502', 'Bus'), colors);
  assert.deepEqual(lookup(departure, '505', 'Bus'), neutral);
  assert.deepEqual(lookup({ ...departure, route_id: 'missing-j27-1' }, '502', 'Bus'), neutral);
  departure.stop.departure = '2026-12-12T22:55:00Z';
  assert.deepEqual(lookup(departure, '502', 'Bus'), neutral);
});


test('matches the original board colors for OJP line references in both timetables', () => {
  const original = createLineColorLookup(catalog);
  const ojp = createOjpLineColorLookup(catalog);
  const encode = value => value.replace(/[+_ ]/g, char => `_x${char.charCodeAt(0).toString(16).padStart(4, '0')}_`);
  for (const [year, agencies] of Object.entries(catalog.years)) {
    const shortYear = year.slice(-2);
    for (const modes of Object.values(agencies)) {
      for (const entries of Object.values(modes)) {
        for (const routeId of Object.keys(entries)) {
          const route = routeId.replace(/-j\d{2}-1$/, '');
          const [network, line, variant = ' '] = route.split('-');
          const id = `.ojp-${route}.1.TA.403.j${shortYear}`;
          const lineRef = `ojp:${network}${encode(line.padStart(3, '0'))}:${encode(variant)}`;
          const departure = {lineRef, trip: {date: `${year}-02-01`}};
          assert.deepEqual(ojp(departure), original({trip: {id}}), routeId);
        }
      }
    }
  }
});

test('applies the fixed PostAuto and aerial lift colors before a route lookup', () => {
  const item = { line: '23', colors: ['#008DC5', '#FFFFFF'] };
  const sampleCatalog = {
    displayPolicies: {
      postAuto: { agencyIds: ['765', '801', '100602'], colors: ['#FFCC00', '#000000'] },
      aerialLift: { colors: neutral },
    },
    years: { 2027: { 849: { 1400: { '93-23-A-j27-1': item } } } },
  };
  const evidence = { years: { 2027: { foreign_operators: { 805: { country: 'LI' } } } } };
  for (const createLookup of [createLineColorLookup, createOjpLineColorLookup]) {
    const lookup = createLookup(sampleCatalog, evidence);
    const unknownRoute = { route_id: 'missing-j27-1' };
    assert.deepEqual(lookup({ ...unknownRoute, operator: 'CarPostal' }, '21', 'Bus'), ['#FFCC00', '#000000']);
    assert.deepEqual(lookup({ ...unknownRoute, agency_id: '765' }, '21', 'Bus'), ['#FFCC00', '#000000']);
    assert.deepEqual(lookup({ ...unknownRoute, agency_id: '100602' }, '21', 'Bus'), ['#FFCC00', '#000000']);
    assert.deepEqual(lookup({ ...unknownRoute, agency_id: '805', operator: 'PostAuto' }, '21', 'Bus'), neutral);
    const cableRoute = { route_id: '93-23-A-j27-1' };
    assert.deepEqual(lookup(cableRoute, '23', 'Seilbahn'), neutral);
    assert.deepEqual(lookup(cableRoute, '23', 'Standseilbahn'), item.colors);
    const funicularLookup = createLookup({ ...sampleCatalog, displayPolicies: {
      ...sampleCatalog.displayPolicies, funicular: { colors: neutral },
    } }, evidence);
    assert.deepEqual(funicularLookup(cableRoute, '23', 'Standseilbahn'), neutral);
    assert.deepEqual(funicularLookup(unknownRoute, '23', 'Standseilbahn'), neutral);
  }
});

test('verifies the published catalogs for all fixed line colors in both apps', () => {
  const catalogFile = 'national-line-colors.json';
  const evidenceFile = 'national-line-color-evidence.json';
  for (const file of [catalogFile, evidenceFile]) {
    assert.deepEqual(
      readFileSync(new URL(`../data/${file}`, import.meta.url)),
      readFileSync(new URL(`../ojp/data/${file}`, import.meta.url)),
    );
  }

  const evidence = JSON.parse(readFileSync(new URL(`../data/${evidenceFile}`, import.meta.url)));
  const yellow = ['#FFCC00', '#000000'];
  const postAutoIds = catalog.displayPolicies.postAuto.agencyIds;
  const transportRules = {
    13: ['cableway_standard', neutral],
    14: ['funicular_standard', neutral],
  };
  const resolveColors = [createLineColorLookup(catalog, evidence), createOjpLineColorLookup(catalog, evidence)];
  for (const [year, agencies] of Object.entries(catalog.years)) {
    const foreignOperators = evidence.years[year].foreign_operators;
    for (const [agency, modes] of Object.entries(agencies)) {
      for (const [mode, entries] of Object.entries(modes)) {
        let fixedRule = transportRules[Math.floor(Number(mode) / 100)];
        if (postAutoIds.includes(agency)) fixedRule = ['postauto_standard', yellow];
        if (Object.hasOwn(foreignOperators, agency)) fixedRule = ['foreign_operator', neutral];
        if (!fixedRule) continue;
        const [status, colors] = fixedRule;
        for (const [routeId, entry] of Object.entries(entries)) {
          assert.equal(entry.status, status, routeId);
          assert.deepEqual(entry.colors, colors, routeId);
          for (const resolve of resolveColors) {
            assert.deepEqual(resolve({ route_id: routeId, agency_id: agency }, entry.line), colors, routeId);
          }
        }
      }
    }

    const unknownRoute = { route_id: 'missing-route', trip: { date: `${year}-04-01` } };
    for (const agency of postAutoIds) {
      for (const resolve of resolveColors) {
        assert.deepEqual(resolve({ ...unknownRoute, agency_id: agency }, '21', 'Bus'), yellow, agency);
      }
    }
  }
});

test('uses the published Rougemont line 188 color for each destination', () => {
  const evidence = JSON.parse(readFileSync(new URL('../data/national-line-color-evidence.json', import.meta.url)));
  const input = { agency_id: '654', trip: { date: '2026-12-26' } };
  const blue = ['#FFFFFF', '#1D4ED8'];
  const orange = ['#FFFFFF', '#B45309'];
  const directionExamples = [
    { to: 'Rougemont, La Videmanette', colors: blue },
    { to: 'Rougemont, Les Allamans', colors: orange },
    { to: 'Rougemont, gare', colors: neutral },
    { to: undefined, colors: neutral },
  ];

  const standard = createLineColorLookup(catalog, evidence);
  const ojp = createOjpLineColorLookup(catalog, evidence);
  const options = [
    { lookup: standard, ids: { route_id: '92-188-B-j27-1' } },
    { lookup: standard, ids: {} },
    { lookup: ojp, ids: { trip: { date: '2026-12-26', id: '.ojp-92-188-B.1.TA.1.j27' } } },
    { lookup: ojp, ids: { lineRef: 'ojp:92188:B' } },
  ];

  for (const { lookup, ids } of options) {
    for (const { to, colors } of directionExamples) {
      assert.deepEqual(lookup({ ...input, ...ids, to }, '188', 'Bus'), colors);
    }
  }

  for (const lookup of [standard, ojp]) {
    assert.deepEqual(lookup({ ...input, route_id: '92-189-A-j27-1', to: 'Flendruz, village' }, '189', 'Bus'),
      ['#FFFFFF', '#0F766E']);
  }
});

test('distinguishes the Chlösterli and Klinik Adelheid trips that share a destination', () => {
  const trip = { id: '.ojp-92-619.1.TA.81.j27', date: '2026-12-26' };
  const chloesterli = '8595727';
  const clinic = '8595726';
  const center = '8502286';
  const green = ['#FFFFFF', '#006600'];
  const cases = [
    [chloesterli, 'Unterägeri, Zentrum', green],
    [clinic, 'Unterägeri, Zentrum', neutral],
    [center, 'Unterägeri, Chlösterli', green],
    [center, 'Unterägeri, Klinik Adelheid', neutral],
    [undefined, 'Unterägeri, Zentrum', neutral],
  ];

  for (const createLookup of [createLineColorLookup, createOjpLineColorLookup]) {
    const lookup = createLookup(catalog);
    for (const [stationId, to, colors] of cases) {
      assert.deepEqual(lookup({ trip, to, stop: { station: { id: stationId } } }, '619', 'Bus'), colors);
    }
    assert.deepEqual(lookup({ trip, route_id: 'missing-j27-1', stop: { station: { id: chloesterli } } }, '619', 'Bus'),
      neutral);
  }
});

test('uses neutral replacement colors only for confirmed RhB holiday trips', () => {
  const evidence = JSON.parse(readFileSync(new URL('../data/national-line-color-evidence.json', import.meta.url)));
  const estimated = ['#EB0000', '#FFFFFF'];
  const standard = createLineColorLookup(catalog, evidence);
  const ojp = createOjpLineColorLookup(catalog, evidence);
  const routeId = '91-38-C-j27-1';
  const tripId = '.ojp-91-38-C.1.TA.1.j27';

  for (const [date, colors] of [
    ['2026-12-24', estimated],
    ['2026-12-25', neutral],
    ['2027-01-03', neutral],
    ['2027-01-04', estimated],
    ['2027-03-14', estimated],
  ]) {
    assert.deepEqual(standard({ route_id: routeId, trip: { date } }, '38', 'Zug'), colors);
    assert.deepEqual(ojp({ trip: { id: tripId, date } }, '38', 'Zug'), colors);
    assert.deepEqual(ojp({ lineRef: 'ojp:91038:C', trip: { date } }, '38', 'Zug'), colors);
  }

  for (const lookup of [standard, ojp]) {
    const departure = { route_id: routeId, stop: { departure: '2026-12-24T23:17:00Z' } };
    assert.deepEqual(lookup(departure, '38', 'Zug'), neutral);
    assert.deepEqual(lookup({ route_id: routeId }, '38', 'Zug'), estimated);
    assert.deepEqual(lookup({ agency_id: '72', trip: { date: '2026-12-26' } }, '38', 'Zug'), estimated);
    assert.deepEqual(lookup({ ...departure, route_id: '91-38-j27-1' }, 'IR38', 'Zug'), ['#EA8F16', '#FFFFFF']);
  }
});
