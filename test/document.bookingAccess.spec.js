import { expect } from 'chai';
import request from 'supertest';
import { startTestDB, stopTestDB, makeAuthHeaderForRole, app } from './setup.js';
import Booking from '../src/models/booking.model.js';
import Customer from '../src/models/customer.model.js';
import User from '../src/models/user.model.js';

// Characterization of the booking ownership check used by document reads.
// Phase 0 extracts this check into a shared helper; behavior must not change.
describe('Document booking access (characterization)', function() {
  let ownerAuth;
  let otherCustomerAuth;
  let booking;

  before(async function() {
    await startTestDB();

    const ownerUser = await User.create({ role: 'customer', status: 'active', phone: `+15553${Date.now().toString().slice(-6)}` });
    const owner = await Customer.create({ user: ownerUser._id, companyName: 'OwnerCo' });
    ownerAuth = `Bearer ${ownerUser.generateAccessToken()}`;

    const otherUser = await User.create({ role: 'customer', status: 'active', phone: `+15554${Date.now().toString().slice(-6)}` });
    await Customer.create({ user: otherUser._id, companyName: 'OtherCo' });
    otherCustomerAuth = `Bearer ${otherUser.generateAccessToken()}`;

    booking = await Booking.create({
      bookingId: `BKDOC${Date.now()}`,
      customer: owner._id,
      pickup: { city: 'CityA', address: 'Addr', location: { type: 'Point', coordinates: [77.5946, 12.9716] } },
      drop: { city: 'CityB', address: 'Addr', location: { type: 'Point', coordinates: [77.7046, 12.9716] } },
      materialType: 'FMCG',
      weight: { value: 1, unit: 'tons' },
      truckTypeNeeded: '17ft',
      bodyType: 'open',
      advanceRequired: 0,
      loadDate: new Date(),
      loadTime: '10:00',
      status: 'created'
    });
  });

  after(async function() {
    await stopTestDB();
  });

  it('denies a customer who does not own the booking with 403', async function() {
    const res = await request(app)
      .get(`/api/v1/documents/booking/${booking._id}/lr`)
      .set('Authorization', otherCustomerAuth);

    expect(res.status).to.equal(403);
  });

  it('does not deny the owning customer with 403', async function() {
    const res = await request(app)
      .get(`/api/v1/documents/booking/${booking._id}/lr`)
      .set('Authorization', ownerAuth);

    expect(res.status).to.not.equal(403);
  });

  it('does not apply the ownership check to staff', async function() {
    const staffAuth = await makeAuthHeaderForRole('staff');
    const res = await request(app)
      .get(`/api/v1/documents/booking/${booking._id}/lr`)
      .set('Authorization', staffAuth);

    expect(res.status).to.not.equal(403);
  });
});
