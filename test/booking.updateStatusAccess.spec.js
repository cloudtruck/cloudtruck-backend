import { expect } from 'chai';
import request from 'supertest';
import { startTestDB, stopTestDB, app } from './setup.js';
import Booking from '../src/models/booking.model.js';
import Customer from '../src/models/customer.model.js';
import Driver from '../src/models/driver.model.js';
import Permission from '../src/models/permission.model.js';
import Staff from '../src/models/staff.model.js';
import Supplier from '../src/models/supplier.model.js';
import User from '../src/models/user.model.js';

const uniq = () => `${Date.now()}${Math.floor(Math.random() * 100000)}`;

// PATCH /bookings/:id/status: the supplier the trip belongs to and the assigned driver may
// move the trip; other suppliers and drivers get 403 and the booking stays unchanged.
describe('PATCH /bookings/:id/status access', function () {
  let customerId;
  let supplierAuth;
  let otherSupplierAuth;
  let driverAuth;
  let otherDriverAuth;
  let staffUpdateAuth;
  let staffNoUpdateAuth;
  let supplierId;
  let driverId;

  // reached-pickup -> loaded avoids the FreightTiger call made on driver-en-route.
  const freshBooking = (overrides) => Booking.create({
    bookingId: `BKST${uniq()}`,
    customer: customerId,
    pickup: { city: 'CityA', address: 'Addr', location: { type: 'Point', coordinates: [77.5946, 12.9716] } },
    drop: { city: 'CityB', address: 'Addr', location: { type: 'Point', coordinates: [77.7046, 12.9716] } },
    materialType: 'FMCG',
    weight: { value: 1, unit: 'tons' },
    truckTypeNeeded: '17ft',
    bodyType: 'open',
    advanceRequired: 0,
    loadDate: new Date(),
    loadTime: '10:00',
    status: 'reached-pickup',
    ...overrides,
  });

  const patchStatus = (bookingId, auth) => request(app)
    .patch(`/api/v1/bookings/${bookingId}/status`)
    .set('Authorization', auth)
    .send({ status: 'loaded' });

  const makeSupplier = async (prefix) => {
    const user = await User.create({ role: 'supplier', status: 'active', phone: `+${prefix}${uniq().slice(-6)}` });
    const supplier = await Supplier.create({
      user: user._id, supplierType: 'company', phone: user.phone, displayName: `Co ${uniq()}`,
    });
    return { auth: `Bearer ${user.generateAccessToken()}`, id: supplier._id };
  };

  const makeDriver = async (prefix) => {
    const user = await User.create({ role: 'driver', status: 'active', phone: `+${prefix}${uniq().slice(-6)}` });
    const driver = await Driver.create({ user: user._id, name: 'Driver', licenseNumber: `PENDING_${user._id}` });
    return { auth: `Bearer ${user.generateAccessToken()}`, id: driver._id };
  };

  before(async function () {
    await startTestDB();
    const customerUser = await User.create({ role: 'customer', status: 'active', phone: `+15601${uniq().slice(-6)}` });
    customerId = (await Customer.create({ user: customerUser._id, companyName: 'Cust' }))._id;

    ({ auth: supplierAuth, id: supplierId } = await makeSupplier('15602'));
    ({ auth: otherSupplierAuth } = await makeSupplier('15603'));
    ({ auth: driverAuth, id: driverId } = await makeDriver('15604'));
    ({ auth: otherDriverAuth } = await makeDriver('15605'));

    const updatePerm = await Permission.findOneAndUpdate(
      { key: 'booking.update' },
      { key: 'booking.update', name: 'booking.update', resource: 'booking', action: 'update', isActive: true },
      { upsert: true, new: true }
    );
    const makeStaff = async (permissions) => {
      const user = await User.create({ role: 'staff', status: 'active' });
      await Staff.create({ user: user._id, name: `Staff ${uniq()}`, permissions });
      return `Bearer ${user.generateAccessToken()}`;
    };
    staffUpdateAuth = await makeStaff([updatePerm._id]);
    staffNoUpdateAuth = await makeStaff([]);
  });

  after(async function () {
    await stopTestDB();
  });

  it('allows the supplier the trip belongs to', async function () {
    const booking = await freshBooking({ supplierEntity: supplierId });
    const res = await patchStatus(booking._id, supplierAuth);
    expect(res.status).to.equal(200);
    expect((await Booking.findById(booking._id).lean()).status).to.equal('loaded');
  });

  it('denies another supplier with 403 and leaves the booking unchanged', async function () {
    const booking = await freshBooking({ supplierEntity: supplierId });
    const res = await patchStatus(booking._id, otherSupplierAuth);
    expect(res.status).to.equal(403);
    expect((await Booking.findById(booking._id).lean()).status).to.equal('reached-pickup');
  });

  it('denies a supplier whose driver is on a trip booked to another company', async function () {
    const { auth: otherAuth, id: otherId } = await makeSupplier('15606');
    const { id: employeeId } = await makeDriver('15607');
    await Driver.updateOne({ _id: employeeId }, { supplierOwner: otherId });
    const booking = await freshBooking({ supplierEntity: supplierId, driver: employeeId });
    const res = await patchStatus(booking._id, otherAuth);
    expect(res.status).to.equal(403);
    expect((await Booking.findById(booking._id).lean()).status).to.equal('reached-pickup');
  });

  it('allows the assigned driver', async function () {
    const booking = await freshBooking({ driver: driverId });
    const res = await patchStatus(booking._id, driverAuth);
    expect(res.status).to.equal(200);
  });

  it('denies a driver not assigned to the trip with 403', async function () {
    const booking = await freshBooking({ driver: driverId });
    const res = await patchStatus(booking._id, otherDriverAuth);
    expect(res.status).to.equal(403);
    expect((await Booking.findById(booking._id).lean()).status).to.equal('reached-pickup');
  });

  it('allows staff with booking.update on any trip', async function () {
    const booking = await freshBooking({ supplierEntity: supplierId });
    const res = await patchStatus(booking._id, staffUpdateAuth);
    expect(res.status).to.equal(200);
  });

  it('denies staff without booking.update with 403', async function () {
    const booking = await freshBooking({ supplierEntity: supplierId });
    const res = await patchStatus(booking._id, staffNoUpdateAuth);
    expect(res.status).to.equal(403);
    expect((await Booking.findById(booking._id).lean()).status).to.equal('reached-pickup');
  });

  // Cancelling goes through POST /:id/cancel (owning customer or staff with booking.cancel).
  it('denies the trip\'s own supplier and driver cancelling via the status route', async function () {
    const booking = await freshBooking({ supplierEntity: supplierId, driver: driverId });
    for (const auth of [supplierAuth, driverAuth]) {
      const res = await request(app)
        .patch(`/api/v1/bookings/${booking._id}/status`)
        .set('Authorization', auth)
        .send({ status: 'cancelled' });
      expect(res.status).to.equal(403);
    }
    expect((await Booking.findById(booking._id).lean()).status).to.equal('reached-pickup');
  });

  // requireForBackOffice also guards express-interest: staff/internal need booking.manage.
  it('keeps the booking.manage guard for staff on express-interest', async function () {
    const managePerm = await Permission.findOneAndUpdate(
      { key: 'booking.manage' },
      { key: 'booking.manage', name: 'booking.manage', resource: 'booking', action: 'manage', isActive: true },
      { upsert: true, new: true }
    );
    const staffUser = await User.create({ role: 'staff', status: 'active' });
    await Staff.create({ user: staffUser._id, name: `Manage ${uniq()}`, permissions: [managePerm._id] });
    const manageAuth = `Bearer ${staffUser.generateAccessToken()}`;
    const booking = await freshBooking({ status: 'created' });
    const url = `/api/v1/bookings/${booking._id}/express-interest`;

    const denied = await request(app).post(url).set('Authorization', staffNoUpdateAuth).send({});
    expect(denied.status).to.equal(403);
    expect(denied.body.message).to.include('manage on booking');

    const allowed = await request(app).post(url).set('Authorization', manageAuth).send({});
    expect(allowed.body.message || '').to.not.include('Missing permission');
  });

  // The driver app moves reached-destination -> unloading -> delivered; the trip must stay
  // on the supplier's Active tab while unloading so the Confirm Delivery step is reachable.
  it('lists an unloading trip under the supplier\'s active bookings', async function () {
    const booking = await freshBooking({ supplierEntity: supplierId, status: 'unloading' });
    const res = await request(app)
      .get('/api/v1/suppliers/my-bookings')
      .query({ status: 'active' })
      .set('Authorization', supplierAuth);
    expect(res.status).to.equal(200);
    expect(res.body.data.items.map((b) => String(b._id))).to.include(String(booking._id));
  });

  // The bug the driver app hit: Confirm Delivery skipped unloading and got a 400.
  it('moves a trip reached-destination -> unloading -> delivered for its supplier', async function () {
    const booking = await freshBooking({ supplierEntity: supplierId, status: 'reached-destination' });
    const url = `/api/v1/bookings/${booking._id}/status`;
    const skip = await request(app).patch(url).set('Authorization', supplierAuth).send({ status: 'delivered' });
    expect(skip.status).to.equal(400);
    for (const status of ['unloading', 'delivered']) {
      const res = await request(app).patch(url).set('Authorization', supplierAuth).send({ status });
      expect(res.status, status).to.equal(200);
    }
    expect((await Booking.findById(booking._id).lean()).status).to.equal('delivered');
  });

  it('keeps an unloading trip without an LR in the driver\'s LR-pending list', async function () {
    const booking = await freshBooking({ driver: driverId, status: 'unloading' });
    const res = await request(app)
      .get('/api/v1/bookings/driver-bookings')
      .query({ lrPending: 'true' })
      .set('Authorization', driverAuth);
    expect(res.status).to.equal(200);
    expect(JSON.stringify(res.body.data)).to.include(String(booking._id));
  });
});
