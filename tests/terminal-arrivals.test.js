import assert from 'node:assert/strict';
import test from 'node:test';
import { departureKey } from '../js/domain/departure-board.js';
import { assignTerminalArrivals, terminalArrivals } from '../js/domain/terminal-arrivals.js';

const station = { id: '8503610' };
const time = minute => `2026-12-08T11:${minute}:00+01:00`;
const at = minute => Date.parse(time(minute));
function row(id, minute, overrides = {}) {
  return {
    trip: { id, date: '2026-12-08' }, operator: 'VBZ', category: 'T', number: '14',
    stop: { station, departure: time(minute) },
    passList: [{ station }],
    ...overrides,
  };
}

test('keeps same-line pairs in timetable order when forecasts change or an earlier departure disappears', () => {
  const historical = row('past', '34');
  const first = row('first', '40');
  const second = row('second', '43');
  const third = row('third', '48');
  const priorArrival = row('prior', '33');
  const earlier = row('earlier', '36');
  const later = row('later', '37');
  const wrongLine = row('wrong-line', '38', { number: '9' });
  const wrongOperator = row('wrong-operator', '39', { operator: 'Other' });
  const through = row('passing', '38', { passList: [{ station }, { station: { id: 'next' } }] });
  const calls = new Map([historical, first, second, third].map(r => [departureKey(r), { startsHere: true }]));
  const matches = new Map();

  const arrivals = terminalArrivals([later, wrongLine, wrongOperator, through, earlier, priorArrival], station.id);
  assignTerminalArrivals([second, historical, first], arrivals, calls, matches, at('30'));
  assert.equal(matches.get(departureKey(first)).key, departureKey(earlier));
  assert.equal(matches.get(departureKey(second)).key, departureKey(later));

  const lateUpdate = { ...earlier, stop: {
    ...earlier.stop, prognosis: { arrival: time('38'), departure: time('41') },
  } };
  const updated = terminalArrivals([later, lateUpdate, wrongLine, priorArrival], station.id);
  assignTerminalArrivals([second, third], updated, calls, matches, at('31'));
  assert.equal(matches.get(departureKey(first)).arrival, at('41'));
  assert.equal(matches.get(departureKey(second)).arrival, at('37'));
  assert.equal(matches.has(departureKey(third)), false);
  assignTerminalArrivals([second, third], arrivals, calls, matches, at('32'));
  assert.equal(matches.get(departureKey(first)).key, departureKey(earlier));
});

test('replaces the withdrawn arrival and keeps unaffected pairs', () => {
  const first = row('first', '43');
  const second = row('second', '46');
  const arrives = row('incoming', '36');
  const later = row('later', '37');
  const replacement = row('replacement', '41');
  const calls = new Map([first, second].map(r => [departureKey(r), { startsHere: true }]));
  const matches = new Map();
  assignTerminalArrivals([first, second], terminalArrivals([arrives, later, replacement], station.id), calls, matches, at('30'));
  const cancelled = { ...arrives, cancelled: true, passList: [] };
  assignTerminalArrivals([first, second], terminalArrivals([cancelled, later, replacement], station.id), calls, matches, at('30'));
  assert.equal(matches.get(departureKey(first)).key, departureKey(replacement));
  assert.equal(matches.get(departureKey(second)).key, departureKey(later));
});

test('releases the arrival reserved for a cancelled departure', () => {
  const first = row('first', '43');
  const second = row('second', '46');
  const arrives = row('incoming', '36');
  const calls = new Map([first, second].map(r => [departureKey(r), { startsHere: true }]));
  const matches = new Map();
  const arrivals = terminalArrivals([arrives], station.id);
  assignTerminalArrivals([first, second], arrivals, calls, matches, at('30'));
  assert.equal(matches.has(departureKey(second)), false);
  assignTerminalArrivals([{ ...first, cancelled: true }, second], arrivals, calls, matches, at('30'));
  assert.equal(matches.has(departureKey(first)), false);
  assert.equal(matches.get(departureKey(second)).key, departureKey(arrives));
});

test('through and cancelled departures leave an arrival available for a confirmed origin', () => {
  const arrives = row('incoming', '36');
  const through = row('through', '37');
  const cancelled = row('cancelled', '38', { cancelled: true });
  const starts = row('starts', '39');
  const matches = new Map();
  const arrivals = terminalArrivals([arrives], station.id);
  const calls = new Map([
    [departureKey(through), { startsHere: false }],
    [departureKey(starts), { startsHere: true }],
  ]);
  assignTerminalArrivals([through, cancelled, starts], arrivals, calls, matches, at('30'));
  assert.deepEqual([...matches.keys()], [departureKey(starts)]);
});

test('waits for an unresolved earlier departure before allocating arrivals to later ones', () => {
  const arrives = row('incoming', '36');
  const first = row('unknown', '37');
  const starts = row('starts', '39');
  const matches = new Map();
  const arrivals = terminalArrivals([arrives], station.id);
  const calls = new Map([[departureKey(starts), { startsHere: true }]]);
  assignTerminalArrivals([first, starts], arrivals, calls, matches, at('30'));
  assert.equal(matches.size, 0);
  calls.set(departureKey(first), { startsHere: false });
  assignTerminalArrivals([first, starts], arrivals, calls, matches, at('30'));
  assert.equal(matches.get(departureKey(starts)).key, departureKey(arrives));
});
