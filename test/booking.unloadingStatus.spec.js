import { expect } from 'chai';
import sinon from 'sinon';
import { startTestDB, stopTestDB } from './setup.js';
import Booking from '../src/models/booking.model.js';
import Customer from '../src/models/customer.model.js';
import CustomerService from '../src/services/customer.service.js';
import Driver from '../src/models/driver.model.js';
import User from '../src/models/user.model.js';
import DocumentService from '../src/services/document.service.js';
import NotificationService from '../src/services/notification.service.js';
import TrackingService from '../src/services/tracking.service.js';

const uniq = () => `${Date.now()}${Math.floor(Math.random() * 100000)}`;

// The driver app now moves trips reached-destination -> unloading -> delivered.
// Work allowed at reached-destination must still be allowed while unloading.
describe('unloading status: still an on-trip status', function () {
  let customerId;
  let driverId;
  let driverUserId;
  let notifyStub;

  const unloadingBooking = (overrides) => Booking.create({
    bookingId: `BKUL${uniq()}`,
    customer: customerId,
    driver: driverId,
    status: 'unloading',
    pickup: { city: 'CityA', address: 'Addr', location: { type: 'Point', coordinates: [0, 0] } },
    drop: { city: 'CityB', address: 'Addr', location: { type: 'Point', coordinates: [1, 1] } },
    materialType: 'FMCG',
    weight: { value: 1, unit: 'tons' },
    truckTypeNeeded: '17ft',
    bodyType: 'open',
    advanceRequired: 0,
    loadDate: new Date(),
    loadTime: '10:00',
    ...overrides,
  });

  before(async function () {
    await startTestDB();
    const customerUser = await User.create({ role: 'customer', status: 'active', phone: `+15611${uniq().slice(-6)}` });
    customerId = (await Customer.create({ user: customerUser._id, companyName: 'Cust' }))._id;
    const driverUser = await User.create({ role: 'driver', status: 'active', phone: `+15612${uniq().slice(-6)}` });
    driverUserId = driverUser._id;
    driverId = (await Driver.create({ user: driverUser._id, name: 'Driver', licenseNumber: `PENDING_${driverUser._id}` }))._id;
    notifyStub = sinon.stub(NotificationService, 'sendNotification').resolves();
  });

  after(async function () {
    notifyStub.restore();
    await stopTestDB();
  });

  it('accepts GPS pings while unloading', async function () {
    const booking = await unloadingBooking();
    const tracking = await TrackingService.recordLocation(
      booking._id.toString(), driverId.toString(), { latitude: 1, longitude: 1, accuracy: 10 }
    );
    expect(tracking).to.exist;
  });

  it('accepts loading images while unloading', async function () {
    const booking = await unloadingBooking();
    const docs = await DocumentService.uploadLoadingImages(booking._id, [], driverUserId);
    expect(docs).to.be.an('array');
  });

  it('still rejects GPS pings for a trip that has not started', async function () {
    const booking = await unloadingBooking({ status: 'assigned' });
    try {
      await TrackingService.recordLocation(
        booking._id.toString(), driverId.toString(), { latitude: 1, longitude: 1, accuracy: 10 }
      );
      expect.fail('expected a 400');
    } catch (err) {
      expect(err.statusCode).to.equal(400);
    }
  });

  it('lists an unloading trip under the customer\'s in-transit filter', async function () {
    const booking = await unloadingBooking();
    const result = await CustomerService.getBookingHistory(customerId, { status: 'in-transit' });
    expect(result.data.map((b) => String(b._id))).to.include(String(booking._id));
  });
});
