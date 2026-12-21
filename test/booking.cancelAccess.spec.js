import { expect } from 'chai';
import request from 'supertest';
import { startTestDB, stopTestDB, makeAuthHeaderForRole, app } from './setup.js';
import Booking from '../src/models/booking.model.js';
import Customer from '../src/models/customer.model.js';
import Driver from '../src/models/driver.model.js';
import Permission from '../src/models/permission.model.js';
import Staff from '../src/models/staff.model.js';
import User from '../src/models/user.model.js';

const uniq = () => `${Date.now()}${Math.floor(Math.random() * 100000)}`;

// C9 (Q8): the owning customer, or staff with booking.cancel, may cancel.
// Other customers, drivers, suppliers, and staff without booking.cancel get 403.
describe('POST /bookings/:id/cancel access (C9)', function () {
  let ownerAuth;
  let otherCustomerAuth;
  let driverAuth;
  let staffNoCancelAuth;
  let staffCancelAuth;
  let booking;
  let ownerCustomerId;

  const bookingFixture = (overrides) => ({
    bookingId: `BKCAN${uniq()}`,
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

    const ownerUser = await User.create({ role: 'customer', status: 'active', phone: `+15581${uniq().slice(-6)}` });
    const owner = await Customer.create({ user: ownerUser._id, companyName: 'OwnerCo' });
    ownerCustomerId = owner._id;
    ownerAuth = `Bearer ${ownerUser.generateAccessToken()}`;

    const otherUser = await User.create({ role: 'customer', status: 'active', phone: `+15582${uniq().slice(-6)}` });
    await Customer.create({ user: otherUser._id, companyName: 'OtherCo' });
    otherCustomerAuth = `Bearer ${otherUser.generateAccessToken()}`;

    const driverUser = await User.create({ role: 'driver', status: 'active', phone: `+15583${uniq().slice(-6)}` });
    await Driver.create({ user: driverUser._id, name: 'Driver', licenseNumber: `PENDING_${driverUser._id}` });
    driverAuth = `Bearer ${driverUser.generateAccessToken()}`;

    // Staff with no booking.cancel permission
    const noCancelUser = await User.create({ role: 'staff', status: 'active' });
    await Staff.create({ user: noCancelUser._id, name: `NoCancel ${uniq()}`, permissions: [] });
    staffNoCancelAuth = `Bearer ${noCancelUser.generateAccessToken()}`;

    // Staff with booking.cancel
    const cancelPerm = await Permission.findOneAndUpdate(
      { key: 'booking.cancel' },
      { key: 'booking.cancel', name: 'booking.cancel', resource: 'booking', action: 'cancel', isActive: true },
      { upsert: true, new: true }
    );
    const cancelUser = await User.create({ role: 'staff', status: 'active' });
    await Staff.create({ user: cancelUser._id, name: `Cancel ${uniq()}`, permissions: [cancelPerm._id] });
    staffCancelAuth = `Bearer ${cancelUser.generateAccessToken()}`;

    booking = await Booking.create(bookingFixture({ customer: owner._id }));
  });

  after(async function () {
    await stopTestDB();
  });

  // Each denied request must leave the booking untouched; allowed requests are
  // exercised against a fresh booking so earlier cancels do not affect later cases.
  const freshBooking = () => Booking.create(bookingFixture({ customer: ownerCustomerId }));

  it('denies another customer with 403 and leaves the booking unchanged', async function () {
    const res = await request(app)
      .post(`/api/v1/bookings/${booking._id}/cancel`)
      .set('Authorization', otherCustomerAuth)
      .send({ reason: 'not mine' });
    expect(res.status).to.equal(403);
    const after = await Booking.findById(booking._id).lean();
    expect(after.status).to.equal('created');
  });

  it('denies a driver with 403', async function () {
    const res = await request(app)
      .post(`/api/v1/bookings/${booking._id}/cancel`)
      .set('Authorization', driverAuth)
      .send({ reason: 'driver cancel' });
    expect(res.status).to.equal(403);
  });

  it('denies staff without booking.cancel with 403', async function () {
    const res = await request(app)
      .post(`/api/v1/bookings/${booking._id}/cancel`)
      .set('Authorization', staffNoCancelAuth)
      .send({ reason: 'staff cancel' });
    expect(res.status).to.equal(403);
  });

  it('allows the owning customer to cancel', async function () {
    const mine = await freshBooking();
    const res = await request(app)
      .post(`/api/v1/bookings/${mine._id}/cancel`)
      .set('Authorization', ownerAuth)
      .send({ reason: 'changed plans' });
    expect(res.status).to.equal(200);
    const after = await Booking.findById(mine._id).lean();
    expect(after.status).to.equal('cancelled');
  });

  it('allows staff with booking.cancel to cancel', async function () {
    const mine = await freshBooking();
    const res = await request(app)
      .post(`/api/v1/bookings/${mine._id}/cancel`)
      .set('Authorization', staffCancelAuth)
      .send({ reason: 'ops cancel' });
    expect(res.status).to.equal(200);
  });

  it('allows super-admin to cancel', async function () {
    const mine = await freshBooking();
    const adminAuth = await makeAuthHeaderForRole('super-admin');
    const res = await request(app)
      .post(`/api/v1/bookings/${mine._id}/cancel`)
      .set('Authorization', adminAuth)
      .send({ reason: 'admin cancel' });
    expect(res.status).to.equal(200);
  });
});

