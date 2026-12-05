import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createLineColorLookup } from '../js/domain/line-colors.js';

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
