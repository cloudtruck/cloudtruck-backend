import { expect } from 'chai';
import request from 'supertest';
import sinon from 'sinon';
import { app, makeAuthHeaderForRole, startTestDB, stopTestDB } from './setup.js';
import Booking from '../src/models/booking.model.js';
import Customer from '../src/models/customer.model.js';
import User from '../src/models/user.model.js';
import NotificationService from '../src/services/notification.service.js';

const uniq = () => `${Date.now()}${Math.floor(Math.random() * 100000)}`;

describe('customer accepts or declines a quote', function () {
  let customerUser, customer, otherAuth, staffUser, staffAuth, notifyStub;
  const authFor = (u) => `Bearer ${u.generateAccessToken()}`;
  let customerAuth;
  const newBooking = (over = {}) => Booking.create({
    bookingId: `BKA${uniq()}`, customer: customer._id, status: 'created', customerPrice: 45000,
    quote: { quotedAt: new Date(), quotedBy: staffUser._id },
    pickup: { city: 'Mumbai', address: 'A', location: { type: 'Point', coordinates: [0, 0] } },
    drop: { city: 'Pune', address: 'B', location: { type: 'Point', coordinates: [1, 1] } },
    materialType: 'FMCG', weight: { value: 1, unit: 'tons' }, truckTypeNeeded: '17ft', bodyType: 'open',
    advanceRequired: 0, loadDate: new Date(), loadTime: '10:00', ...over,
  });
  const accept = (b, auth = customerAuth) => request(app).patch(`/api/v1/bookings/${b._id}/quote/accept`).set('Authorization', auth);

  before(async function () {
    await startTestDB();
    customerUser = await User.create({ role: 'customer', status: 'active', phone: `+15581${uniq().slice(-6)}` });
    customer = await Customer.create({ user: customerUser._id, companyName: 'AcceptCo' });
    customerAuth = authFor(customerUser);
    const otherUser = await User.create({ role: 'customer', status: 'active', phone: `+15582${uniq().slice(-6)}` });
    await Customer.create({ user: otherUser._id, companyName: 'OtherCo' });
    otherAuth = authFor(otherUser);
    staffAuth = await makeAuthHeaderForRole('super-admin');
    staffUser = await User.findOne({ role: 'super-admin' });
    notifyStub = sinon.stub(NotificationService, 'sendNotification').resolves();
  });
  after(async function () { notifyStub.restore(); await stopTestDB(); });
  beforeEach(() => notifyStub.resetHistory());

  it('records acceptance and notifies the staff member who quoted', async function () {
    const b = await newBooking();
    const res = await accept(b).expect(200);
    expect(res.body.data.quoteStatus).to.equal('accepted');
    expect((await Booking.findById(b._id)).quote.acceptedAt).to.be.instanceOf(Date);
    expect(res.body.data.quote).to.equal(undefined); // quote details stay staff-only
    expect(notifyStub.calledOnce).to.equal(true);
    expect(String(notifyStub.firstCall.args[0].recipient)).to.equal(String(staffUser._id));
    expect(notifyStub.firstCall.args[0].type).to.equal('booking_quote_accepted');
  });

  it('still accepts when the notification fails (best-effort)', async function () {
    notifyStub.rejects(new Error('push down'));
    await accept(await newBooking()).expect(200);
    notifyStub.resolves();
  });

  it('a second accept is a 409', async function () {
    const b = await newBooking();
    await accept(b).expect(200);
    await accept(b).expect(409);
  });

  it('rejects another customer (403), staff (403) and a booking without a quote (409)', async function () {
    const b = await newBooking();
    await accept(b, otherAuth).expect(403);
    await accept(b, staffAuth).expect(403);
    await accept(await newBooking({ customerPrice: 0, quote: undefined })).expect(409);
  });

  it('rejects a cancelled booking (409)', async function () {
    await accept(await newBooking({ status: 'cancelled' })).expect(409);
  });

  it('two simultaneous accepts: exactly one wins, staff is notified once', async function () {
    const b = await newBooking();
    const [r1, r2] = await Promise.all([accept(b), accept(b)]);
    expect([r1.status, r2.status].sort()).to.deep.equal([200, 409]);
    expect(notifyStub.callCount).to.equal(1);
  });

  it('an accept racing a revision never lands on the revised quote', async function () {
    const b = await newBooking();
    const [acc] = await Promise.all([
      accept(b),
      request(app).patch(`/api/v1/bookings/${b._id}/quote`).set('Authorization', staffAuth).send({ price: 99000 }),
    ]);
    const after = await Booking.findById(b._id);
    // Whichever order won: an acceptance may exist only if it was recorded on the original 45000 quote.
    if (after.customerPrice === 99000) expect(after.quote.acceptedAt, `accept status ${acc.status}`).to.equal(undefined);
  });

  it('a staff revision clears the acceptance', async function () {
    const b = await newBooking();
    await accept(b).expect(200);
    await request(app).patch(`/api/v1/bookings/${b._id}/quote`).set('Authorization', staffAuth).send({ price: 50000 }).expect(200);
    expect((await Booking.findById(b._id)).quote.acceptedAt).to.equal(undefined);
    const detail = await request(app).get(`/api/v1/bookings/${b._id}`).set('Authorization', customerAuth).expect(200);
    expect(detail.body.data.quoteStatus).to.equal('quoted');
  });

  it('reports quoteStatus null when never quoted', async function () {
    const b = await newBooking({ customerPrice: 0, quote: undefined });
    const detail = await request(app).get(`/api/v1/bookings/${b._id}`).set('Authorization', customerAuth).expect(200);
    expect(detail.body.data.quoteStatus ?? null).to.equal(null);
  });

  it('decline reuses cancel and requires a reason', async function () {
    const b = await newBooking();
    await request(app).post(`/api/v1/bookings/${b._id}/cancel`).set('Authorization', customerAuth).send({}).expect(400);
    await request(app).post(`/api/v1/bookings/${b._id}/cancel`).set('Authorization', customerAuth).send({ reason: 'Quote declined: too expensive' }).expect(200);
    expect((await Booking.findById(b._id)).status).to.equal('cancelled');
  });

  it('staff list filter quoteAccepted=true returns only accepted, still-open quotes', async function () {
    const yes = await newBooking(); await accept(yes).expect(200);
    const no = await newBooking();
    const res = await request(app).get('/api/v1/bookings').query({ quoteAccepted: 'true', limit: 100 }).set('Authorization', staffAuth).expect(200);
    const ids = (res.body.data.bookings || res.body.data.items || res.body.data).map((x) => String(x._id));
    expect(ids).to.include(String(yes._id));
    expect(ids).to.not.include(String(no._id));
  });
});
