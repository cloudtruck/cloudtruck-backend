import { expect } from 'chai';
import { startTestDB, stopTestDB } from './setup.js';
import Booking from '../src/models/booking.model.js';
import Customer from '../src/models/customer.model.js';
import User from '../src/models/user.model.js';
import Driver from '../src/models/driver.model.js';
import Supplier from '../src/models/supplier.model.js';
import Permission from '../src/models/permission.model.js';
import Staff from '../src/models/staff.model.js';
import BookingService from '../src/services/booking.service.js';
import { mapBooking } from '../src/controllers/booking.controller.js';

const uniq = () => `${Date.now()}${Math.floor(Math.random() * 100000)}`;

async function createBookingWithInterests(driverId, supplierId) {
  const user = await User.create({ role: 'customer', status: 'active', phone: `+1555${uniq().slice(-9)}` });
  const customer = await Customer.create({ user: user._id, companyName: 'TestCo' });
  return Booking.create({
    bookingId: `BK${uniq()}`,
    customer: customer._id,
    driver: driverId,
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
    interestedDrivers: [
      { driver: driverId, offeredPrice: 12000 },
      { supplier: supplierId, offeredPrice: 15000 },
    ],
  });
}

describe('Bidding tab data — interestedDrivers populated for staff only', function () {
  before(startTestDB);
  after(stopTestDB);

  afterEach(async function () {
    await Promise.all([
      Booking.deleteMany({}), Customer.deleteMany({}), User.deleteMany({}),
      Driver.deleteMany({}), Supplier.deleteMany({}),
    ]);
  });

  async function seed() {
    const driverUser = await User.create({ role: 'driver', status: 'active', phone: `+1556${uniq().slice(-9)}` });
    const driver = await Driver.create({
      user: driverUser._id, name: 'Ravi Driver', licenseNumber: `PENDING_${driverUser._id}`,
    });
    const supplierUser = await User.create({ role: 'supplier', status: 'active', phone: `+1557${uniq().slice(-9)}` });
    const supplier = await Supplier.create({
      user: supplierUser._id, supplierType: 'company', displayName: 'Fleet Co',
      phone: supplierUser.phone, verificationStatus: 'verified',
    });
    const booking = await createBookingWithInterests(driver._id, supplier._id);
    return { driver, driverUser, supplier, supplierUser, booking };
  }

  it('staff sees driver name/phone and supplier name/phone with each offered price', async function () {
    const { driver, driverUser, supplier, supplierUser, booking } = await seed();
    const staffUser = await User.create({ role: 'staff', status: 'active', phone: `+1558${uniq().slice(-9)}` });
    // Staff detail view requires booking.read
    const readPerm = await Permission.findOneAndUpdate(
      { key: 'booking.read' },
      { key: 'booking.read', name: 'booking.read', resource: 'booking', action: 'read', isActive: true },
      { upsert: true, new: true }
    );
    await Staff.create({ user: staffUser._id, name: `CRM ${uniq()}`, permissions: [readPerm._id] });

    const fetched = await BookingService.getBookingById(String(booking._id), staffUser._id, 'staff');
    const mapped = mapBooking(fetched);

    const [driverRow, supplierRow] = mapped.interestedDrivers;
    expect(driverRow.driver).to.equal(String(driver._id));
    expect(driverRow.name).to.equal('Ravi Driver');
    expect(driverRow.phone).to.equal(driverUser.phone);
    expect(driverRow.offeredPrice).to.equal(12000);

    expect(supplierRow.supplier).to.equal(String(supplier._id));
    expect(supplierRow.name).to.equal('Fleet Co');
    expect(supplierRow.phone).to.equal(supplierUser.phone);
    expect(supplierRow.offeredPrice).to.equal(15000);
  });

  it('driver caller keeps IDs only, no other driver/supplier contact details', async function () {
    const { driver, driverUser, booking } = await seed();

    const fetched = await BookingService.getBookingById(String(booking._id), driverUser._id, 'driver');
    const mapped = mapBooking(fetched);

    const driverRow = mapped.interestedDrivers[0];
    expect(driverRow.driver).to.equal(String(driver._id));
    expect(driverRow.name).to.be.null;
    expect(driverRow.phone).to.be.null;
  });
});
