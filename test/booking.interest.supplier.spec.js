import { expect } from 'chai';
import { startTestDB, stopTestDB } from './setup.js';
import Booking from '../src/models/booking.model.js';
import Customer from '../src/models/customer.model.js';
import User from '../src/models/user.model.js';
import Driver from '../src/models/driver.model.js';
import Supplier from '../src/models/supplier.model.js';
import Vehicle from '../src/models/vehicle.model.js';
import { expressInterest, getAvailableLoads } from '../src/controllers/booking.controller.js';

const uniq = () => `${Date.now()}${Math.floor(Math.random() * 100000)}`;

async function createOpenBooking(truckTypeNeeded = '17ft') {
  const user = await User.create({ role: 'customer', status: 'active', phone: `+1555${uniq().slice(-9)}` });
  const customer = await Customer.create({ user: user._id, companyName: 'TestCo' });
  return Booking.create({
    bookingId: `BK${uniq()}`,
    customer: customer._id,
    pickup: { city: 'CityA', address: 'Addr', location: { type: 'Point', coordinates: [77.5946, 12.9716] } },
    drop: { city: 'CityB', address: 'Addr', location: { type: 'Point', coordinates: [77.7046, 12.9716] } },
    materialType: 'FMCG',
    weight: { value: 1, unit: 'tons' },
    truckTypeNeeded,
    bodyType: 'open',
    advanceRequired: 0,
    loadDate: new Date(),
    loadTime: '10:00',
    status: 'created',
  });
}

async function createSupplierUser(verificationStatus) {
  const user = await User.create({ role: 'supplier', status: 'active', phone: `+1557${uniq().slice(-9)}` });
  const supplier = await Supplier.create({
    user: user._id,
    supplierType: 'company',
    displayName: 'Fleet Co',
    phone: user.phone,
    verificationStatus,
  });
  return { user, supplier };
}

async function createDriverUser(fields) {
  const user = await User.create({ role: 'driver', status: 'active', phone: `+1556${uniq().slice(-9)}` });
  const driver = await Driver.create({ user: user._id, name: 'Drv', licenseNumber: `PENDING_${user._id}`, ...fields });
  return { user, driver };
}

// Run an express handler the way the router does and capture the outcome
function run(handler, { user, params = {}, body = {}, query = {} }) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(payload) { resolve({ res: this, payload }); return this; },
    };
    handler({ user, params, body, query }, res, (err) => resolve({ err }));
  });
}

describe('Interest on available loads — supplier (owner) and driver', function () {
  before(startTestDB);
  after(stopTestDB);

  afterEach(async function () {
    await Promise.all([
      Booking.deleteMany({}), Customer.deleteMany({}), User.deleteMany({}),
      Driver.deleteMany({}), Supplier.deleteMany({}), Vehicle.deleteMany({}),
    ]);
  });

  it('driver with pending KYC and no vehicle records interest (no KYC gate)', async function () {
    const booking = await createOpenBooking();
    const { user, driver } = await createDriverUser({ kycStatus: 'pending', accountInfoStatus: 'pending' });
    const sent = await run(expressInterest, { user, params: { id: String(booking._id) } });
    expect(sent.err, sent.err && sent.err.message).to.not.exist;
    expect(sent.res.statusCode).to.equal(200);
    const saved = await Booking.findById(booking._id);
    expect(String(saved.interestedDrivers[0].driver)).to.equal(String(driver._id));
  });

  it('a supplier whose verification is pending can send interest (no verification gate)', async function () {
    const booking = await createOpenBooking();
    const { user, supplier } = await createSupplierUser('pending');
    const sent = await run(expressInterest, { user, params: { id: String(booking._id) } });
    expect(sent.err, sent.err && sent.err.message).to.not.exist;
    expect(sent.res.statusCode).to.equal(200);
    const saved = await Booking.findById(booking._id);
    expect(String(saved.interestedDrivers[0].supplier)).to.equal(String(supplier._id));
  });

  it('a verified supplier without a matching vehicle can still send interest (no vehicle gate)', async function () {
    const booking = await createOpenBooking('17ft');
    const { user, supplier } = await createSupplierUser('verified');
    const sent = await run(expressInterest, { user, params: { id: String(booking._id) } });
    expect(sent.err, sent.err && sent.err.message).to.not.exist;
    const saved = await Booking.findById(booking._id);
    expect(String(saved.interestedDrivers[0].supplier)).to.equal(String(supplier._id));
  });

  it('a user with neither a supplier nor a driver profile gets a 404', async function () {
    const booking = await createOpenBooking();
    const user = await User.create({ role: 'supplier', status: 'active', phone: `+1558${uniq().slice(-9)}` });
    const { err } = await run(expressInterest, { user, params: { id: String(booking._id) } });
    expect(err.statusCode).to.equal(404);
  });

  it('a verified supplier with a matching vehicle records interest under the supplier and sees it in available loads', async function () {
    const booking = await createOpenBooking('17ft');
    const { user, supplier } = await createSupplierUser('verified');
    await Vehicle.create({
      vehicleNumber: `KA01AB${uniq().slice(-4)}`,
      truckType: '17ft',
      supplierOwner: supplier._id,
      verificationStatus: 'verified',
      bodyType: 'open',
      capacity: { value: 5, unit: 'tons' },
      length: { value: 17, unit: 'ft' },
      expiryDates: { insurance: new Date(Date.now() + 365 * 24 * 3600 * 1000) },
    });

    const sent = await run(expressInterest, {
      user, params: { id: String(booking._id) }, body: { offeredPrice: 12000 },
    });
    expect(sent.err, sent.err && sent.err.message).to.not.exist;
    expect(sent.res.statusCode).to.equal(200);

    const saved = await Booking.findById(booking._id);
    expect(saved.interestedDrivers).to.have.length(1);
    expect(String(saved.interestedDrivers[0].supplier)).to.equal(String(supplier._id));
    expect(saved.interestedDrivers[0].driver).to.equal(null);
    expect(saved.interestedDrivers[0].offeredPrice).to.equal(12000);

    const listed = await run(getAvailableLoads, { user });
    expect(listed.err, listed.err && listed.err.message).to.not.exist;
    const load = listed.payload.data.loads.find((l) => String(l._id || l.id) === String(booking._id));
    expect(load, 'load should be listed').to.exist;
    expect(load.alreadyInterested).to.equal(true);
    expect(load.myOfferedPrice).to.equal(12000);
  });

  it('a supplier (even unverified) can view all open loads, unfiltered by fleet', async function () {
    await createOpenBooking('17ft');
    await createOpenBooking('32ft');
    const { user } = await createSupplierUser('pending');
    const listed = await run(getAvailableLoads, { user });
    expect(listed.payload.data.loads).to.have.length(2);
    expect(listed.payload.data.loads.every((l) => l.alreadyInterested === false)).to.equal(true);
  });
});
