import { expect } from 'chai';
import request from 'supertest';
import { startTestDB, stopTestDB, makeAuthHeaderForRole, app } from './setup.js';
import User from '../src/models/user.model.js';
import Staff from '../src/models/staff.model.js';
import Permission from '../src/models/permission.model.js';

// Phase 2 of docs/RBAC_FIX_PLAN.md: supplier.* RBAC permissions and supplier route guards.

const uniq = () => `${Date.now()}${Math.floor(Math.random() * 100000)}`;

const makeStaffWithPermissions = async (keys) => {
  const user = await User.create({ role: 'staff', status: 'active', phone: `+1561${uniq().slice(-8)}` });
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
  await Staff.create({ user: user._id, name: `Supplier Tester ${uniq()}`, permissions: permissionIds });
  return user;
};

describe('Supplier RBAC routes (supplier.* permissions)', function () {
  let grantedAuth;
  let deniedAuth;

  before(async function () {
    await startTestDB();
  });

  after(async function () {
    await stopTestDB();
  });

  beforeEach(async function () {
    const grantedUser = await makeStaffWithPermissions(['supplier.read']);
    grantedAuth = `Bearer ${grantedUser.generateAccessToken()}`;

    const deniedUser = await makeStaffWithPermissions([]);
    deniedAuth = `Bearer ${deniedUser.generateAccessToken()}`;
  });

  afterEach(async function () {
    await Promise.all([User.deleteMany({}), Staff.deleteMany({}), Permission.deleteMany({})]);
  });

  it('(a) staff holding only supplier.read can list suppliers but cannot create', async function () {
    const listRes = await request(app)
      .get('/api/v1/suppliers')
      .set('Authorization', grantedAuth);

    expect(listRes.status).to.equal(200);

    const createRes = await request(app)
      .post('/api/v1/suppliers')
      .set('Authorization', grantedAuth)
      .send({});

    expect(createRes.status).to.equal(403);
  });

  it('(b) staff without supplier.read gets 403 on GET /api/v1/suppliers', async function () {
    const res = await request(app)
      .get('/api/v1/suppliers')
      .set('Authorization', deniedAuth);

    expect(res.status).to.equal(403);
    expect(res.body.message).to.match(/Missing permission: read on supplier/);
  });

  it('(c) super-admin gets 200 on GET /api/v1/suppliers', async function () {
    const superAdminAuth = await makeAuthHeaderForRole('super-admin');
    const res = await request(app)
      .get('/api/v1/suppliers')
      .set('Authorization', superAdminAuth);

    expect(res.status).to.equal(200);
  });
});
