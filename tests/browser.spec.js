import { test, expect } from '@playwright/test';

test('starts without a Google Maps API key and loads departures', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.clear();
  });
  await page.route('https://transport.opendata.ch/v1/stationboard**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      stationboard: [{
        number: '14', category: 'T', to: 'Seebach',
        stop: { departure: new Date(Date.now() + 10 * 60_000).toISOString() }
      }]
    }) })
  );
  await page.route('https://transport.opendata.ch/v1/locations**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"stations":[]}' })
  );
  await page.goto('/');
  await expect(page.locator('#status')).not.toContainText('JavaScript wird gestartet', { timeout: 10000 });
  await expect(page.locator('#board')).toContainText('Seebach', { timeout: 10000 });
  expect(errors).toEqual([]);
  await page.locator('#manualMode').click();
  await expect(page.locator('#manualMode')).toHaveAttribute('aria-selected', 'true');
  await page.locator('#gpsMode').click();
  await expect(page.locator('#gpsMode')).toHaveAttribute('aria-selected', 'true');
  expect(errors).toEqual([]);
});


test('restores the manual tab selection and search text after reload without leaking into GPS', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    if (sessionStorage.getItem('tab-test-seeded')) return;
    sessionStorage.setItem('tab-test-seeded', '1');
    localStorage.clear();
    localStorage.setItem('fahrplan-state-v2', JSON.stringify({
      gps: { selected: { id: '8503610', name: 'Zürich, Triemli' }, stops: [], index: 0 },
      manual: { selected: { id: '8503000', name: 'Zürich HB' }, stops: [], index: 0, manualLocation: 'Zürich HB' }
    }));
  });
  await page.route('https://transport.opendata.ch/v1/stationboard**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"stationboard":[]}' })
  );
  await page.route('https://transport.opendata.ch/v1/locations**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"stations":[]}' })
  );
  await page.goto('/');
  await expect(page.locator('#status')).not.toContainText('JavaScript wird gestartet');
  await page.locator('#manualMode').click();
  await expect(page.locator('#stopSearch')).toHaveValue('Zürich HB');
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('fahrplan-state-v2')).manual.selected.name)).toBe('Zürich HB');
  await page.locator('#gpsMode').click();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('fahrplan-state-v2')).gps.selected.name)).toBe('Zürich, Triemli');
  await page.reload();
  await page.locator('#manualMode').click();
  await expect(page.locator('#stopSearch')).toHaveValue('Zürich HB');
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('fahrplan-state-v2')).manual.selected.name)).toBe('Zürich HB');
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('fahrplan-state-v2')).gps.selected.name)).toBe('Zürich, Triemli');
  expect(errors).toEqual([]);
});

test('shows a green minute countdown, holds zero for ten seconds and shows cancelled times', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  const start = new Date('2026-12-06T10:45:00Z');
  await page.clock.install({ time: new Date(start.getTime() - 60000) });
  await page.clock.pauseAt(start);
  const expectedTrip = {
    trip: { id: 'bus-80', date: '2026-12-06' },
    number: '80', category: 'B', to: 'Triemlispital',
    stop: {
      station: { id: '8503610' }, departure: '2026-12-06T10:46:00Z',
      prognosis: { arrival: '2026-12-06T10:40:00Z', departure: '2026-12-06T10:48:00Z' },
    },
  };
  const cancelledTrip = {
    trip: { id: 'tram-14', date: '2026-12-06' },
    number: '14', category: 'T', to: 'Bahnhofplatz/HB', cancelled: true,
    stop: { departure: '2026-12-06T10:49:00Z' },
  };
  const imminentTram = {
    number: '7', category: 'T', to: 'Wollishofen',
    stop: { departure: '2026-12-06T10:45:30Z', prognosis: { departure: '2026-12-06T10:45:30Z' } },
  };
  let calls = 0;
  await page.route('https://transport.opendata.ch/v1/stationboard**', route => {
    expect(new URL(route.request().url()).searchParams.get('showCancelled')).toBe('1');
    return route.fulfill({ json: { stationboard: ++calls === 1 ? [expectedTrip, cancelledTrip, imminentTram] : [cancelledTrip] } });
  });
  await page.route('https://transport.opendata.ch/v1/locations**', route => route.fulfill({ json: { stations: [] } }));
  await page.route('https://transport.opendata.ch/v1/trip**', route => route.fulfill({
    json: { trips: [{ passList: [
      { station: { id: 'previous' } },
      {
        ...expectedTrip.stop,
        arrival: '2026-12-06T10:45:00Z',
        prognosis: { ...expectedTrip.stop.prognosis, arrival: '2026-12-06T10:47:42Z' },
      },
      { station: { id: 'next' } },
    ] }] },
  }));
  await page.goto('/');
  const bus = page.locator('#board .trip').filter({ hasText: 'Triemlispital' });
  const cancelled = page.locator('#board .trip').filter({ hasText: 'Fällt aus' });
  await expect(bus).toBeVisible();
  await expect(bus.locator('.count.green')).toHaveCount(0);
  await expect(cancelled.locator('.timing-row')).toHaveText('11:49');
  await expect(cancelled.locator('.count')).toHaveText('Fällt aus');
  const tram = page.locator('#board .trip').filter({ hasText: 'Wollishofen' });
  const countdown = tram.locator('.count.green');
  await expect(countdown).toHaveCSS('color', 'rgb(124, 207, 145)');
  await expect(countdown).toHaveText('1′');
  await page.clock.runFor(10000);
  await expect.poll(() => calls).toBeGreaterThan(1);
  await expect(countdown).toHaveText('1′');
  await page.clock.runFor(20000);
  await expect(countdown).toHaveText('0′');
  await page.clock.runFor(9999);
  await expect(countdown).toHaveText('0′');
  await page.clock.runFor(1);
  await expect(tram).toHaveCount(0);

  for (const step of [50000, 50000, 22000]) {
    await page.locator('body').dispatchEvent('pointerdown');
    await page.clock.fastForward(step);
  }
  await expect(bus.locator('.count.green')).toHaveText('1′');
  await expect(bus).not.toContainText('Voraussichtlich am Halt');
  await page.locator('body').dispatchEvent('pointerdown');
  await page.clock.fastForward(59999);
  await expect(bus.locator('.count.green')).toHaveText('1′');
  await page.clock.runFor(1);
  await expect(bus.locator('.count.green')).toHaveText('0′');
  await page.clock.runFor(10000);
  await expect(bus).toHaveCount(0);
});
