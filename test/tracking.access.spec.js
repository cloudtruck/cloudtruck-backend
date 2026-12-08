import { expect } from 'chai';
import request from 'supertest';
import { startTestDB, stopTestDB, makeAuthHeaderForRole, app } from './setup.js';
import Booking from '../src/models/booking.model.js';
import Customer from '../src/models/customer.model.js';
import Driver from '../src/models/driver.model.js';
import Staff from '../src/models/staff.model.js';
import Tracking from '../src/models/tracking.model.js';
import User from '../src/models/user.model.js';

const uniq = () => `${Date.now()}${Math.floor(Math.random() * 100000)}`;

const LOCATION = { latitude: 12.9716, longitude: 77.5946, accuracy: 10 };

// C6: every read endpoint under /tracking/:bookingId/* checks canViewTracking.
// C7 (HTTP side): POST /tracking/:bookingId/location is limited to the assigned driver.
describe('Tracking access (C6, C7)', function () {
  let ownerAuth;
  let otherCustomerAuth;
  let assignedDriverAuth;
  let otherDriverAuth;
  let noTrackStaffAuth;
  let booking;

  before(async function () {
    await startTestDB();

    const ownerUser = await User.create({ role: 'customer', status: 'active', phone: `+15571${uniq().slice(-6)}` });
    const ownerCustomer = await Customer.create({ user: ownerUser._id, companyName: 'TrackOwnerCo' });
    ownerAuth = `Bearer ${ownerUser.generateAccessToken()}`;

    const otherUser = await User.create({ role: 'customer', status: 'active', phone: `+15572${uniq().slice(-6)}` });
    await Customer.create({ user: otherUser._id, companyName: 'TrackOtherCo' });
    otherCustomerAuth = `Bearer ${otherUser.generateAccessToken()}`;

    const assignedUser = await User.create({ role: 'driver', status: 'active', phone: `+15573${uniq().slice(-6)}` });
    const assignedDriver = await Driver.create({ user: assignedUser._id, name: 'Track Assigned', licenseNumber: `PENDING_${assignedUser._id}` });
    assignedDriverAuth = `Bearer ${assignedUser.generateAccessToken()}`;

    const otherDriverUser = await User.create({ role: 'driver', status: 'active', phone: `+15574${uniq().slice(-6)}` });
    await Driver.create({ user: otherDriverUser._id, name: 'Track Other', licenseNumber: `PENDING_${otherDriverUser._id}` });
    otherDriverAuth = `Bearer ${otherDriverUser.generateAccessToken()}`;

    const noTrackUser = await User.create({ role: 'staff', status: 'active' });
    await Staff.create({ user: noTrackUser._id, name: `NoTrack ${uniq()}`, permissions: [] });
    noTrackStaffAuth = `Bearer ${noTrackUser.generateAccessToken()}`;

    booking = await Booking.create({
      bookingId: `BKTRK${uniq()}`,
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
      status: 'in-transit',
    });
  });

  after(async function () {
    await stopTestDB();
  });

  const READ_PATHS = [
    'history',
    'last-location',
    'url',
    'distance',
    'statistics',
    'route',
    'planned-route',
    'summary',
  ];

  describe('unrelated customer', function () {
    it('gets 403 on history', async function () {
      const res = await request(app)
        .get(`/api/v1/tracking/${booking._id}/history`)
        .set('Authorization', otherCustomerAuth);
      expect(res.status).to.equal(403);
    });

    it('gets 403 on summary', async function () {
      const res = await request(app)
        .get(`/api/v1/tracking/${booking._id}/summary`)
        .set('Authorization', otherCustomerAuth);
      expect(res.status).to.equal(403);
    });

    READ_PATHS.forEach((path) => {
      it(`gets 403 on ${path}`, async function () {
        const res = await request(app)
          .get(`/api/v1/tracking/${booking._id}/${path}`)
          .set('Authorization', otherCustomerAuth);
        expect(res.status).to.equal(403);
      });
    });
  });

  describe('owning customer', function () {
    it('is not denied on history', async function () {
      const res = await request(app)
        .get(`/api/v1/tracking/${booking._id}/history`)
        .set('Authorization', ownerAuth);
      expect(res.status).to.not.equal(403);
    });

    it('is not denied on summary', async function () {
      const res = await request(app)
        .get(`/api/v1/tracking/${booking._id}/summary`)
        .set('Authorization', ownerAuth);
      expect(res.status).to.not.equal(403);
    });
  });

  describe('assigned driver', function () {
    it('is not denied on history', async function () {
      const res = await request(app)
        .get(`/api/v1/tracking/${booking._id}/history`)
        .set('Authorization', assignedDriverAuth);
      expect(res.status).to.not.equal(403);
    });
  });

  describe('other driver', function () {
    it('gets 403 on history', async function () {
      const res = await request(app)
        .get(`/api/v1/tracking/${booking._id}/history`)
        .set('Authorization', otherDriverAuth);
      expect(res.status).to.equal(403);
    });

    it('gets 403 on POST location and nothing is stored', async function () {
      const before = await Tracking.countDocuments({ booking: booking._id });
      const res = await request(app)
        .post(`/api/v1/tracking/${booking._id}/location`)
        .set('Authorization', otherDriverAuth)
        .send(LOCATION);
      expect(res.status).to.equal(403);
      const after = await Tracking.countDocuments({ booking: booking._id });
      expect(after).to.equal(before);
    });
  });

  describe('assigned driver POST location (C7)', function () {
    it('is not denied', async function () {
      const res = await request(app)
        .post(`/api/v1/tracking/${booking._id}/location`)
        .set('Authorization', assignedDriverAuth)
        .send(LOCATION);
      expect(res.status).to.not.equal(403);
    });
  });

  describe('staff', function () {
    it('with tracking.read is not denied on history', async function () {
      const staffAuth = await makeAuthHeaderForRole('staff');
      const res = await request(app)
        .get(`/api/v1/tracking/${booking._id}/history`)
        .set('Authorization', staffAuth);
      expect(res.status).to.not.equal(403);
    });

    it('without tracking.read gets 403 on history', async function () {
      const res = await request(app)
        .get(`/api/v1/tracking/${booking._id}/history`)
        .set('Authorization', noTrackStaffAuth);
      expect(res.status).to.equal(403);
    });
  });
});
