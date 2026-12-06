import assert from 'node:assert/strict';
import test from 'node:test';
import { departureKey, mergeDepartures, tripArrivalForecast, visibleDepartures } from '../js/domain/departure-board.js';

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

test('retains an omitted departure only until its forecast expires', () => {
  assert.deepEqual(mergeDepartures([boardRow], [], at('47')), [boardRow]);
  assert.deepEqual(mergeDepartures([boardRow], [], at('49')), []);
  const delayOnly = { ...boardRow, stop: { ...boardRow.stop, prognosis: null, delay: 2 } };
  assert.deepEqual(mergeDepartures([delayOnly], [], at('47')), [delayOnly]);
  assert.deepEqual(mergeDepartures([{ ...boardRow, stop: { ...boardRow.stop, prognosis: null } }], [], at('45')), []);
});

test('a current cancellation overrides a cached forecast and uses the scheduled time', () => {
  const cancellation = { ...boardRow, cancelled: true };
  const rows = mergeDepartures([boardRow], [cancellation], at('45'));
  const [shown] = visibleDepartures(rows, at('45'), 30, new Map());
  assert.deepEqual(rows, [cancellation]);
  assert.equal(shown.departure, at('46'));
  assert.equal(shown.cancelled, true);
  assert.equal(shown.atStop, false);
  assert.deepEqual(visibleDepartures(rows, at('47'), 30, new Map()), []);
});

test('marks the displayed departure only during the relevant call’s arrival window', () => {
  const otherStop = { ...boardRow.stop, station: { id: 'other' }, arrival: '2026-12-06T11:42:00+0100' };
  const call = {
    ...boardRow.stop,
    arrival: '2026-12-06T11:45:00+0100',
    prognosis: { arrival: '2026-12-06T11:46:00+0100', departure: '2026-12-06T11:48:00+0100' },
  };
  const forecast = tripArrivalForecast([{ passList: [otherStop, call] }], boardRow, '8503610');
  assert.equal(forecast, at('46'));
  assert.equal(visibleDepartures([boardRow], at('45'), 30, new Map())[0].atStop, false);
  const arrivals = new Map([[departureKey(boardRow), { arrival: forecast }]]);
  assert.equal(visibleDepartures([boardRow], at('45'), 30, arrivals)[0].atStop, false);
  assert.equal(visibleDepartures([boardRow], at('46'), 30, arrivals)[0].atStop, true);
  assert.equal(visibleDepartures([boardRow], at('48'), 30, arrivals)[0].atStop, false);
});
