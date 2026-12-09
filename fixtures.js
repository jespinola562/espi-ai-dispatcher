// Synthetic fixtures shaped like the documented Sunnybrook schema. Names are fictional.
const carrier = (id, name, o = {}) => ({
  carrierInfo: { carrierId: id, carrierName: name, carrierLegalName: name + ' LLC', mcNumber: 'MC' + (100000 + id), dotNumber: String(2000000 + id),
    carrierEmail: o.email ?? `dispatch${id}@example.com`, carrierPhoneNumber: o.phone ?? '310555' + String(id).padStart(4, '0'), carrierStateName: 'CA',
    active: o.active ?? true, dnu: o.dnu ?? false, dnuDescription: o.dnuDescription ?? '', internalNotes: o.notes ?? '', rateConfirmationNotes: '',
    federalTaxId: '99-9999999', bankAccountNumber: '000123456789', routingNumber: '121000358' },
  equipment: o.equipment ?? [{ equipmentType: 'VAN', count: 3 }],
  compliance: { agreementOnFile: o.agreement ?? true, safetyRating: o.safety ?? 'Satisfactory' },
  carrierInsurance: { cargo: { coverage: o.cargo ?? '$100,000', expirationDate: o.cargoExp ?? '2027-06-30' }, autoLiability: { coverage: '$1,000,000', expirationDate: '2027-06-30' } },
  contacts: [{ contactType: 'Dispatch', firstName: 'Pat', lastName: 'Lee', primaryPhone: o.phone === '' ? '' : '213555' + String(id).padStart(4, '0'), primaryEmail: `pat${id}@example.com`, primaryContact: true }],
  preferredLanes: [], customPreferredLanes: [{ id: 15 }],
});

const carriers = [
  carrier(1, 'ESPI FREIGHT CORP'),                                       // self -> excluded
  carrier(10, 'ALPHA HAUL'),                                              // 75, vol 10
  carrier(11, 'BRAVO LINES'),                                             // 75, vol 9
  carrier(12, 'CHARLIE EXPRESS'),                                         // 75, vol 0
  carrier(13, 'DELTA TRANSPORT'),                                         // 75, vol 9 (tie with Bravo -> name)
  carrier(14, 'ECHO FREIGHT', { agreement: false }),                     // 70, vol 30 -> volume must NOT beat higher score
  carrier(15, 'FOXTROT CARRIERS', { dnu: true, dnuDescription: 'late twice' }), // DNU, vol 50 -> excluded
  carrier(16, 'GOLF REEFER', { equipment: [{ equipmentType: 'REEFER', count: 2 }] }), // no VAN -> excluded
  carrier(17, 'HOTEL TRUCKING', { active: false }),                      // inactive -> setup bucket
  carrier(18, 'INDIA LOGISTICS', { notes: 'Possible double broker - verify' }), // risk bucket
  carrier(19, 'JULIET MOVERS', { cargo: '$50,000' }),                    // 60
  carrier(20, 'KILO DRAYAGE', { cargoExp: '2026-01-01' }),               // expired -> risk
  carrier(21, 'LIMA VANS', { safety: '', email: '', equipment: [{ equipmentType: 'Dry Van', count: 1 }] }), // 'Dry Van' matches; missing email
  carrier(22, 'MIKE TRANSIT', { equipment: ['VAN'], phone: '' }),        // no phone
];

const stop = (type, city, state, zip, date, extra = {}) => ({ stopType: type, location: { name: extra.name || type + ' Co', address1: extra.address || '100 Main St', city, state, zip }, appointmentDate: date });
const stops = (pDate, dDate) => [
  { stopType: 'Pickup', stopNumber: 1, location: { name: 'Shipper', address1: '6101 Peachtree St', city: 'Commerce', state: 'CA', zip: '90040' }, appointmentDate: pDate },
  { stopType: 'Delivery', stopNumber: 2, location: { name: 'Stater', city: 'San Bernardino', state: 'CA', zip: '92408' }, appointmentDate: dDate },
];

