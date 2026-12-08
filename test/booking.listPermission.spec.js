import { expect } from 'chai';
import request from 'supertest';
import { startTestDB, stopTestDB, app } from './setup.js';
import User from '../src/models/user.model.js';
import Staff from '../src/models/staff.model.js';
import Permission from '../src/models/permission.model.js';
import { roleTemplates } from '../src/scripts/seed-role-templates.js';

const uniq = () => `${Date.now()}${Math.floor(Math.random() * 100000)}`;
const phone = (prefix) => `+1${prefix}${uniq().slice(-7)}`;

const makeUser = async (role) => {
  const data = { role, status: 'active' };
  if (['customer', 'driver'].includes(role)) data.phone = phone('560');
  if (role === 'staff' || role === 'internal') data.phone = phone('561');
  if (role === 'supplier') data.phone = phone('562');
  return User.create(data);
};

const authFor = (user) => `Bearer ${user.generateAccessToken()}`;

const makeStaffWith = async (user, keys) => {
  const permissionIds = [];
  for (const key of keys) {
    const [resource, action] = key.split('.');
    const perm = await Permission.findOneAndUpdate(
      { key },
      { key, name: key, resource, action, isActive: true },
      { upsert: true, new: true }
    );
    permissionIds.push(perm._id);
  }
  return Staff.create({ user: user._id, name: `Staff ${uniq()}`, permissions: permissionIds });
};

describe('GET /api/v1/bookings requires booking.read (list permission)', function () {
  before(startTestDB);
  after(stopTestDB);

  afterEach(async function () {
    await Promise.all([User.deleteMany({}), Staff.deleteMany({}), Permission.deleteMany({})]);
  });

  const listAs = (auth) => request(app).get('/api/v1/bookings').set('Authorization', auth);

  it('(a) staff with no permissions gets 403', async function () {
    const user = await makeUser('staff');
    await makeStaffWith(user, []);

    const res = await listAs(authFor(user));

    expect(res.status).to.equal(403);
    expect(res.body.message).to.match(/Missing permission: read on booking/);
  });

  it('(b) staff with booking.read is not 403', async function () {
    const user = await makeUser('staff');
    await makeStaffWith(user, ['booking.read']);

    const res = await listAs(authFor(user));

    expect(res.status).to.not.equal(403);
  });

  it('(c) internal user with no Staff record gets 403', async function () {
    const user = await makeUser('internal');

    const res = await listAs(authFor(user));

    expect(res.status).to.equal(403);
    expect(res.body.message).to.match(/Missing permission: read on booking/);
  });

  it('(d) internal user with a Staff record holding booking.read is not 403', async function () {
    const user = await makeUser('internal');
    await makeStaffWith(user, ['booking.read']);

    const res = await listAs(authFor(user));

    expect(res.status).to.not.equal(403);
  });

  it('(e) supplier user with no Staff record is not 403', async function () {
    const user = await makeUser('supplier');

    const res = await listAs(authFor(user));

    expect(res.status).to.not.equal(403);
  });

  it('(f) customer is not 403', async function () {
    const user = await makeUser('customer');

    const res = await listAs(authFor(user));

    expect(res.status).to.not.equal(403);
  });
});

describe('seeded role templates grant booking.read', function () {
  it('every role template includes booking.read', function () {
    expect(roleTemplates).to.be.an('array').and.not.be.empty;
    const missing = roleTemplates
      .filter((t) => !t.permissions.includes('booking.read'))
      .map((t) => t.templateName);
    expect(missing, `templates missing booking.read: ${missing.join(', ')}`).to.deep.equal([]);
  });
});
