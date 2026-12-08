import { expect } from 'chai';
import request from 'supertest';
import { startTestDB, stopTestDB, makeAuthHeaderForRole, app } from './setup.js';
import Booking from '../src/models/booking.model.js';
import Customer from '../src/models/customer.model.js';
import Driver from '../src/models/driver.model.js';
import Staff from '../src/models/staff.model.js';
import User from '../src/models/user.model.js';

const uniq = () => `${Date.now()}${Math.floor(Math.random() * 100000)}`;

// C11: GET /documents/:entityType/:entityId previously had no ownership check.
// Rules: booking entities follow the booking participant rule; driver and customer
// entities must be the requester's own profile; staff need document.read.
describe('Document entity access (C11)', function () {
  let ownerAuth;
  let otherCustomerAuth;
  let assignedDriverAuth;
  let otherDriverAuth;
  let ownDriverAuth;
  let booking;
  let ownerCustomer;
  let otherCustomer;
  let assignedDriver;
  let otherDriver;

  before(async function () {
    await startTestDB();

    const ownerUser = await User.create({ role: 'customer', status: 'active', phone: `+15561${uniq().slice(-6)}` });
    ownerCustomer = await Customer.create({ user: ownerUser._id, companyName: 'OwnerCo' });
    ownerAuth = `Bearer ${ownerUser.generateAccessToken()}`;

    const otherUser = await User.create({ role: 'customer', status: 'active', phone: `+15562${uniq().slice(-6)}` });
    otherCustomer = await Customer.create({ user: otherUser._id, companyName: 'OtherCo' });
    otherCustomerAuth = `Bearer ${otherUser.generateAccessToken()}`;

    const assignedUser = await User.create({ role: 'driver', status: 'active', phone: `+15563${uniq().slice(-6)}` });
    assignedDriver = await Driver.create({ user: assignedUser._id, name: 'Assigned', licenseNumber: `PENDING_${assignedUser._id}` });
    assignedDriverAuth = `Bearer ${assignedUser.generateAccessToken()}`;

    const otherDriverUser = await User.create({ role: 'driver', status: 'active', phone: `+15564${uniq().slice(-6)}` });
    otherDriver = await Driver.create({ user: otherDriverUser._id, name: 'Other', licenseNumber: `PENDING_${otherDriverUser._id}` });
    otherDriverAuth = `Bearer ${otherDriverUser.generateAccessToken()}`;

    // A second driver whose own profile is the requester (driver entity access)
    ownDriverAuth = otherDriverAuth;

    booking = await Booking.create({
      bookingId: `BKENT${uniq()}`,
      customer: ownerCustomer._id,
      driver: assignedDriver._id,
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
    });
  });

  after(async function () {
    await stopTestDB();
  });

  describe('booking entity', function () {
    it('denies a customer who does not own the booking with 403', async function () {
      const res = await request(app)
        .get(`/api/v1/documents/booking/${booking._id}`)
        .set('Authorization', otherCustomerAuth);
      expect(res.status).to.equal(403);
    });

    it('allows the owning customer', async function () {
      const res = await request(app)
        .get(`/api/v1/documents/booking/${booking._id}`)
        .set('Authorization', ownerAuth);
      expect(res.status).to.equal(200);
    });

    it('allows the driver assigned to the booking', async function () {
      const res = await request(app)
        .get(`/api/v1/documents/booking/${booking._id}`)
        .set('Authorization', assignedDriverAuth);
      expect(res.status).to.equal(200);
    });

    it('denies a driver who is not assigned to the booking', async function () {
      const res = await request(app)
        .get(`/api/v1/documents/booking/${booking._id}`)
        .set('Authorization', otherDriverAuth);
      expect(res.status).to.equal(403);
    });

    it('allows staff with document.read', async function () {
      const staffAuth = await makeAuthHeaderForRole('staff');
      const res = await request(app)
        .get(`/api/v1/documents/booking/${booking._id}`)
        .set('Authorization', staffAuth);
      expect(res.status).to.equal(200);
    });

    it('denies staff without document.read with 403', async function () {
      const user = await User.create({ role: 'staff', status: 'active' });
      await Staff.create({ user: user._id, name: `NoDoc ${uniq()}`, permissions: [] });
      const res = await request(app)
        .get(`/api/v1/documents/booking/${booking._id}`)
        .set('Authorization', `Bearer ${user.generateAccessToken()}`);
      expect(res.status).to.equal(403);
    });
  });

  describe('driver entity', function () {
    it('denies a driver reading another driver profile with 403', async function () {
      const res = await request(app)
        .get(`/api/v1/documents/driver/${assignedDriver._id}`)
        .set('Authorization', otherDriverAuth);
      expect(res.status).to.equal(403);
    });

    it('allows a driver reading their own profile', async function () {
      const res = await request(app)
        .get(`/api/v1/documents/driver/${otherDriver._id}`)
        .set('Authorization', ownDriverAuth);
      expect(res.status).to.equal(200);
    });
  });

  describe('customer entity', function () {
    it('denies a customer reading another customer profile with 403', async function () {
      const res = await request(app)
        .get(`/api/v1/documents/customer/${ownerCustomer._id}`)
        .set('Authorization', otherCustomerAuth);
      expect(res.status).to.equal(403);
    });

    it('allows a customer reading their own profile', async function () {
      const res = await request(app)
        .get(`/api/v1/documents/customer/${otherCustomer._id}`)
        .set('Authorization', otherCustomerAuth);
      expect(res.status).to.equal(200);
    });
  });
});
