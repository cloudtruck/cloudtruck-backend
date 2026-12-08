import { expect } from 'chai';
import request from 'supertest';
import { startTestDB, stopTestDB, app } from './setup.js';
import User from '../src/models/user.model.js';
import Driver from '../src/models/driver.model.js';
import Staff from '../src/models/staff.model.js';
import Permission from '../src/models/permission.model.js';

const uniq = () => `${Date.now()}${Math.floor(Math.random() * 100000)}`;

const BANK_DETAILS = {
  accountNumber: '123456789012',
  ifscCode: 'HDFC0001234',
  accountHolderName: 'Test Holder',
  bankName: 'HDFC Bank',
};

const makeUser = async (role, prefix) => {
  const user = await User.create({ role, status: 'active', phone: `+${prefix}${uniq().slice(-9)}` });
  return { user, auth: `Bearer ${user.generateAccessToken()}` };
};

const makeDriver = async (user, name) =>
  Driver.create({ user: user._id, name, licenseNumber: `DL-${uniq()}` });

describe('PATCH /api/v1/drivers/:id - driver profile ownership', function () {
  before(startTestDB);
  after(stopTestDB);

  afterEach(async function () {
    await Promise.all([
      User.deleteMany({}),
      Driver.deleteMany({}),
      Staff.deleteMany({}),
      Permission.deleteMany({}),
    ]);
  });

  it('driver cannot update another driver profile (403) and it is left unchanged', async function () {
    const a = await makeUser('driver', '1556');
    const b = await makeUser('driver', '1557');
    const driverA = await makeDriver(a.user, 'Driver Alpha');
    await makeDriver(b.user, 'Driver Beta');

    const res = await request(app)
      .patch(`/api/v1/drivers/${driverA._id}`)
      .set('Authorization', b.auth)
      .send({ name: 'Hacked Name' });

    expect(res.status).to.equal(403);
    const reloaded = await Driver.findById(driverA._id);
    expect(reloaded.name).to.equal('Driver Alpha');
  });

  it('driver cannot send bankDetails on their own profile (403)', async function () {
    const a = await makeUser('driver', '1558');
    const driverA = await makeDriver(a.user, 'Driver Alpha');

    const res = await request(app)
      .patch(`/api/v1/drivers/${driverA._id}`)
      .set('Authorization', a.auth)
      .send({ bankDetails: BANK_DETAILS });

    expect(res.status).to.equal(403);
    const reloaded = await Driver.findById(driverA._id).select('+bankDetails');
    expect(reloaded.bankDetails?.accountNumber).to.be.undefined;
  });

  it('driver can update non-bank fields of their own profile (200)', async function () {
    const a = await makeUser('driver', '1559');
    const driverA = await makeDriver(a.user, 'Driver Alpha');

    const res = await request(app)
      .patch(`/api/v1/drivers/${driverA._id}`)
      .set('Authorization', a.auth)
      .send({ name: 'Driver Alpha Renamed' });

    expect(res.status).to.equal(200);
    const reloaded = await Driver.findById(driverA._id);
    expect(reloaded.name).to.equal('Driver Alpha Renamed');
  });

  it('staff without driver.update cannot set bankDetails (403)', async function () {
    const staff = await makeUser('staff', '1560');
    await Staff.create({ user: staff.user._id, name: 'No Perm Staff', permissions: [] });
    const a = await makeUser('driver', '1561');
    const driverA = await makeDriver(a.user, 'Driver Alpha');

    const res = await request(app)
      .patch(`/api/v1/drivers/${driverA._id}`)
      .set('Authorization', staff.auth)
      .send({ bankDetails: BANK_DETAILS });

    expect(res.status).to.equal(403);
  });

  it('staff with driver.update can set bankDetails (200)', async function () {
    const staff = await makeUser('staff', '1562');
    const perm = await Permission.create({ key: 'driver.update', name: 'driver.update', resource: 'driver', action: 'update', isActive: true });
    await Staff.create({ user: staff.user._id, name: 'Perm Staff', permissions: [perm._id] });
    const a = await makeUser('driver', '1563');
    const driverA = await makeDriver(a.user, 'Driver Alpha');

    const res = await request(app)
      .patch(`/api/v1/drivers/${driverA._id}`)
      .set('Authorization', staff.auth)
      .send({ bankDetails: BANK_DETAILS });

    expect(res.status).to.equal(200);
  });

  it('super-admin can set bankDetails without a staff record (200)', async function () {
    const admin = await makeUser('super-admin', '1564');
    const a = await makeUser('driver', '1565');
    const driverA = await makeDriver(a.user, 'Driver Alpha');

    const res = await request(app)
      .patch(`/api/v1/drivers/${driverA._id}`)
      .set('Authorization', admin.auth)
      .send({ bankDetails: BANK_DETAILS });

    expect(res.status).to.equal(200);
  });
});
