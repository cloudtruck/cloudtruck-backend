import { expect } from 'chai';
import sinon from 'sinon';
import { startTestDB, stopTestDB } from './setup.js';
import Booking from '../src/models/booking.model.js';
import Customer from '../src/models/customer.model.js';
import Driver from '../src/models/driver.model.js';
import User from '../src/models/user.model.js';
import BookingService from '../src/services/booking.service.js';
import NotificationService from '../src/services/notification.service.js';

const uniq = () => `${Date.now()}${Math.floor(Math.random() * 100000)}`;
const CHAIN = ['driver-en-route', 'reached-pickup', 'loaded', 'in-transit', 'reached-destination', 'unloading', 'delivered', 'pod-received', 'closed'];

describe('booking status notifications', function () {
  let customerUser, customer, driver, driverUser, admin, notifyStub;

  const newBooking = (status, extra = {}) => Booking.create({
    bookingId: `BKSN${uniq()}`,
    customer: customer._id,
    status,
    pickup: { city: 'A', address: 'Addr', location: { type: 'Point', coordinates: [0, 0] } },
    drop: { city: 'B', address: 'Addr', location: { type: 'Point', coordinates: [1, 1] } },
    materialType: 'FMCG',
    weight: { value: 1, unit: 'tons' },
    truckTypeNeeded: '17ft',
    bodyType: 'open',
    advanceRequired: 0,
    loadDate: new Date(),
    loadTime: '10:00',
    ...extra,
  });

  before(async function () {
    await startTestDB();
    customerUser = await User.create({ role: 'customer', status: 'active', phone: `+15561${uniq().slice(-6)}` });
    customer = await Customer.create({ user: customerUser._id, companyName: 'NotifyCo' });
    driverUser = await User.create({ role: 'driver', status: 'active', phone: `+15562${uniq().slice(-6)}` });
    driver = await Driver.create({ user: driverUser._id, name: 'Notify Driver', licenseNumber: `SN${uniq()}` });
    admin = await User.create({ role: 'super-admin', status: 'active' });
    notifyStub = sinon.stub(NotificationService, 'sendNotification').resolves();
  });
  beforeEach(() => notifyStub.resetHistory());
  after(async function () { notifyStub.restore(); await stopTestDB(); });

  it('notifies the customer on every step from assigned to closed', async function () {
    const b = await newBooking('assigned', { driver: driver._id });
    for (const status of CHAIN) {
      notifyStub.resetHistory();
      await BookingService.updateStatus(b._id.toString(), status, admin, {});
      const toCustomer = notifyStub.getCalls().map((c) => c.args[0])
        .filter((n) => String(n.recipient) === String(customerUser._id) && n.type === `booking_${status}`);
      expect(toCustomer, status).to.have.length(1);
      expect(toCustomer[0].channels, status).to.not.include('sms');
    }
  });

  it('notifies the customer and the assigned driver when a booking is cancelled', async function () {
    const b = await newBooking('assigned', { driver: driver._id });
    await BookingService.updateStatus(b._id.toString(), 'cancelled', admin, {});
    const sent = notifyStub.getCalls().map((c) => c.args[0]);
    expect(sent.some((n) => String(n.recipient) === String(customerUser._id) && n.type === 'booking_cancelled')).to.equal(true);
    expect(sent.some((n) => String(n.recipient) === String(driverUser._id) && n.type === 'booking_cancelled')).to.equal(true);
  });

  it('keeps the status change when sending a notification fails', async function () {
    notifyStub.rejects(new Error('push provider down'));
    try {
      const b = await newBooking('assigned', { driver: driver._id });
      const res = await BookingService.updateStatus(b._id.toString(), 'driver-en-route', admin, {});
      expect(res.status).to.equal('driver-en-route');
    } finally {
      notifyStub.resolves();
    }
  });

  it('cancelBooking (the customer cancel route) also notifies the assigned driver', async function () {
    const b = await newBooking('assigned', { driver: driver._id });
    await BookingService.cancelBooking(b._id.toString(), admin, 'test reason');
    const sent = notifyStub.getCalls().map((c) => c.args[0]);
    expect(sent.some((n) => String(n.recipient) === String(driverUser._id) && n.type === 'booking_cancelled')).to.equal(true);
  });
});
