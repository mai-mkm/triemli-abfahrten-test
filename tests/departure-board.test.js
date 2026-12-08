import assert from 'node:assert/strict';
import test from 'node:test';
import { departureKey, mergeDepartures, tripDepartureCall, visibleDepartures } from '../js/domain/departure-board.js';

const at = minute => Date.parse(`2026-12-06T11:${minute}:00+01:00`);
const trip = { id: 'route-80', date: '2026-12-06' };
const boardRow = {
  trip,
  stop: {
    station: { id: '8503610' },
    departure: '2026-12-06T11:46:00+0100',
    prognosis: { arrival: '2026-12-06T11:43:00+0100', departure: '2026-12-06T11:48:00+0100' },
  },
};

test('retains an omitted departure through the ten seconds at zero', () => {
  assert.deepEqual(mergeDepartures([boardRow], [], at('47')), [boardRow]);
  assert.deepEqual(mergeDepartures([boardRow], [], at('48') + 9999), [boardRow]);
  assert.deepEqual(mergeDepartures([boardRow], [], at('48') + 10000), []);
  const delayOnly = { ...boardRow, stop: { ...boardRow.stop, prognosis: null, delay: 2 } };
  assert.deepEqual(mergeDepartures([delayOnly], [], at('47')), [delayOnly]);
  const scheduleOnly = { ...boardRow, stop: { ...boardRow.stop, prognosis: null } };
  assert.deepEqual(mergeDepartures([scheduleOnly], [], at('45') - 1), []);
  assert.deepEqual(mergeDepartures([scheduleOnly], [], at('46') + 9999), [scheduleOnly]);
  assert.deepEqual(mergeDepartures([scheduleOnly], [], at('46') + 10000), []);
});

test('a current cancellation overrides a cached forecast and uses the scheduled time', () => {
  const cancellation = { ...boardRow, cancelled: true };
  const rows = mergeDepartures([boardRow], [cancellation], at('45'));
  const [shown] = visibleDepartures(rows, at('45'), 30, new Map());
  assert.deepEqual(rows, [cancellation]);
  assert.equal(shown.departure, at('46'));
  assert.equal(shown.cancelled, true);
  assert.equal(shown.green, undefined);
  assert.deepEqual(visibleDepartures(rows, at('47'), 30, new Map()), []);
});

test('uses the relevant intermediate stop to start a green countdown at arrival', () => {
  const otherStop = { ...boardRow.stop, station: { id: 'other' }, arrival: '2026-12-06T11:42:00+0100' };
  const call = {
    ...boardRow.stop,
    arrival: '2026-12-06T11:45:00+0100',
    prognosis: { arrival: '2026-12-06T11:46:00+0100', departure: '2026-12-06T11:48:00+0100' },
  };
  const forecast = tripDepartureCall([{ passList: [otherStop, call, otherStop] }], boardRow, '8503610').arrival;
  assert.equal(forecast, at('46'));
  const origin = tripDepartureCall([{ passList: [call, otherStop] }], boardRow, '8503610');
  assert.equal(origin.startsHere, true);
  assert.ok(Number.isNaN(origin.arrival));
  assert.ok(Number.isNaN(tripDepartureCall([{ passList: [otherStop, call] }], boardRow, '8503610').arrival));
  const arrivals = new Map([[departureKey(boardRow), { arrival: forecast }]]);
  const read = now => visibleDepartures([boardRow], now, 30, arrivals)[0];
  assert.equal(read(at('46') - 1).green, false);
  assert.equal(read(at('46')).green, true);
  assert.equal(read(at('46')).minutes, 2);
  assert.equal(read(at('48')).minutes, 0);
});

test('shows the last minute and ten seconds at zero in green without an arrival', () => {
  const read = offset => visibleDepartures([boardRow], at('48') + offset, 30, new Map())[0];
  assert.equal(read(-60001).green, false);
  assert.equal(read(-60001).nextChangeAt, at('47'));
  assert.equal(read(-60000).green, true);
  assert.equal(read(-60000).minutes, 1);
  assert.equal(read(-1).minutes, 1);
  assert.equal(read(0).green, true);
  assert.equal(read(0).minutes, 0);
  assert.equal(read(0).nextChangeAt, at('48') + 10000);
  assert.equal(read(9999).minutes, 0);
  assert.equal(read(10000), undefined);
});

test('tops up short and zero-length intermediate stops to a minute', () => {
  for (const arrival of [at('48') - 18000, at('48')]) {
    const arrivals = new Map([[departureKey(boardRow), { arrival }]]);
    const read = now => visibleDepartures([boardRow], now, 30, arrivals)[0];
    const countdownEnd = arrival + 60000;
    assert.equal(read(arrival - 1).green, false);
    assert.equal(read(arrival).green, true);
    assert.equal(read(arrival).minutes, 1);
    assert.equal(read(countdownEnd - 1).minutes, 1);
    assert.equal(read(countdownEnd).minutes, 0);
    assert.deepEqual(mergeDepartures([boardRow], [], countdownEnd + 9999, arrivals), [boardRow]);
    assert.deepEqual(mergeDepartures([boardRow], [], countdownEnd + 10000, arrivals), []);
    assert.equal(read(countdownEnd + 10000), undefined);
  }
});
