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

describe('BookingService.expressInterest KYC gate', function () {
  before(startTestDB);
  after(stopTestDB);

  it('asks a driver who has not done KYC to complete it first', async function () {
    const booking = await createOpenBooking();
    const driver = await createDriver({ kycStatus: 'pending', accountInfoStatus: 'pending' });

    const err = await expectRejection(BookingService.expressInterest(booking._id, driver._id));

    expect(err.statusCode).to.equal(403);
    expect(err.errors[0].code).to.equal('KYC_REQUIRED');
    expect(err.message).to.match(/complete your KYC/i);
  });

  it('asks a driver whose KYC was rejected to redo it', async function () {
    const booking = await createOpenBooking();
    const driver = await createDriver({ kycStatus: 'submitted', accountInfoStatus: 'rejected' });

    const err = await expectRejection(BookingService.expressInterest(booking._id, driver._id));

    expect(err.statusCode).to.equal(403);
    expect(err.errors[0].code).to.equal('KYC_REQUIRED');
  });

  it('tells a driver with submitted KYC that it is under review', async function () {
    const booking = await createOpenBooking();
    const driver = await createDriver({ kycStatus: 'submitted', accountInfoStatus: 'submitted' });

    const err = await expectRejection(BookingService.expressInterest(booking._id, driver._id));

    expect(err.statusCode).to.equal(403);
    expect(err.errors[0].code).to.equal('KYC_UNDER_REVIEW');
  });

  it('lets a verified driver past the KYC gate', async function () {
    const booking = await createOpenBooking();
    const driver = await createDriver({ kycStatus: 'verified', accountInfoStatus: 'verified', isVerified: true });

    const err = await expectRejection(BookingService.expressInterest(booking._id, driver._id));

    // Next gate: no matching verified vehicle
    expect(err.statusCode).to.equal(400);
  });
});
