import { expect } from 'chai';
import { startTestDB, stopTestDB } from './setup.js';
import User from '../src/models/user.model.js';

describe('User model - (phone, role) & (email, role) identity', function () {
  before(async function () {
    await startTestDB();
    await User.syncIndexes();
  });

  after(async function () {
    await stopTestDB();
  });

  afterEach(async function () {
    await User.deleteMany({});
  });

  it('allows the same phone to hold customer, driver, and supplier roles simultaneously', async function () {
    const customer = await User.create({ phone: '+91 84597-27003', role: 'customer' });
    const driver = await User.create({ phone: '918459727003', role: 'driver' });
    const supplier = await User.create({ phone: '8459727003', role: 'supplier' });

    expect(customer.phone).to.equal('918459727003');
    expect(driver.phone).to.equal('918459727003');
    expect(supplier.phone).to.equal('918459727003');
    expect(new Set([customer._id.toString(), driver._id.toString(), supplier._id.toString()]).size).to.equal(3);
  });

  it('rejects duplicate active (phone, role) with E11000', async function () {
    await User.create({ phone: '8459727004', role: 'customer' });

    let err = null;
    try {
      await User.create({ phone: '+918459727004', role: 'customer' });
    } catch (e) {
      err = e;
    }

    expect(err).to.not.be.null;
    expect(err.code).to.equal(11000);
  });

  it('allows recreating (phone, role) when the previous user is soft-deleted', async function () {
    const oldUser = await User.create({ phone: '8459727005', role: 'driver' });
    await oldUser.softDelete(oldUser._id);

    const newUser = await User.create({ phone: '8459727005', role: 'driver' });
    expect(newUser._id.toString()).to.not.equal(oldUser._id.toString());
    expect(newUser.isDeleted).to.equal(false);
  });

  it('scopes email uniqueness to (email, role)', async function () {
    await User.create({ email: 'shared@cloudtruck.test', role: 'staff' });
    const second = await User.create({ email: 'shared@cloudtruck.test', role: 'customer', phone: '8459727006' });
    expect(second.role).to.equal('customer');

    let err = null;
    try {
      await User.create({ email: 'shared@cloudtruck.test', role: 'staff' });
    } catch (e) {
      err = e;
    }
    expect(err).to.not.be.null;
    expect(err.code).to.equal(11000);
  });

  it('User.findByPhone(phone, role) requires a role and returns only that role user', async function () {
    const customer = await User.create({ phone: '8459727007', role: 'customer' });
    const driver = await User.create({ phone: '8459727007', role: 'driver' });

    expect(() => User.findByPhone('8459727007')).to.throw();

    const foundCustomer = await User.findByPhone('+91 84597-27007', 'customer');
    const foundDriver = await User.findByPhone('918459727007', 'driver');
    const foundSupplier = await User.findByPhone('8459727007', 'supplier');

    expect(foundCustomer._id.toString()).to.equal(customer._id.toString());
    expect(foundDriver._id.toString()).to.equal(driver._id.toString());
    expect(foundSupplier).to.be.null;
  });
});
