import { expect } from 'chai';
import request from 'supertest';
import { startTestDB, stopTestDB, app } from './setup.js';
import Booking from '../src/models/booking.model.js';
import Customer from '../src/models/customer.model.js';
import Driver from '../src/models/driver.model.js';
import Supplier from '../src/models/supplier.model.js';
import User from '../src/models/user.model.js';

const uniq = () => `${Date.now()}${Math.floor(Math.random() * 100000)}`;

// C8 (A1): GET /bookings is scoped for non-staff roles.
// customer -> own bookings; driver -> assigned bookings; supplier -> bookings of their supplier.
// Staff keep the unscoped list. Client-supplied customerId/driverId cannot widen the scope.
describe('GET /bookings list scope (C8)', function () {
  let customerA;
  let customerB;
  let driverAssigned;
  let driverOther;
  let supplierOwn;
  let supplierOther;
  let bookingA;
  let bookingB;
  let bookingUnassigned;
  let bookingAssignedToDriver;
  let bookingOfSupplier;
  let bookingOtherDriver;
  let authCustomerA;
  let authCustomerB;
  let authDriver;
  let authDriverOther;
  let authSupplier;

  const baseBooking = (overrides) => ({
    bookingId: `BKLIST${uniq()}`,
    pickup: { city: 'CityA', address: 'Addr', location: { type: 'Point', coordinates: [77.5946, 12.9716] } },
    drop: { city: 'CityB', address: 'Addr', location: { type: 'Point', coordinates: [77.7046, 12.9716] } },
    materialType: 'FMCG',
    weight: { value: 1, unit: 'tons' },
    truckTypeNeeded: '17ft',
    bodyType: 'open',
    advanceRequired: 0,
    loadDate: new Date(),
    loadTime: '10:00',
    status: 'created',
    ...overrides,
  });

  before(async function () {
    await startTestDB();

    const uA = await User.create({ role: 'customer', status: 'active', phone: `+15571${uniq().slice(-6)}` });
    customerA = await Customer.create({ user: uA._id, companyName: 'A Co' });
    authCustomerA = `Bearer ${uA.generateAccessToken()}`;

    const uB = await User.create({ role: 'customer', status: 'active', phone: `+15572${uniq().slice(-6)}` });
    customerB = await Customer.create({ user: uB._id, companyName: 'B Co' });
    authCustomerB = `Bearer ${uB.generateAccessToken()}`;

    const uD = await User.create({ role: 'driver', status: 'active', phone: `+15573${uniq().slice(-6)}` });
    driverAssigned = await Driver.create({ user: uD._id, name: 'Assigned', licenseNumber: `PENDING_${uD._id}` });
    authDriver = `Bearer ${uD.generateAccessToken()}`;

    const uDO = await User.create({ role: 'driver', status: 'active', phone: `+15574${uniq().slice(-6)}` });
    driverOther = await Driver.create({ user: uDO._id, name: 'Other', licenseNumber: `PENDING_${uDO._id}` });
    authDriverOther = `Bearer ${uDO.generateAccessToken()}`;

    const uS = await User.create({ role: 'supplier', status: 'active', phone: `+15575${uniq().slice(-6)}` });
    supplierOwn = await Supplier.create({ user: uS._id, supplierType: 'company', phone: `+15576${uniq().slice(-6)}`, displayName: 'Own Supplier' });
    authSupplier = `Bearer ${uS.generateAccessToken()}`;

    const uSO = await User.create({ role: 'supplier', status: 'active', phone: `+15577${uniq().slice(-6)}` });
    supplierOther = await Supplier.create({ user: uSO._id, supplierType: 'company', phone: `+15578${uniq().slice(-6)}`, displayName: 'Other Supplier' });

    bookingA = await Booking.create(baseBooking({ customer: customerA._id }));
    bookingB = await Booking.create(baseBooking({ customer: customerB._id }));
    bookingUnassigned = await Booking.create(baseBooking({ customer: customerB._id, driver: null }));
    bookingAssignedToDriver = await Booking.create(baseBooking({ customer: customerB._id, driver: driverAssigned._id }));
    bookingOfSupplier = await Booking.create(baseBooking({ customer: customerB._id, supplierEntity: supplierOwn._id }));
    bookingOtherDriver = await Booking.create(baseBooking({ customer: customerB._id, supplierEntity: supplierOther._id, driver: driverOther._id }));
  });

  after(async function () {
    await stopTestDB();
  });

  const idsIn = (body) => JSON.stringify(body);

  it('customer sees their own booking', async function () {
    const res = await request(app).get('/api/v1/bookings').set('Authorization', authCustomerA);
    expect(res.status).to.equal(200);
    expect(idsIn(res.body)).to.include(String(bookingA._id));
  });

  it('customer does not see another customer booking', async function () {
    const res = await request(app).get('/api/v1/bookings').set('Authorization', authCustomerA);
    expect(idsIn(res.body)).to.not.include(String(bookingB._id));
  });

  it('customer cannot widen the list with a client-supplied customerId', async function () {
    const res = await request(app)
      .get(`/api/v1/bookings?customerId=${customerB._id}`)
      .set('Authorization', authCustomerA);
    expect(res.status).to.equal(200);
    expect(idsIn(res.body)).to.not.include(String(bookingB._id));
  });

  it('driver sees bookings assigned to them', async function () {
    const res = await request(app).get('/api/v1/bookings').set('Authorization', authDriver);
    expect(res.status).to.equal(200);
    expect(idsIn(res.body)).to.include(String(bookingAssignedToDriver._id));
  });

  it('driver sees open indents and does not see another driver trip', async function () {
    const res = await request(app).get('/api/v1/bookings').set('Authorization', authDriver);
    expect(idsIn(res.body)).to.include(String(bookingUnassigned._id));
    expect(idsIn(res.body)).to.not.include(String(bookingOtherDriver._id));
  });

  it('driver cannot widen the list with a client-supplied driverId', async function () {
    const res = await request(app)
      .get(`/api/v1/bookings?driverId=${driverOther._id}`)
      .set('Authorization', authDriver);
    expect(res.status).to.equal(200);
    expect(idsIn(res.body)).to.not.include(String(bookingOtherDriver._id));
    expect(idsIn(res.body)).to.not.include(String(bookingAssignedToDriver._id));
  });

  it('supplier sees its own supplier-entity bookings and open indents, not other companies trips', async function () {
    const res = await request(app).get('/api/v1/bookings').set('Authorization', authSupplier);
    expect(res.status).to.equal(200);
    expect(idsIn(res.body)).to.include(String(bookingOfSupplier._id));
    expect(idsIn(res.body)).to.include(String(bookingUnassigned._id));
    expect(idsIn(res.body)).to.not.include(String(bookingOtherDriver._id));
  });

  it('a second driver sees only their own assignments', async function () {
    const res = await request(app).get('/api/v1/bookings').set('Authorization', authDriverOther);
    expect(idsIn(res.body)).to.not.include(String(bookingAssignedToDriver._id));
  });
});
