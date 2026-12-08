import { expect } from 'chai';
import request from 'supertest';
import mongoose from 'mongoose';
import { startTestDB, stopTestDB, makeAuthHeaderForRole, app } from './setup.js';
import Booking from '../src/models/booking.model.js';
import Customer from '../src/models/customer.model.js';
import User from '../src/models/user.model.js';
import Staff from '../src/models/staff.model.js';
import Permission from '../src/models/permission.model.js';
import BookingService from '../src/services/booking.service.js';

// 'internal' must behave exactly like 'staff'. Super-admin behaviour must not change.
describe('internal role parity with staff on booking access', function() {
  let ownerBooking;
  let internalAuth;
  let staffAuth;
  let superAdminAuth;
  let internalUserNoStaff;
  let staffUserNoStaff;
  let superAdminUser;

  before(async function() {
    await startTestDB();

    const ownerUser = await User.create({ role: 'customer', status: 'active', phone: `+15555${Date.now().toString().slice(-6)}` });
    const owner = await Customer.create({ user: ownerUser._id, companyName: 'ParityOwnerCo' });

    ownerBooking = await Booking.create({
      bookingId: `BKINT${Date.now()}`,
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

    internalAuth = await makeAuthHeaderForRole('internal');
    staffAuth = await makeAuthHeaderForRole('staff');
    superAdminAuth = await makeAuthHeaderForRole('super-admin');

    // Users with the role but no Staff record, for the assignDriver path
    internalUserNoStaff = await User.create({ role: 'internal', status: 'active' });
    staffUserNoStaff = await User.create({ role: 'staff', status: 'active' });
    superAdminUser = await User.create({ role: 'super-admin', status: 'active' });
  });

  after(async function() {
    await stopTestDB();
  });

  describe('document booking access', function() {
    it('gives an internal user with no ownership the same status as a staff user with no ownership', async function() {
      // Internal is an ordinary role: its document access comes from a Staff record with document.read,
      // the same permission the staff fixture holds.
      const docPerm = await Permission.findOneAndUpdate(
        { key: 'document.read' },
        { key: 'document.read', name: 'document.read', resource: 'document', action: 'read', isActive: true },
        { upsert: true, new: true }
      );
      const internalDocUser = await User.create({ role: 'internal', status: 'active' });
      await Staff.create({ user: internalDocUser._id, name: 'Internal Doc Reader', permissions: [docPerm._id] });
      const internalDocAuth = `Bearer ${internalDocUser.generateAccessToken()}`;

      const path = `/api/v1/documents/booking/${ownerBooking._id}/lr`;
      const internalRes = await request(app).get(path).set('Authorization', internalDocAuth);
      const staffRes = await request(app).get(path).set('Authorization', staffAuth);

      expect(internalRes.status).to.equal(staffRes.status);
    });

    it('does not deny super-admin with 403', async function() {
      const res = await request(app)
        .get(`/api/v1/documents/booking/${ownerBooking._id}/lr`)
        .set('Authorization', superAdminAuth);

      expect(res.status).to.not.equal(403);
    });
  });

  describe('assignDriver staff profile check', function() {
    const fakeDriverId = new mongoose.Types.ObjectId().toString();
    const fakeVehicleId = new mongoose.Types.ObjectId().toString();

    it('rejects an internal user with no Staff record exactly like a staff user with no Staff record', async function() {
      let internalErr;
      let staffErr;
      try {
        await BookingService.assignDriver(ownerBooking._id.toString(), fakeDriverId, fakeVehicleId, internalUserNoStaff._id);
      } catch (err) {
        internalErr = err;
      }
      try {
        await BookingService.assignDriver(ownerBooking._id.toString(), fakeDriverId, fakeVehicleId, staffUserNoStaff._id);
      } catch (err) {
        staffErr = err;
      }

      expect(staffErr).to.exist;
      expect(staffErr.statusCode).to.equal(403);
      expect(internalErr).to.exist;
      expect(internalErr.statusCode).to.equal(staffErr.statusCode);
      expect(internalErr.message).to.equal(staffErr.message);
    });

    it('still lets super-admin past the staff profile check', async function() {
      let err;
      try {
        await BookingService.assignDriver(ownerBooking._id.toString(), fakeDriverId, fakeVehicleId, superAdminUser._id);
      } catch (e) {
        err = e;
      }

      expect(err).to.exist;
      expect(err.message).to.not.equal('Only staff members can assign drivers');
    });
  });
});
