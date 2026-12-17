import { expect } from 'chai';
import mongoose from 'mongoose';
import { startTestDB, stopTestDB } from './setup.js';
import Booking from '../src/models/booking.model.js';
import Customer from '../src/models/customer.model.js';
import User from '../src/models/user.model.js';
import BookingService from '../src/services/booking.service.js';
import NotificationService from '../src/services/notification.service.js';
import Driver from '../src/models/driver.model.js';
import sinon from 'sinon';

describe('BookingService.assignBidder', function() {
  let customer;
  let admin;
  let notifyStub;
  let driverUser;
  const supplierId = new mongoose.Types.ObjectId();
  const otherSupplierId = new mongoose.Types.ObjectId();
  const driverId = new mongoose.Types.ObjectId();

  const newBooking = (extra = {}) =>
    Booking.create({
      bookingId: `BKBID${Date.now()}${Math.floor(Math.random() * 1e6)}`,
      customer: customer._id,
      pickup: { city: 'A', address: 'Addr', location: { type: 'Point', coordinates: [77.5, 12.9] } },
      drop: { city: 'B', address: 'Addr', location: { type: 'Point', coordinates: [77.7, 12.9] } },
      materialType: 'FMCG',
      weight: { value: 1, unit: 'tons' },
      truckTypeNeeded: '17ft',
      bodyType: 'open',
      advanceRequired: 0,
      loadDate: new Date(),
      loadTime: '10:00',
      status: 'created',
      interestedDrivers: [{ supplier: supplierId, offeredPrice: 5000 }, { driver: driverId }],
      ...extra,
    });

  before(async function() {
    await startTestDB();
    const u = await User.create({ role: 'customer', status: 'active', phone: `+15556${Date.now().toString().slice(-6)}` });
    customer = await Customer.create({ user: u._id, companyName: 'BidderCo' });
    admin = await User.create({ role: 'super-admin', status: 'active' });
    driverUser = await User.create({ role: 'driver', status: 'active', phone: `+15557${Date.now().toString().slice(-6)}` });
    await Driver.create({ _id: driverId, user: driverUser._id, name: 'Bidder Driver', licenseNumber: `BID_${driverId}` });
    notifyStub = sinon.stub(NotificationService, 'sendNotification').resolves();
  });
  beforeEach(function() { notifyStub.resetHistory(); });
  after(async function() { if (notifyStub) notifyStub.restore(); await stopTestDB(); });

  it('assigns a supplier bidder without vehicle or driver', async function() {
    const b = await newBooking();
    const res = await BookingService.assignBidder(b._id.toString(), { supplierId: supplierId.toString() }, admin._id);
    expect(res.status).to.equal('assigned');
    expect(res.supplierEntity.toString()).to.equal(supplierId.toString());
    expect(res.vehicle).to.equal(null);
    expect(notifyStub.calledOnce).to.equal(true);
    const [n] = notifyStub.firstCall.args;
    expect(String(n.recipient)).to.equal(String(customer.user));
    expect(n.type).to.equal('booking_assigned');
    expect(res.driver).to.equal(null);
  });

  it('assigns a driver bidder without a vehicle', async function() {
    const b = await newBooking();
    const res = await BookingService.assignBidder(b._id.toString(), { driverId: driverId.toString() }, admin._id);
    expect(res.status).to.equal('assigned');
    expect(res.driver.toString()).to.equal(driverId.toString());
    expect(res.vehicle).to.equal(null);
    expect(notifyStub.calledTwice).to.equal(true);
    expect(notifyStub.getCalls().some(({ args: [n] }) => String(n.recipient) === String(driverUser._id) && n.channels.includes('in-app'))).to.equal(true);
  });

  it('rejects someone who did not bid', async function() {
    const b = await newBooking();
    try {
      await BookingService.assignBidder(b._id.toString(), { supplierId: otherSupplierId.toString() }, admin._id);
      expect.fail('should have thrown');
    } catch (err) {
      expect(err.statusCode).to.equal(400);
    }
  });

  it('rejects an already assigned booking', async function() {
    const b = await newBooking({ status: 'assigned' });
    try {
      await BookingService.assignBidder(b._id.toString(), { supplierId: supplierId.toString() }, admin._id);
      expect.fail('should have thrown');
    } catch (err) {
      expect(err.statusCode).to.equal(400);
    }
  });

  it('returns 404 for an unknown booking', async function() {
    try {
      await BookingService.assignBidder(new mongoose.Types.ObjectId().toString(), { supplierId: supplierId.toString() }, admin._id);
      expect.fail('should have thrown');
    } catch (err) {
      expect(err.statusCode).to.equal(404);
    }
  });
});
