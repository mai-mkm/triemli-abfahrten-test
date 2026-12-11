import assert from 'node:assert/strict';
import test from 'node:test';
import {createArrivalLookup} from '../ojp/js/application/arrival-lookup.js';
import {applyZvvStatus, createZvvCheck, parseZvvBoard} from '../ojp/js/application/zvv-check.js';
import {departureKey, departureTiming, mergeDepartures, visibleDepartures} from '../ojp/js/domain/departure-board.js';
import {arrivalFromTrip, timestamp} from '../ojp/js/domain/forecast-policy.js';

const station = {id: '8503610'};
const time = value => `2026-12-11T${value}+01:00`;
const ms = value => timestamp(time(value));
const row = (id, departure, fields = {}) => ({
  trip: {id, date: '2026-12-11'}, callOrder: '4', number: '14', agency_id: '3849',
  category: 'T', operator: 'VBZ', stop: {station, departure: time(departure), prognosis: {}},
  ...fields,
});
const notice = (ref, text) => [{type: 'I', txtN: ref}, {type: 'R', txtN: text}];

function sampleZvv(ref, cancelled, stop = '8503610') {
  return parseZvvBoard({Departure: [{date: '2026-12-11', time: '20:53:00', mainMastExtId: stop,
    Notes: {Note: notice(ref, 'Halt entfällt')}, cancelled}]}, station.id);
}

test('rejects a stale OJP prognosis and keeps exact subminute delay distinct from zero or unknown', () => {
  const trip = row('traditional', '21:04:54');
  trip.stop.prognosis.departure = time('20:16:48');
  assert.equal(departureTiming(trip).forecast, NaN);
  assert.equal(departureTiming(trip).departure, ms('21:04:54'));
  assert.equal(departureTiming(trip).delayMs, null);
  trip.stop.prognosis.departure = time('21:05:00');
  assert.equal(departureTiming(trip).delayMs, 6000);
  trip.stop.prognosis.departure = time('21:04:54');
  assert.equal(departureTiming(trip).delayMs, 0);
});

test('keeps distinct replacement and cancelled departures while merging duplicates of the same call', async () => {
  const planned = row('planned-trip', '21:09:00', {cancelled: true});
  const duplicate = row('planned-trip', '21:09:00');
  const additional = row('new-trip', '21:09:00', {unplanned: true});
  const check = createArrivalLookup(async () => ({departures: [planned, duplicate, additional], arrivals: []}),
    {checkZvv: async () => null});
  const board = await check(station.id, [], 30);
  assert.equal(board.departures.length, 2);
  assert.equal(board.departures[0].cancelled, true);
  assert.equal(board.departures[0].statusConflict, true);
  assert.equal(board.departures[1].unplanned, true);
  assert.notEqual(departureKey(planned), departureKey({...planned, callOrder: '8'}));
});

test('only applies the ZVV cancellation to the same journey, minute and station, and accepts a fresh withdrawal', () => {
  const id = 'ch:1:sjyid:100648:plan:bus-33';
  const bus = row(id, '20:53:30', {number: '33'});
  const cancelled = applyZvvStatus(bus, sampleZvv(id, true));
  assert.equal(cancelled.cancelled, true);
  assert.deepEqual(cancelled.notices, ['ZVV: Halt entfällt']);
  assert.equal(applyZvvStatus(bus, sampleZvv(id, false)).cancelled, false);
  assert.equal(applyZvvStatus(bus, sampleZvv(id, true, '8503611')), bus);
  assert.equal(applyZvvStatus(bus, sampleZvv('ch:1:sjyid:100648:plan:another', true)), bus);
});

test('the extra ZVV request is conditional and runs at most once per minute, including a later recheck of a ZVV-only cancellation', async () => {
  const id = 'ch:1:sjyid:100648:plan:bus-33';
  const bus = row(id, '20:53:30', {number: '33'});
  bus.stop.prognosis.departure = time('20:53:30');
  const status = sampleZvv(id, true);
  let count = 0;
  const check = createZvvCheck(async () => {count++; return count === 1 ? status : sampleZvv(id, false);});
  assert.equal(await check(station.id, [bus], ms('20:40:00')), null);
  assert.equal(await check(station.id, [{...bus, deviation: true}], ms('20:40:10')), status);
  assert.equal(await check(station.id, [bus], ms('20:41:09')), status);
  assert.equal(count, 1);
  const fresh = await check(station.id, [bus], ms('20:41:10'));
  assert.equal(count, 2);
  assert.equal(applyZvvStatus(bus, fresh).cancelled, false);
});

test('uses the previous departure estimate only at the exact call of the same trip', () => {
  const train = row('through', '20:10:12');
  const calls = [
    {stationId: '8587348', order: '3', departure: time('20:07:00'), estimatedDeparture: time('20:07:48')},
    {stationId: station.id, order: '4', departure: time('20:10:12'), arrival: time('20:09:00')},
    {stationId: station.id, order: '7', departure: time('20:44:00'), arrival: time('20:43:00')},
  ];
  assert.equal(arrivalFromTrip(calls, train, station.id), ms('20:09:48'));
  assert.equal(arrivalFromTrip(calls, {...train, callOrder: '7'}, station.id), NaN);
});

test('requests nearby trip details in the background only once and uses the resulting arrival', async t => {
  let now = ms('20:08:30');
  t.mock.method(Date, 'now', () => now);
  const train = row('through-test', '20:10:12');
  const calls = [
    {stationId: '8587348', order: '3', departure: time('20:07:00'), estimatedDeparture: time('20:07:48')},
    {stationId: station.id, order: '4', departure: time('20:10:12'), arrival: time('20:09:00')},
  ];
  let count = 0;
  let finish;
  const result = new Promise(resolve => { finish = resolve; });
  const lookup = createArrivalLookup(async () => ({departures: [train], arrivals: []}), {
    checkZvv: async () => null,
    readTrip: () => { count++; return result; },
  });
  const first = await lookup(station.id, [], 30);
  const key = departureKey(train);
  assert.equal(first.forecasts.get(key).cancelled, true);
  finish(calls);
  await result;
  now = ms('20:08:40');
  const latest = await lookup(station.id, first.departures, 30);
  assert.equal(latest.forecasts.get(key).arrival, ms('20:09:48'));
  assert.equal(count, 1);
});

test('holds an omitted departure through the final minute and zero, and clears an abandoned future entry', () => {
  const close = row('held-now', '20:11:00');
  const later = row('held-later', '20:20:00');
  const held = mergeDepartures([close,later], [], ms('20:10:10'));
  assert.equal(held.length, 2);
  assert.equal(visibleDepartures(held, ms('20:11:09'), 30, new Map())[0].minutes, 0);
  assert.equal(visibleDepartures(held, ms('20:11:10'), 30, new Map()).length, 0);
});

test('keeps a conflicted trip neutral and an inferred terminal arrival from turning green thirteen minutes early', () => {
  const tram = row('traversal', '20:53:30');
  const key = departureKey(tram);
  const prediction = new Map([[key, {arrival: ms('20:39:56'), inferredTurnaround: true}]]);
  assert.equal(visibleDepartures([tram], ms('20:40:00'), 30, prediction)[0].green, false);
  assert.equal(visibleDepartures([tram], ms('20:52:31'), 30, prediction)[0].green, true);
  const contested = {...tram, statusConflict: true};
  assert.equal(visibleDepartures([contested], ms('20:53:00'), 30, prediction)[0].green, false);
});
