import { expect } from 'chai';
import { startTestDB, stopTestDB } from './setup.js';
import Booking from '../src/models/booking.model.js';
import Customer from '../src/models/customer.model.js';
import User from '../src/models/user.model.js';
import Driver from '../src/models/driver.model.js';
import BookingService from '../src/services/booking.service.js';

const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1000)}`;

async function createOpenBooking() {
  const user = await User.create({ role: 'customer', status: 'active', phone: `+1555${uniq().slice(-9)}` });
  const customer = await Customer.create({ user: user._id, companyName: 'TestCo' });
  return Booking.create({
    bookingId: `BK${uniq()}`,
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
    status: 'created',
  });
}

async function createDriver(fields) {
  const user = await User.create({ role: 'driver', status: 'active', phone: `+1556${uniq().slice(-9)}` });
  return Driver.create({ user: user._id, name: 'New Driver', licenseNumber: `PENDING_${user._id}`, ...fields });
}

async function expectRejection(promise) {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error('Expected expressInterest to reject');
}

describe('BookingService.expressInterest without KYC or vehicle gates', function () {
  before(startTestDB);
  after(stopTestDB);

  it('records interest for a driver with pending KYC and no vehicle', async function () {
    const booking = await createOpenBooking();
    const driver = await createDriver({ kycStatus: 'pending', accountInfoStatus: 'pending' });

    await BookingService.expressInterest(booking._id, driver._id);

    const saved = await Booking.findById(booking._id);
    expect(saved.interestedDrivers).to.have.length(1);
    expect(String(saved.interestedDrivers[0].driver)).to.equal(String(driver._id));
  });

  it('records interest for a driver whose KYC was rejected', async function () {
    const booking = await createOpenBooking();
    const driver = await createDriver({ kycStatus: 'submitted', accountInfoStatus: 'rejected' });

    await BookingService.expressInterest(booking._id, driver._id, 'driver', 9500);

    const saved = await Booking.findById(booking._id);
    expect(saved.interestedDrivers).to.have.length(1);
    expect(saved.interestedDrivers[0].offeredPrice).to.equal(9500);
  });

  it('records interest for a driver whose KYC is under review', async function () {
    const booking = await createOpenBooking();
    const driver = await createDriver({ kycStatus: 'submitted', accountInfoStatus: 'submitted' });

    await BookingService.expressInterest(booking._id, driver._id);

    const saved = await Booking.findById(booking._id);
    expect(saved.interestedDrivers).to.have.length(1);
  });

  it('records interest for an employee driver the same way as an individual driver', async function () {
    const booking = await createOpenBooking();
    const driver = await createDriver({ driverRole: 'employee', kycStatus: 'pending' });

    await BookingService.expressInterest(booking._id, driver._id);

    const saved = await Booking.findById(booking._id);
    expect(String(saved.interestedDrivers[0].driver)).to.equal(String(driver._id));
  });

  it('rejects a duplicate interest from the same driver with 409', async function () {
    const booking = await createOpenBooking();
    const driver = await createDriver({ kycStatus: 'pending' });
    await BookingService.expressInterest(booking._id, driver._id);

    const err = await expectRejection(BookingService.expressInterest(booking._id, driver._id));

    expect(err.statusCode).to.equal(409);
  });

  it('rejects interest on a load that is no longer open with 400', async function () {
    const booking = await createOpenBooking();
    await Booking.updateOne({ _id: booking._id }, { status: 'assigned' });
    const driver = await createDriver({ kycStatus: 'pending' });

    const err = await expectRejection(BookingService.expressInterest(booking._id, driver._id));

    expect(err.statusCode).to.equal(400);
  });
});
