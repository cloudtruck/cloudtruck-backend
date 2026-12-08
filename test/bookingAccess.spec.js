import { expect } from 'chai';
import mongoose from 'mongoose';
import { startTestDB, stopTestDB } from './setup.js';
import Customer from '../src/models/customer.model.js';
import Driver from '../src/models/driver.model.js';
import Supplier from '../src/models/supplier.model.js';
import User from '../src/models/user.model.js';
import { assertBookingAccess } from '../src/utils/bookingAccess.js';

const uniq = () => `${Date.now()}${Math.floor(Math.random() * 100000)}`;

async function expectDenied(promise) {
  let caught;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  expect(caught, 'expected 403').to.exist;
  expect(caught.statusCode).to.equal(403);
}

describe('assertBookingAccess (unit)', function() {
  let owner;
  let otherCustomer;
  let assignedDriver;
  let otherDriver;
  let bookingSupplier;
  let otherSupplier;

  before(async function() {
    await startTestDB();

    const ownerUser = await User.create({ role: 'customer', status: 'active', phone: `+15555${uniq().slice(-6)}` });
    owner = { _id: ownerUser._id, role: 'customer', customerId: (await Customer.create({ user: ownerUser._id, companyName: 'OwnerCo' }))._id };

    const otherUser = await User.create({ role: 'customer', status: 'active', phone: `+15556${uniq().slice(-6)}` });
    await Customer.create({ user: otherUser._id, companyName: 'OtherCo' });
    otherCustomer = { _id: otherUser._id, role: 'customer' };

    const driverUser = await User.create({ role: 'driver', status: 'active', phone: `+15557${uniq().slice(-6)}` });
    assignedDriver = { _id: driverUser._id, role: 'driver', driverId: (await Driver.create({ user: driverUser._id, name: 'Assigned', licenseNumber: `PENDING_${driverUser._id}` }))._id };

    const otherDriverUser = await User.create({ role: 'driver', status: 'active', phone: `+15558${uniq().slice(-6)}` });
    otherDriver = { _id: otherDriverUser._id, role: 'driver', driverId: (await Driver.create({ user: otherDriverUser._id, name: 'Other', licenseNumber: `PENDING_${otherDriverUser._id}` }))._id };

    const supplierUser = await User.create({ role: 'supplier', status: 'active', phone: `+15559${uniq().slice(-6)}` });
    bookingSupplier = { _id: supplierUser._id, role: 'supplier', supplierId: (await Supplier.create({ user: supplierUser._id, supplierType: 'company', phone: `+15551${uniq().slice(-6)}`, displayName: 'Assigned Supplier' }))._id };

    const otherSupplierUser = await User.create({ role: 'supplier', status: 'active', phone: `+15550${uniq().slice(-6)}` });
    otherSupplier = { _id: otherSupplierUser._id, role: 'supplier', supplierId: (await Supplier.create({ user: otherSupplierUser._id, supplierType: 'company', phone: `+15552${uniq().slice(-6)}`, displayName: 'Other Supplier' }))._id };

    booking = {
      customer: owner.customerId,
      driver: assignedDriver.driverId,
      supplierEntity: bookingSupplier.supplierId,
    };
  });

  after(async function() {
    await stopTestDB();
  });

  let booking;

  it('passes the owning customer when the customer is a raw ObjectId', async function() {
    await assertBookingAccess(owner, booking);
  });

  it('passes the owning customer when the customer is a populated object', async function() {
    await assertBookingAccess(owner, { ...booking, customer: { _id: owner.customerId } });
  });

  it('throws 403 when another customer owns the booking', async function() {
    await expectDenied(assertBookingAccess(otherCustomer, booking));
  });

  it('throws 403 when the user has no customer profile', async function() {
    await expectDenied(assertBookingAccess({ _id: new mongoose.Types.ObjectId(), role: 'customer' }, booking));
  });

  it('passes the driver assigned to the booking', async function() {
    await assertBookingAccess(assignedDriver, booking);
  });

  it('throws 403 for a driver who is not assigned to the booking', async function() {
    await expectDenied(assertBookingAccess(otherDriver, booking));
  });

  it('throws 403 for an unassigned booking, even for a driver', async function() {
    await expectDenied(assertBookingAccess(assignedDriver, { ...booking, driver: null }));
  });

  it('passes the supplier that owns the booking supplier entity', async function() {
    await assertBookingAccess(bookingSupplier, booking);
  });

  it('throws 403 for a different supplier', async function() {
    await expectDenied(assertBookingAccess(otherSupplier, booking));
  });

  it('throws 403 for staff, since staff access is gated by permission at the caller', async function() {
    await expectDenied(assertBookingAccess({ _id: new mongoose.Types.ObjectId(), role: 'staff' }, booking));
  });
});
