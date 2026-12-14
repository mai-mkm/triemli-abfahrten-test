import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {destinationName, stationName} from '../ojp/js/domain/station-names.js';

const directory = JSON.parse(readFileSync(new URL('../ojp/data/station-names.json', import.meta.url)));

test('uses the same station names as the first test app by station ID', () => {
  assert.equal(stationName(directory, '8503610', 'Zürich, Triemli'), 'Zürich, Triemliplatz');
  assert.equal(stationName({}, '8503610', 'Zürich, Triemli'), 'Zürich, Triemliplatz');
  assert.equal(stationName(directory, '8503054', 'Triemli'), 'Zürich Triemli');
  assert.equal(stationName(directory, '8503368', 'Rufi, Maseltrangen'), 'Maseltrangen, Dörfli');
  assert.equal(stationName(directory, '8589766', 'Luzern, Allmend/Messe'), 'Luzern Allmend/Messe, Bahnhof');
  assert.equal(stationName(directory, 'unknown', 'OJP-Name'), 'OJP-Name');
});

test('matches shortened OJP destinations to their registered station', () => {
  for (const [id, label, official] of [
    ['8573710', 'Bahnhof Wiedikon', 'Zürich Wiedikon, Bahnhof'],
    ['8591062', 'Bahnhof Oerlikon Nord', 'Zürich Oerlikon, Bahnhof Nord'],
    ['8572744', 'Muri', 'Muri AG, Bahnhof'],
    ['8502758', 'Hausen am Albis, Post', 'Hausen a.A., Post'],
    ['8573178', 'Affoltern a.A., Bhf.', 'Affoltern a.A., Bahnhof'],
    ['8503610', 'Zürich, Triemli', 'Zürich, Triemliplatz'],
    ['8503610', 'Triemliplatz', 'Zürich, Triemliplatz'],
    ['8503054', 'Zürich Triemli', 'Zürich Triemli'],
    ['8503368', 'Rufi, Maseltrangen', 'Maseltrangen, Dörfli'],
    ['8589766', 'Luzern, Allmend/Messe', 'Luzern Allmend/Messe, Bahnhof'],
    ['8592708', 'Chêne-Bourg, gare-Place', 'Chêne-Bourg, gare'],
  ]) {
    assert.equal(destinationName(directory, id, label), official);
  }
});

test('preserves the passenger destination if the reference points to another stop', () => {
  assert.equal(destinationName(directory, '8503000', 'Luzern'), 'Luzern');
  assert.equal(destinationName(directory, '8503424', 'Thayngen'), 'Thayngen');
  assert.equal(destinationName(directory, '8503000', 'Luzern via Zürich HB'), 'Luzern via Zürich HB');
  assert.equal(destinationName(directory, '8503368', 'Rufi, Maseltrangen via Kaltbrunn'), 'Rufi, Maseltrangen via Kaltbrunn');
});
