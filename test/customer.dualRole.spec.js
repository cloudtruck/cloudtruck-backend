import { expect } from 'chai';
import { startTestDB, stopTestDB } from './setup.js';
import CustomerService from '../src/services/customer.service.js';
import User from '../src/models/user.model.js';
import Customer from '../src/models/customer.model.js';
import ApiError from '../src/utils/ApiError.js';

describe('CustomerService.createCustomer - dual-role phone identity', function () {
  let actorUser;

  before(async function () {
    await startTestDB();
    await User.syncIndexes();
  });

  after(async function () {
    await stopTestDB();
  });

  beforeEach(async function () {
    actorUser = await User.create({ email: 'staff-cust@cloudtruck.test', role: 'staff', status: 'active' });
  });

  afterEach(async function () {
    await Promise.all([User.deleteMany({}), Customer.deleteMany({})]);
  });

  it('creates a customer User and profile even when the phone is already owned by a driver User', async function () {
    const driverUser = await User.create({ phone: '918459727020', role: 'driver', status: 'active' });

    const customer = await CustomerService.createCustomer(
      { phone: '8459727020', companyName: 'Dual Role Logistics' },
      { actorUserId: actorUser._id }
    );

    expect(customer).to.not.be.null;
    expect(customer.user.toString()).to.not.equal(driverUser._id.toString());

    const customerUser = await User.findById(customer.user);
    expect(customerUser.role).to.equal('customer');
    expect(customerUser.phone).to.equal('918459727020');
  });

  it('rejects duplicate customer creation for the same phone with ApiError 409', async function () {
    await CustomerService.createCustomer(
      { phone: '918459727021', companyName: 'First Co' },
      { actorUserId: actorUser._id }
    );

    let err = null;
    try {
      await CustomerService.createCustomer(
        { phone: '+91 84597-27021', companyName: 'Second Co' },
        { actorUserId: actorUser._id }
      );
    } catch (e) {
      err = e;
    }

    expect(err).to.be.an.instanceOf(ApiError);
    expect(err.statusCode).to.equal(409);
  });
});