const ship2386 = {
  shipmentId: 2386,
  shipmentDetails: { shipmentId: 2386, status: 'Accounting Review', weight: 11854, pieces: 3127, commodity: 'canned food', customerMiles: 58.67, beginningBuyRate: 350, maxBuyRate: 400, customerName: 'Test Customer' },
  shipmentRequirements: { equipmentType: 'VAN', trailerLength: 53 },
  stops: stops('2026-08-06T08:00:00', '2026-08-06T15:00:00'),
  carrier: { carrierInfo: { carrierId: 10, carrierName: 'ALPHA HAUL' } },
};

let sid = 5000;
const hist = (carrierId, status, n, o, d, eq = 'VAN', date = '2026-05-01') => Array.from({ length: n }, () => ({ shipmentId: ++sid, shipmentDetails: { status, beginningBuyRate: 300, maxBuyRate: 350 }, shipmentRequirements: { equipmentType: eq }, stops: [stop('Pickup', ...o, date), stop('Delivery', ...d, date)], carrier: { carrierInfo: { carrierId } } }));
const COM = ['Commerce', 'CA', '90040'], SB = ['San Bernardino', 'CA', '92408'], FRE = ['Fresno', 'CA', '93706'], LA = ['Los Angeles', 'CA', '90021'],
  LAR = ['Laredo', 'TX', '78045'], ONT = ['Ontario', 'CA', '91761'], DAL = ['Dallas', 'TX', '75201'], VER = ['Vernon', 'CA', '90058'], RIV = ['Riverside', 'CA', '92507'];
const history = [
  ...hist(10, 'Completed', 10, COM, SB),          // ALPHA: same lane x10 -> tier 1
  ...hist(11, 'Accounting Review', 9, FRE, LA),   // BRAVO: dest area match -> tier 2
  ...hist(13, 'Delivered', 9, LAR, ONT),          // DELTA: dest area match -> tier 2
  ...hist(14, 'Completed', 30, LAR, DAL),         // ECHO: other lane -> tier 4
  ...hist(15, 'Completed', 50, COM, SB),          // FOXTROT: DNU -> never called
  ...hist(12, 'Cancelled', 5, COM, SB),           // CHARLIE: only cancelled -> no history
  ...hist(16, 'Completed', 3, COM, SB, 'REEFER'), // GOLF: reefer only -> skipped
  ...hist(17, 'Completed', 2, COM, SB),           // HOTEL: INACTIVE, same lane -> tier 1, flagged
  ...hist(18, 'Completed', 2, COM, SB),           // INDIA: double-broker note -> skipped
  ...hist(20, 'Completed', 1, COM, SB),           // KILO: expired insurance -> tier 1, flagged
  ...hist(21, 'Completed', 1, VER, RIV, 'Dry Van'), // LIMA: same areas -> tier 1
  ...hist(22, 'Completed', 3, COM, SB),           // MIKE: no phone -> skipped
  ship2386,
];
const openLoad = { shipmentId: 2401, shipmentDetails: { status: 'Available', weight: 30000, commodity: 'paper goods', customerMiles: 60, beginningBuyRate: 1100, maxBuyRate: 1250, customerName: 'Secret Customer Inc' }, shipmentRequirements: { equipmentType: 'Van', trailerLength: 53 }, stops: stops('2026-12-10T08:00:00', '2026-12-11T14:00:00') };
history.push(openLoad);
const noPrice = { shipmentId: 2402, shipmentDetails: { status: 'Available', beginningBuyRate: 0, maxBuyRate: null }, shipmentRequirements: { equipmentType: 'VAN' }, stops: stops('2026-12-12', '2026-12-12') };
history.push(noPrice);

function pages(list, size = 25) { const out = []; for (let i = 0; i < list.length; i += size) out.push({ data: list.slice(i, i + size), totalCount: list.length, page: i / size + 1 }); return out; }
const carrierPages = pages(carriers, 5);
carrierPages[1].data.push(carriers[0]); // duplicate across pages
module.exports = { carriers, carrierPages, history, historyPages: pages(history), ship2386 };