// Quote decline reuses POST /:id/cancel with a 'Quote declined:' reason. Customers may only
// decline a quote that is still open (quoted, priced, not accepted); other cancels are unchanged.
describe('POST /bookings/:id/cancel quote decline gate', function () {
  let customerUserId;
  let customerAuth;
  let staffCancelAuth;
  let customerId;

  const quoteBookingFixture = (overrides) => ({
    bookingId: `BKQD${uniq()}`,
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
    status: 'created',
    ...overrides,
  });

  const openQuote = () => ({ customerPrice: 45000, quote: { quotedAt: new Date() } });

  before(async function () {
    await startTestDB();
    const user = await User.create({ role: 'customer', status: 'active', phone: `+15584${uniq().slice(-6)}` });
    const customer = await Customer.create({ user: user._id, companyName: 'QuoteDeclineCo' });
    customerUserId = user._id;
    customerId = customer._id;
    customerAuth = `Bearer ${user.generateAccessToken()}`;

    const cancelPerm = await Permission.findOneAndUpdate(
      { key: 'booking.cancel' },
      { key: 'booking.cancel', name: 'booking.cancel', resource: 'booking', action: 'cancel', isActive: true },
      { upsert: true, new: true }
    );
    const cancelUser = await User.create({ role: 'staff', status: 'active' });
    await Staff.create({ user: cancelUser._id, name: `QDCancel ${uniq()}`, permissions: [cancelPerm._id] });
    staffCancelAuth = `Bearer ${cancelUser.generateAccessToken()}`;
  });

  after(async function () {
    await stopTestDB();
  });

  const decline = (bookingDoc, auth, reason = 'Quote declined: price too high') =>
    request(app)
      .post(`/api/v1/bookings/${bookingDoc._id}/cancel`)
      .set('Authorization', auth)
      .send({ reason });

  it('lets the customer decline an open quote', async function () {
    const b = await Booking.create(quoteBookingFixture(openQuote()));
    const res = await decline(b, customerAuth);
    expect(res.status).to.equal(200);
    expect((await Booking.findById(b._id).lean()).status).to.equal('cancelled');
  });

  it('rejects a customer quote decline on a booking with no quote with 409', async function () {
    const b = await Booking.create(quoteBookingFixture({}));
    const res = await decline(b, customerAuth);
    expect(res.status).to.equal(409);
    expect((await Booking.findById(b._id).lean()).status).to.equal('created');
  });

  it('rejects a customer quote decline on an already accepted quote with 409', async function () {
    const b = await Booking.create(quoteBookingFixture({
      customerPrice: 45000,
      quote: { quotedAt: new Date(), acceptedAt: new Date() },
    }));
    const res = await decline(b, customerAuth);
    expect(res.status).to.equal(409);
    expect((await Booking.findById(b._id).lean()).status).to.equal('created');
  });

  it('keeps ordinary customer cancels unchanged on a booking with no quote', async function () {
    const b = await Booking.create(quoteBookingFixture({}));
    const res = await decline(b, customerAuth, 'changed plans');
    expect(res.status).to.equal(200);
  });

  it('keeps staff quote-decline reason cancels unchanged on a booking with no quote', async function () {
    const b = await Booking.create(quoteBookingFixture({}));
    const res = await decline(b, staffCancelAuth);
    expect(res.status).to.equal(200);
  });
});
