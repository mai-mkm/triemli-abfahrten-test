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
