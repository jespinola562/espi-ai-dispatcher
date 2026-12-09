// Sunnybrook v2 /public-api/v2/shipment shape (synthetic values).
const test = require('node:test'); const assert = require('node:assert');
const { normShipment, extractRecords } = require('../lib/normalize');
const stop = (type, n, city, st, zip, extra) => ({ stopNumber: n, stopType: type, location: { locationName: 'X', locationAddress1: '1 Main', locationCity: city, locationState: st, locationPostalCode: zip }, utc: {}, ...extra });
const ship = (id, status, extra = {}) => ({
  shipmentDetails: { shipmentId: id, status, equipmentType: 'VAN', trailerLength: '53.00', weight: '40000.00', customerMiles: 420.2, description: 'dry groceries', beginningBuyRate: null, maxBuyRate: null, ...extra },
  shipmentRequirements: {}, stops: [
    stop('Shipper', 1, 'Fairfield', 'CA', '94533', { readyDate: '2026-12-14', shipByDate: '2026-12-14', appointmentDate: '2026-12-14 13:30:00', fcfsStart: '13:30', fcfsEnd: '13:30' }),
    stop('Receiver', 2, 'San Bernardino', 'CA', '92408', { deliveryAvailableDate: '2026-12-15', mustDeliverDate: '2026-12-15', appointmentDate: '2026-12-15 07:00:00', fcfsStart: '07:00', fcfsEnd: '07:00' })],
});
test('v2 shipment fields map correctly', () => {
  const s = normShipment(ship(2850, 'active'));
  assert.equal(s.shipmentId, '2850'); assert.equal(s.status, 'active'); assert.equal(s.equipment, 'VAN'); assert.equal(s.trailerLength, 53);
  assert.deepEqual([s.origin.city, s.origin.state, s.origin.zip, s.origin.date, s.origin.time], ['Fairfield', 'CA', '94533', '2026-12-14', '13:30']);
  assert.deepEqual([s.destination.city, s.destination.date, s.destination.time], ['San Bernardino', '2026-12-15', '07:00']);
  assert.equal(s.commodity, 'dry groceries'); assert.equal(s.weight, 40000); assert.equal(s.beginningBuyRate, null);
});
test('FCFS window without appointment', () => {
  const raw = ship(2869, 'active'); delete raw.stops[0].appointmentDate; raw.stops[0].fcfsStart = '06:00'; raw.stops[0].fcfsEnd = '23:00';
  const s = normShipment(raw);
  assert.equal(s.origin.date, '2026-12-14'); assert.equal(s.origin.time, '06:00'); assert.equal(s.origin.timeEnd, '23:00');
});
test('carrier on v2 shipment + paged wrapper + equipment names', () => {
  const r = ship(2800, 'payment processing'); r.carrier = { carrierInfo: { carrierId: 309, carrierName: 'X', mcNumber: '1' } };
  const meta = { reportedTotals: [] };
  const { records } = extractRecords([{ data: [r], perPage: '500', page: '1', total: 1 }, { data: [], perPage: '500', page: '2', total: 1 }], meta);
  assert.equal(records.length, 1); assert.deepEqual(meta.reportedTotals, [1, 1]);
  assert.equal(normShipment(records[0]).assignedCarrierId, '309');
  const eq = t => normShipment(ship(1, 'active', { equipmentType: t })).equipment;
  assert.equal(eq('VAN-LIFTGATE'), 'VAN'); assert.equal(eq('SPRINTER VAN'), 'SPRINTER'); assert.equal(eq('FLATBED HOTSHOT'), 'HOTSHOT'); assert.equal(eq('STEP OR DROP DECK'), 'STEPDECK');
});
