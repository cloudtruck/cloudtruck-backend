import { expect } from 'chai';
import { startTestDB, stopTestDB } from './setup.js';
import Booking from '../src/models/booking.model.js';
import Customer from '../src/models/customer.model.js';
import Driver from '../src/models/driver.model.js';
import User from '../src/models/user.model.js';
import DriverService from '../src/services/driver.service.js';

const uniq = () => `${Date.now()}${Math.floor(Math.random() * 100000)}`;

// A driver must not delete their account while a trip assigned to them is in progress.
describe('DriverService.deleteMyAccount active-trip guard', function () {
  let customerId;

  const makeDriver = async () => {
    const user = await User.create({ role: 'driver', status: 'active', phone: `+15621${uniq().slice(-6)}` });
    const driver = await Driver.create({ user: user._id, name: 'Driver', licenseNumber: `PENDING_${user._id}` });
    return { userId: user._id, driverId: driver._id };
  };

  const tripFor = (driverId, status) => Booking.create({
    bookingId: `BKDEL${uniq()}`,
    customer: customerId,
    driver: driverId,
    status,
    pickup: { city: 'CityA', address: 'Addr', location: { type: 'Point', coordinates: [0, 0] } },
    drop: { city: 'CityB', address: 'Addr', location: { type: 'Point', coordinates: [1, 1] } },
    materialType: 'FMCG',
    weight: { value: 1, unit: 'tons' },
    truckTypeNeeded: '17ft',
    bodyType: 'open',
    advanceRequired: 0,
    loadDate: new Date(),
    loadTime: '10:00',
  });

  before(async function () {
    await startTestDB();
    const customerUser = await User.create({ role: 'customer', status: 'active', phone: `+15620${uniq().slice(-6)}` });
    customerId = (await Customer.create({ user: customerUser._id, companyName: 'Cust' }))._id;
  });

  after(async function () {
    await stopTestDB();
  });

  for (const status of ['assigned', 'reached-pickup', 'loaded', 'in-transit', 'unloading']) {
    it(`blocks deletion while a trip is ${status}`, async function () {
      const { userId, driverId } = await makeDriver();
      await tripFor(driverId, status);
      try {
        await DriverService.deleteMyAccount(userId);
        expect.fail('expected a 400');
      } catch (err) {
        expect(err.statusCode).to.equal(400);
      }
      expect((await Driver.findById(driverId).lean()).isDeleted).to.not.equal(true);
    });
  }

  it('allows deletion once the trip is delivered', async function () {
    const { userId, driverId } = await makeDriver();
    await tripFor(driverId, 'delivered');
    await DriverService.deleteMyAccount(userId);
    expect((await Driver.findById(driverId).lean()).isDeleted).to.equal(true);
  });
});
