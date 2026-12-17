import { expect } from 'chai';
import request from 'supertest';
import sinon from 'sinon';
import { app, makeAuthHeaderForRole, startTestDB, stopTestDB } from './setup.js';
import Booking from '../src/models/booking.model.js';
import Customer from '../src/models/customer.model.js';
import User from '../src/models/user.model.js';
import NotificationService from '../src/services/notification.service.js';

const uniq = () => `${Date.now()}${Math.floor(Math.random() * 100000)}`;

describe('booking quote', function () {
  let customerUser, customer, staffAuth, notifyStub;
  const newBooking = (status = 'created', customerPrice = 0) => Booking.create({
    bookingId: `BKQ${uniq()}`, customer: customer._id, status, customerPrice,
    pickup: { city: 'Mumbai', address: 'A', location: { type: 'Point', coordinates: [0, 0] } },
    drop: { city: 'Pune', address: 'B', location: { type: 'Point', coordinates: [1, 1] } },
    materialType: 'FMCG', weight: { value: 1, unit: 'tons' }, truckTypeNeeded: '17ft', bodyType: 'open',
    advanceRequired: 0, loadDate: new Date(), loadTime: '10:00',
  });

  before(async function () {
    await startTestDB();
    customerUser = await User.create({ role: 'customer', status: 'active', phone: `+15571${uniq().slice(-6)}` });
    customer = await Customer.create({ user: customerUser._id, companyName: 'QuoteCo' });
    staffAuth = await makeAuthHeaderForRole('super-admin');
    notifyStub = sinon.stub(NotificationService, 'sendNotification').resolves();
  });
  after(async function () { notifyStub.restore(); await stopTestDB(); });
  beforeEach(() => notifyStub.resetHistory());

  it('sets price, expected amount, and quote author/time, and notifies the customer', async function () {
    const booking = await newBooking();
    const res = await request(app).patch(`/api/v1/bookings/${booking._id}/quote`).set('Authorization', staffAuth).send({ price: 45000, note: 'Includes tolls' }).expect(200);
    expect(res.body.data.customerPrice).to.equal(45000);
    expect(res.body.data.expectedAmount).to.equal(45000);
    expect(res.body.data.quote.quotedBy).to.exist;
    expect(new Date(res.body.data.quote.quotedAt).getTime()).to.be.greaterThan(0);
    expect(res.body.data.quote.note).to.equal('Includes tolls');
    expect(notifyStub.calledOnce).to.equal(true);
    expect(String(notifyStub.firstCall.args[0].recipient)).to.equal(String(customerUser._id));
    expect(notifyStub.firstCall.args[0]).to.include({ type: 'booking_quoted', title: 'Your quote is ready' });
  });

  for (const price of [0, -1, 'not-a-number']) {
    it(`rejects invalid quote price ${price}`, async function () {
      const booking = await newBooking();
      await request(app).patch(`/api/v1/bookings/${booking._id}/quote`).set('Authorization', staffAuth).send({ price }).expect(400);
    });
  }

  it('rejects a cancelled booking with 409 and an unknown booking with 404', async function () {
    const booking = await newBooking('cancelled');
    await request(app).patch(`/api/v1/bookings/${booking._id}/quote`).set('Authorization', staffAuth).send({ price: 1 }).expect(409);
    await request(app).patch('/api/v1/bookings/not-an-id/quote').set('Authorization', staffAuth).send({ price: 1 }).expect(404);
  });

  it('denies a non-staff user', async function () {
    const booking = await newBooking();
    const customerAuth = `Bearer ${customerUser.generateAccessToken()}`;
    await request(app).patch(`/api/v1/bookings/${booking._id}/quote`).set('Authorization', customerAuth).send({ price: 10 }).expect(403);
  });

  it('returns the internal quote (note, quoting staff) to staff but never to the customer', async function () {
    const booking = await newBooking();
    await request(app).patch(`/api/v1/bookings/${booking._id}/quote`).set('Authorization', staffAuth).send({ price: 30000, note: 'internal margin note' }).expect(200);
    const staffRes = await request(app).get(`/api/v1/bookings/${booking._id}`).set('Authorization', staffAuth).expect(200);
    expect(staffRes.body.data.quote.note).to.equal('internal margin note');
    const customerAuth = `Bearer ${customerUser.generateAccessToken()}`;
    const customerRes = await request(app).get(`/api/v1/bookings/${booking._id}`).set('Authorization', customerAuth).expect(200);
    expect(customerRes.body.data).to.not.have.property('quote');
    expect(customerRes.body.data.customerPrice).to.equal(30000);
  });

  it('keeps a saved quote when customer notification fails', async function () {
    const booking = await newBooking();
    notifyStub.rejects(new Error('push provider down'));
    await request(app).patch(`/api/v1/bookings/${booking._id}/quote`).set('Authorization', staffAuth).send({ price: 12500 }).expect(200);
    expect((await Booking.findById(booking._id)).customerPrice).to.equal(12500);
    notifyStub.resolves();
  });

  it('filters awaiting quotes to unpriced, non-cancelled bookings', async function () {
    const unpriced = await newBooking();
    const priced = await newBooking('created', 20);
    const cancelled = await newBooking('cancelled');
    const assigned = await newBooking('assigned');
    const res = await request(app).get('/api/v1/bookings?awaitingQuote=true').set('Authorization', staffAuth).expect(200);
    const ids = res.body.data.bookings.map((b) => String(b._id));
    expect(ids).to.include(String(unpriced._id));
    // Earlier tests leave other unpriced bookings in the shared DB, so assert exclusion, not an exact count.
    expect(ids).to.not.include(String(priced._id));
    expect(ids).to.not.include(String(cancelled._id));
    expect(ids).to.not.include(String(assigned._id)); // past quoting, setQuote would 409
  });
});
