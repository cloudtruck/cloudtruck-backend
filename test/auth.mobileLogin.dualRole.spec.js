import { expect } from 'chai';
import { startTestDB, stopTestDB } from './setup.js';
import AuthService from '../src/services/auth.service.js';
import User from '../src/models/user.model.js';
import Customer from '../src/models/customer.model.js';
import Driver from '../src/models/driver.model.js';
import Supplier from '../src/models/supplier.model.js';

describe('AuthService.mobileLogin - dual/multi-role phone identity', function () {
  before(async function () {
    await startTestDB();
    await User.syncIndexes();
  });

  after(async function () {
    await stopTestDB();
  });

  afterEach(async function () {
    await Promise.all([
      User.deleteMany({}),
      Customer.deleteMany({}),
      Driver.deleteMany({}),
      Supplier.deleteMany({})
    ]);
  });

  it('creates separate User and profile records for customer, driver, and supplier on the same phone without 403', async function () {
    const custLogin = await AuthService.mobileLogin('8459727010', 'customer', { deviceModel: 'iOS' });
    expect(custLogin.user.role).to.equal('customer');
    expect(custLogin.user.phone).to.equal('918459727010');

    const custProfileBefore = await Customer.findOne({ user: custLogin.user._id });
    expect(custProfileBefore).to.not.be.null;

    // Second role with different phone formatting — must NOT throw 403
    const driverLogin = await AuthService.mobileLogin('+91 84597-27010', 'driver', { deviceModel: 'Android' });
    expect(driverLogin.user.role).to.equal('driver');
    expect(driverLogin.user._id.toString()).to.not.equal(custLogin.user._id.toString());

    const driverProfile = await Driver.findOne({ user: driverLogin.user._id });
    expect(driverProfile).to.not.be.null;

    // Third role: supplier
    const supplierLogin = await AuthService.mobileLogin('918459727010', 'supplier', {});
    expect(supplierLogin.user.role).to.equal('supplier');
    expect(supplierLogin.user._id.toString()).to.not.equal(custLogin.user._id.toString());
    expect(supplierLogin.user._id.toString()).to.not.equal(driverLogin.user._id.toString());

    const supplierProfile = await Supplier.findOne({ user: supplierLogin.user._id });
    expect(supplierProfile).to.not.be.null;

    // Earlier customer user and profile remain untouched
    const custUserAfter = await User.findById(custLogin.user._id);
    const custProfileAfter = await Customer.findOne({ user: custLogin.user._id });
    expect(custUserAfter).to.not.be.null;
    expect(custProfileAfter._id.toString()).to.equal(custProfileBefore._id.toString());
  });

  it('reuses existing User on repeat login for the same (phone, role)', async function () {
    const first = await AuthService.mobileLogin('8459727011', 'customer');
    const second = await AuthService.mobileLogin('+918459727011', 'customer');

    expect(second.user._id.toString()).to.equal(first.user._id.toString());
    const count = await User.countDocuments({ phone: '918459727011', role: 'customer', isDeleted: false });
    expect(count).to.equal(1);
  });
});
