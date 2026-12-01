import { expect } from 'chai';
import { startTestDB, stopTestDB } from './setup.js';
import DriverService from '../src/services/driver.service.js';
import User from '../src/models/user.model.js';
import Driver from '../src/models/driver.model.js';
import ApiError from '../src/utils/ApiError.js';

describe('DriverService.createDriver - dual-role phone identity', function () {
  let actorUser;

  before(async function () {
    await startTestDB();
    await User.syncIndexes();
  });

  after(async function () {
    await stopTestDB();
  });

  beforeEach(async function () {
    actorUser = await User.create({ email: 'staff-drv@cloudtruck.test', role: 'staff', status: 'active' });
  });

  afterEach(async function () {
    await Promise.all([User.deleteMany({}), Driver.deleteMany({})]);
  });

  it('creates a driver User and profile even when the phone is already owned by a customer User', async function () {
    const customerUser = await User.create({ phone: '918459727030', role: 'customer', status: 'active' });

    const driver = await DriverService.createDriver(
      {
        name: 'Ramesh Driver',
        licenseNumber: 'DL-2026-0001',
        licenseExpiry: '2030-01-01',
        newUser: { phone: '8459727030' }
      },
      actorUser._id
    );

    expect(driver).to.not.be.null;
    expect(driver.user.toString()).to.not.equal(customerUser._id.toString());

    const driverUser = await User.findById(driver.user);
    expect(driverUser.role).to.equal('driver');
    expect(driverUser.phone).to.equal('918459727030');
  });

  it('rejects duplicate driver creation for the same phone with ApiError 409', async function () {
    await DriverService.createDriver(
      {
        name: 'First Driver',
        licenseNumber: 'DL-2026-0002',
        licenseExpiry: '2030-01-01',
        newUser: { phone: '918459727031' }
      },
      actorUser._id
    );

    let err = null;
    try {
      await DriverService.createDriver(
        {
          name: 'Second Driver',
          licenseNumber: 'DL-2026-0003',
          licenseExpiry: '2030-01-01',
          newUser: { phone: '+91 84597-27031' }
        },
        actorUser._id
      );
    } catch (e) {
      err = e;
    }

    expect(err).to.be.an.instanceOf(ApiError);
    expect(err.statusCode).to.equal(409);
  });
});
