import { expect } from 'chai';
import sinon from 'sinon';
import mongoose from 'mongoose';
import { startTestDB, stopTestDB } from './setup.js';
import Booking from '../src/models/booking.model.js';
import Customer from '../src/models/customer.model.js';
import User from '../src/models/user.model.js';
import BookingService from '../src/services/booking.service.js';
import NotificationService from '../src/services/notification.service.js';

describe('notification recipients', function() {
  let stub;

  before(async function() {
    await startTestDB();
  });

  after(async function() {
    await stopTestDB();
  });

  beforeEach(function() {
    stub = sinon.stub(NotificationService, 'sendNotification').resolves();
  });

  afterEach(function() {
    sinon.restore();
  });

  it('addDelay notifies the customer User id, not the Customer id', async function() {
    const stamp = Date.now().toString().slice(-6);
    const customerUser = await User.create({ role: 'customer', status: 'active', phone: `+15557${stamp}` });
    const customer = await Customer.create({ user: customerUser._id, companyName: 'NotifyCo' });

    const booking = await Booking.create({
      bookingId: `BKN${Date.now()}`,
      customer: customer._id,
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

    await BookingService.addDelay(booking._id, { reason: 'Traffic', delayTime: 30 }, new mongoose.Types.ObjectId());

    expect(stub.calledOnce).to.equal(true);
    const { recipient } = stub.firstCall.args[0];
    expect(String(recipient)).to.equal(String(customerUser._id));
    expect(String(recipient)).to.not.equal(String(customer._id));
  });
});
