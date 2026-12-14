import {destinationName, stationName} from '../domain/station-names.js?v=20261214-stations';

const OJP_NS = 'http://www.vdv.de/ojp';
const SIRI_NS = 'http://www.siri.org.uk/siri';
const XML_ENTITIES = {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;'};
const DEFAULT_OPERATORS = {11: 'SBB', 78: 'SZU', 801: 'PostAuto', 849: 'VBZ', 3849: 'VBZ'};

function escapeXml(value) {
  return String(value).replace(/[&<>"']/g, char => XML_ENTITIES[char]);
}

function stopPlaceRef(id) {
  return /^85\d{5}$/.test(id) ? `ch:1:sloid:${Number(id) - 8500000}` : id;
}

function stationId(ref) {
  const swiss = /^ch:1:sloid:(\d+)(?::.*)?$/.exec(ref);
  if (!swiss) return ref;
  const number = Number(swiss[1]);
  return number < 100000 ? String(8500000 + number) : `ch:1:sloid:${number}`;
}

function envelope(service, now, body) {
  const time = `<siri:RequestTimestamp>${now.toISOString()}</siri:RequestTimestamp>`;
  return `<OJP xmlns="${OJP_NS}" xmlns:siri="${SIRI_NS}" version="2.0"><OJPRequest><siri:ServiceRequest>
    ${time}<siri:RequestorRef>Triemli-Abfahrten-OJP</siri:RequestorRef><${service}>${time}${body}</${service}>
  </siri:ServiceRequest></OJPRequest></OJP>`;
}

export function stopEventRequest(id, start, count, event, now) {
  return envelope('OJPStopEventRequest', now, `
    <Location><PlaceRef><StopPlaceRef>${escapeXml(stopPlaceRef(id))}</StopPlaceRef></PlaceRef>
      <DepArrTime>${start.toISOString()}</DepArrTime></Location>
    <Params><NumberOfResults>${count}</NumberOfResults><StopEventType>${event}</StopEventType>
      <IncludePreviousCalls>false</IncludePreviousCalls><IncludeOnwardCalls>false</IncludeOnwardCalls>
      <UseRealtimeData>explanatory</UseRealtimeData></Params>`);
}

export function locationRequest({query, x, y}, now) {
  let input;
  if (query && /^(?:\d{7}|ch:1:sloid:\d+)$/.test(query)) {
    input = `<PlaceRef><StopPlaceRef>${escapeXml(stopPlaceRef(query))}</StopPlaceRef></PlaceRef>`;
  } else if (query) {
    input = `<InitialInput><Name>${escapeXml(query)}</Name></InitialInput>`;
  } else {
    input = `<InitialInput><GeoRestriction><Circle><Center>
      <siri:Longitude>${escapeXml(y)}</siri:Longitude><siri:Latitude>${escapeXml(x)}</siri:Latitude>
      </Center><Radius>2000</Radius></Circle></GeoRestriction></InitialInput>`;
  }
  return envelope('OJPLocationInformationRequest', now, `${input}
    <Restrictions><Type>stop</Type><NumberOfResults>20</NumberOfResults></Restrictions>`);
}

export function tripInfoRequest({id, date}, now) {
  return envelope('OJPTripInfoRequest', now, `
    <JourneyRef>${escapeXml(id)}</JourneyRef><OperatingDayRef>${escapeXml(date)}</OperatingDayRef>
    <Params><UseRealtimeData>explanatory</UseRealtimeData></Params>`);
}

function child(node, name) {
  return node && Array.from(node.children).find(element => element.localName === name);
}

function children(node, name) {
  return node ? Array.from(node.children).filter(element => element.localName === name) : [];
}

function nested(node, path) {
  return path.split('/').reduce(child, node);
}

function text(node, ...paths) {
  for (const path of paths) {
    const value = nested(node, path)?.textContent?.trim();
    if (value) return value;
  }
  return null;
}

function flag(node, directory) {
  return directory.some(name => /^(true|1)$/i.test(text(node, name) || ''));
}

function delivery(raw, kind) {
  const doc = new DOMParser().parseFromString(raw, 'application/xml');
  if (doc.getElementsByTagNameNS('*', 'parsererror').length) throw new Error('Ungültige Antwort von OJP 2.0');
  const result = doc.getElementsByTagNameNS('*', kind)[0];
  if (!result) throw new Error('OJP 2.0 lieferte keine passende Antwort');
  const error = child(result, 'ErrorCondition');
  if (text(result, 'Status') === 'false' || error) {
    if (Array.from(error?.children ?? []).some(node => node.localName.includes('NoResult'))
      || /no result|keine ergebnis/i.test(text(error, 'Description') || '')) return null;
    throw new Error('OJP 2.0 konnte die Abfrage nicht bearbeiten');
  }
  return result;
}

export function parseLocations(raw, directory = {}) {
  const result = delivery(raw, 'OJPLocationInformationDelivery');
  const stations = new Map();
  for (const row of children(result, 'PlaceResult')) {
    const place = child(row, 'Place');
    const stop = child(place, 'StopPlace');
    const ref = text(stop, 'StopPlaceRef');
    const id = stationId(ref);
    const name = stationName(directory, id, text(stop, 'StopPlaceName/Text') || text(place, 'Name/Text'));
    if (!ref || !name) continue;
    const latitude = text(place, 'GeoPosition/Latitude');
    const longitude = text(place, 'GeoPosition/Longitude');
    const coordinate = latitude && longitude && Number.isFinite(+latitude) && Number.isFinite(+longitude)
      ? {x: +latitude, y: +longitude} : null;
    stations.set(id, {id, name, coordinate});
  }
  return [...stations.values()];
}

function cancelled(event, service, call, timing) {
  const stopFlags = ['Cancelled', 'Cancellation', 'NotServicedStop'];
  return flag(event, stopFlags) || flag(service, stopFlags) || flag(call, stopFlags) || flag(timing, stopFlags)
    || /^cancell?ed$/i.test(text(timing, 'Status', 'ArrivalStatus', 'DepartureStatus') || '');
}

function statusMessages(result) {
  const messages = new Map();
  for (const situation of result?.getElementsByTagNameNS('*', 'PtSituationElement') ?? []) {
    const number = text(situation, 'SituationNumber');
    const message = text(situation, 'Description/Text', 'Description', 'Summary/Text', 'Summary');
    if (number && message) messages.set(number, message);
  }
  return messages;
}

function affectedMessages(event, messages) {
  if (!messages.size) return [];
  const refs = Array.from(event.getElementsByTagNameNS('*', 'SituationFullRef'));
  return [...new Set(refs.map(ref => messages.get(text(ref, 'SituationNumber'))).filter(Boolean))];
}

export function parseTripInfo(raw, trip) {
  for (const result of children(delivery(raw, 'OJPTripInfoDelivery'), 'TripInfoResult')) {
    const service = child(result, 'Service');
    if (text(service, 'JourneyRef') !== trip.id || text(service, 'OperatingDayRef') !== trip.date) continue;
    return Array.from(result.children)
      .filter(call => ['PreviousCall', 'CurrentCall', 'CallAtStop', 'OnwardCall'].includes(call.localName))
      .map(node => {
        const call = child(node, 'CallAtStop') || node;
        return {
          stationId: stationId(text(call, 'StopPointRef')),
          order: text(call, 'Order'),
          arrival: text(call, 'ServiceArrival/TimetabledTime'),
          departure: text(call, 'ServiceDeparture/TimetabledTime'),
          estimatedArrival: text(call, 'ServiceArrival/EstimatedTime'),
          estimatedDeparture: text(call, 'ServiceDeparture/EstimatedTime'),
          cancelled: cancelled(result, service, call, child(call, 'ServiceDeparture')),
        };
      });
  }
  return [];
}

export function parseBoard(raw, station, type, operators = {}, directory = {}) {
  const result = delivery(raw, 'OJPStopEventDelivery');
  const entries = children(result, 'StopEventResult');
  const messages = statusMessages(result);
  const rows = [];
  for (const entry of entries) {
    const event = child(entry, 'StopEvent');
    const service = child(event, 'Service');
    const call = nested(event, 'ThisCall/CallAtStop');
    const timing = child(call, type === 'arrival' ? 'ServiceArrival' : 'ServiceDeparture');
    const planned = text(timing, 'TimetabledTime');
    const ref = text(service, 'JourneyRef');
    const date = text(service, 'OperatingDayRef');
    const point = text(call, 'StopPointRef');
    if (!planned || !ref || !date || !point) continue;
    const callStation = {id: station, name: stationName(directory, station, text(call, 'StopPointName/Text') || station)};
    const operatorRef = text(service, 'OperatorRef') || '';
    const agency = operatorRef.split(':').at(-1);
    const mode = text(service, 'Mode/PtMode');
    const order = text(call, 'Order') || point;
    const destination = text(service, 'DestinationStopPointRef');
    const endsHere = destination === point;
    const number = text(service, 'PublicCode', 'PublishedServiceName/Text', 'TrainNumber') || '';
    rows.push({
      trip: {id: ref, date}, callOrder: order, lineRef: text(service, 'LineRef'),
      startsHere: text(service, 'OriginStopPointRef') === point || order === '1', endsHere,
      vehicleRef: text(service, 'VehicleRef'),
      deviation: flag(service, ['Deviation']) || flag(event, ['Deviation']),
      unplanned: flag(service, ['Unplanned']) || flag(event, ['Unplanned']),
      noBoarding: type === 'departure' && flag(call, ['NoBoardingAtStop']),
      notices: affectedMessages(event, messages),
      operator: DEFAULT_OPERATORS[agency] || operators[agency] || operatorRef,
      agency_id: agency || null,
      category: text(service, 'ProductCategory/ShortName/Text', 'Mode/ShortName/Text') || mode,
      number, name: text(service, 'PublishedServiceName/Text') || number,
      trainNumber: mode === 'rail' ? text(service, 'TrainNumber') : null,
      to: destinationName(directory, stationId(destination), text(service, 'DestinationText/Text')),
      cancelled: cancelled(event, service, call, timing),
      stop: {
        station: callStation, departure: planned,
        platform: text(call, 'PlannedQuay/Text'),
        prognosis: {departure: text(timing, 'EstimatedTime'), platform: text(call, 'EstimatedQuay/Text')},
      },
      passList: endsHere ? [{station: callStation}] : [],
    });
  }
  return {rows, count: entries.length};
}
