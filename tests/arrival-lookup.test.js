import assert from 'node:assert/strict';
import test from 'node:test';
import { createArrivalLookup } from '../js/application/arrival-lookup.js';
import { arrivalForecastExpiry, departureKey, throughArrivalRows, visibleDepartures } from '../js/domain/departure-board.js';

const station = { id: '8503610' };
const stamp = time => `2026-12-08T11:${time}+01:00`;
const at = time => Date.parse(stamp(time));
const row = (id, time, next, forecast) => ({
  trip: { id, date: '2026-12-08' }, operator: 'PAG', category: 'B', number: '235',
  stop: { station, departure: stamp(time), prognosis: { arrival: stamp('45:07'), departure: forecast && stamp(forecast) } },
  passList: [{ station }, { station: { id: 'next' }, arrival: stamp(next) }],
});

test('a short stop can complete its minimum minute and the zero countdown during a feed gap', () => {
  const departure = row('through', '48:00', '52:00');
  const arrival = at('47:42');
  const expiresAt = arrivalForecastExpiry(arrival, at('47:20'));
  const forecasts = new Map([[departureKey(departure), { arrival, expiresAt }]]);
  assert.equal(visibleDepartures([departure], at('48:41'), 30, forecasts)[0].minutes, 1);
  assert.equal(visibleDepartures([departure], at('48:42'), 30, forecasts)[0].minutes, 0);
  assert.equal(visibleDepartures([departure], at('48:51'), 30, forecasts)[0].minutes, 0);
  assert.deepEqual(visibleDepartures([departure], at('48:52'), 30, forecasts), []);
});

test('joins repeated visits to the same station by their next scheduled call', () => {
  const early = row('loop', '45:00', '48:00');
  const late = row('loop', '50:00', '53:00');
  const earlyArrival = row('loop', '44:00', '48:00');
  const lateArrival = row('loop', '49:00', '53:00');
  const unrelated = row('another', '44:00', '48:00');
  const matched = throughArrivalRows([early, late], [lateArrival, unrelated, earlyArrival], station.id);
  assert.equal(matched.get(departureKey(early)), earlyArrival);
  assert.equal(matched.get(departureKey(late)), lateArrival);
});

test('uses the arrival board before the trip lookup and expires an omitted forecast after one minute', async t => {
  let now = at('45:00');
  const departure = row('through', '54:00', '57:00');
  let arriving = row('through', '50:00', '57:00', '51:00');
  t.mock.method(Date, 'now', () => now);
  const requests = [];
  t.mock.method(globalThis, 'fetch', async url => {
    requests.push(url);
    if (url.pathname.endsWith('/trip')) return { ok: true, json: async () => ({ trips: [] }) };
    const arrivals = url.searchParams.get('type') === 'arrival';
    const history = url.searchParams.has('datetime');
    return { ok: true, json: async () => ({ stationboard: arrivals ? [arriving] : history ? [] : [departure] }) };
  });
  const lookup = createArrivalLookup();
  const signal = new AbortController().signal;
  const key = departureKey(departure);
  const first = await lookup(station.id, [], 30, signal);
  assert.equal(first.forecasts.get(key).arrival, at('51:00'));
  assert.equal(visibleDepartures(first.departures, at('51:00'), 30, first.forecasts)[0].green, false);
  assert.equal(requests.some(url => url.pathname.endsWith('/trip')), false);

  now = at('45:30');
  arriving = row('through', '50:00', '57:00', '52:00');
  const revised = await lookup(station.id, first.departures, 30, signal);
  assert.equal(revised.forecasts.get(key).arrival, at('52:00'));

  now = at('46:00');
  arriving = row('through', '50:00', '57:00');
  const missing = await lookup(station.id, revised.departures, 30, signal);
  assert.equal(missing.forecasts.get(key).arrival, at('52:00'));
  now = at('46:30');
  const expired = await lookup(station.id, missing.departures, 30, signal);
  assert.equal(expired.forecasts.has(key), false);
});

test('a cancellation of the matched arrival clears its forecast even when its onward calls disappear', async t => {
  let now = at('45:00');
  const departure = row('through', '53:00', '56:00');
  let arrivals = [row('through', '49:00', '56:00', '50:00')];
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async url => ({
    ok: true,
    json: async () => ({
      stationboard: url.searchParams.get('type') === 'arrival' ? arrivals : [departure],
    }),
  }));
  const lookup = createArrivalLookup();
  const signal = new AbortController().signal;
  const key = departureKey(departure);
  const first = await lookup(station.id, [], 30, signal);
  assert.equal(first.forecasts.get(key).arrival, at('50:00'));

  now = at('45:30');
  arrivals = [{ ...arrivals[0], cancelled: true, passList: [] }];
  const withdrawn = await lookup(station.id, first.departures, 30, signal);
  assert.equal(withdrawn.forecasts.get(key).cancelled, true);
  assert.equal(visibleDepartures(withdrawn.departures, at('50:00'), 30, withdrawn.forecasts)[0].green, false);

  now = at('46:00');
  arrivals = [];
  const omitted = await lookup(station.id, withdrawn.departures, 30, signal);
  assert.equal(omitted.forecasts.get(key).cancelled, true);
});
