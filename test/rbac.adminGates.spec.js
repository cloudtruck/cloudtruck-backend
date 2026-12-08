import { expect } from 'chai';
import request from 'supertest';
import { startTestDB, stopTestDB, makeAuthHeaderForRole, app } from './setup.js';
import User from '../src/models/user.model.js';
import Staff from '../src/models/staff.model.js';
import RoleTemplate from '../src/models/roleTemplate.model.js';

// Phase 1 of docs/RBAC_FIX_PLAN.md: admin-only gates (C1, C2, C3, C5).
// Denial cases must fail on the pre-fix code; super-admin cases must keep passing.

const uniquePhone = (prefix) => `+1555${prefix}${Date.now().toString().slice(-5)}`;

const staffRegistrationBody = (role) => ({
  email: `reg-${role}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@example.com`,
  password: 'Passw0rdTest',
  role,
  name: 'New Hire',
  workingHours: { start: '09:00', end: '18:00' }
});

describe('Phase 1 admin gates (C1, C2, C3, C5)', function() {
  let staffAuth;
  let customerAuth;
  let superAdminAuth;

  before(async function() {
    await startTestDB();
    staffAuth = await makeAuthHeaderForRole('staff');
    customerAuth = await makeAuthHeaderForRole('customer');
    superAdminAuth = await makeAuthHeaderForRole('super-admin');
  });

  after(async function() {
    await stopTestDB();
  });

  describe('C1: staff registration', function() {
    it('denies a staff caller with 403, even with staff.manage', async function() {
      const res = await request(app)
        .post('/api/v1/auth/register/staff')
        .set('Authorization', staffAuth)
        .send(staffRegistrationBody('staff'));

      expect(res.status).to.equal(403);
    });

    it('lets super-admin create a staff user', async function() {
      const res = await request(app)
        .post('/api/v1/auth/register/staff')
        .set('Authorization', superAdminAuth)
        .send(staffRegistrationBody('staff'));

      expect(res.status).to.equal(201);
    });

    it('rejects creating a super-admin account through the API', async function() {
      const res = await request(app)
        .post('/api/v1/auth/register/staff')
        .set('Authorization', superAdminAuth)
        .send(staffRegistrationBody('super-admin'));

      expect(res.status).to.equal(400);
    });
  });

  describe('C2: role templates are super-admin only', function() {
    it('lets a staff holder of staff.manage read the template list', async function() {
      const res = await request(app)
        .get('/api/v1/role-templates')
        .set('Authorization', staffAuth);

      expect(res.status).to.equal(200);
    });

    it('denies a staff member without staff.manage on list and get-by-id with 403', async function() {
      const ungranted = await User.create({ role: 'staff', status: 'active', email: `tpl-read-${Date.now()}@example.com` });
      await Staff.create({ user: ungranted._id, name: 'No Grants Reader', permissions: [] });
      const ungrantedAuth = `Bearer ${ungranted.generateAccessToken()}`;
      const template = await RoleTemplate.create({ templateName: `Read Target ${Date.now()}`, description: 'x', category: 'custom' });

      const listRes = await request(app)
        .get('/api/v1/role-templates')
        .set('Authorization', ungrantedAuth);
      const getRes = await request(app)
        .get(`/api/v1/role-templates/${template._id}`)
        .set('Authorization', ungrantedAuth);

      expect(listRes.status).to.equal(403);
      expect(getRes.status).to.equal(403);
    });

    it('denies a staff holder of staff.manage on create with 403', async function() {
      const res = await request(app)
        .post('/api/v1/role-templates')
        .set('Authorization', staffAuth)
        .send({ templateName: `Staff Made ${Date.now()}`, description: 'x', category: 'custom', permissions: [] });

      expect(res.status).to.equal(403);
    });

    it('denies a staff holder of staff.manage on edit and delete with 403', async function() {
      const template = await RoleTemplate.create({ templateName: `Edit Target ${Date.now()}`, description: 'x', category: 'custom' });

      const patchRes = await request(app)
        .patch(`/api/v1/role-templates/${template._id}`)
        .set('Authorization', staffAuth)
        .send({ permissions: [] });
      const deleteRes = await request(app)
        .delete(`/api/v1/role-templates/${template._id}`)
        .set('Authorization', staffAuth);

      expect(patchRes.status).to.equal(403);
      expect(deleteRes.status).to.equal(403);
    });

    it('lets super-admin create a role template', async function() {
      const res = await request(app)
        .post('/api/v1/role-templates')
        .set('Authorization', superAdminAuth)
        .send({ templateName: `Admin Made ${Date.now()}`, description: 'x', category: 'custom', permissions: [] });

      expect(res.status).to.equal(201);
    });
  });

  describe('C3: blocking accounts', function() {
    let staffTarget;
    let customerTarget;

    before(async function() {
      staffTarget = await User.create({ role: 'staff', status: 'active', email: `target-${Date.now()}@example.com` });
      customerTarget = await User.create({ role: 'customer', status: 'active', phone: uniquePhone('7') });
    });

    it('denies a staff caller blocking another staff account with 403', async function() {
      const res = await request(app)
        .post(`/api/v1/auth/block/${staffTarget._id}`)
        .set('Authorization', staffAuth);

      expect(res.status).to.equal(403);
    });

    it('denies a staff member without staff.manage blocking a customer with 403', async function() {
      const ungrantedStaff = await User.create({ role: 'staff', status: 'active', email: `ungranted-${Date.now()}@example.com` });
      await Staff.create({ user: ungrantedStaff._id, name: 'No Grants', permissions: [] });
      const ungrantedAuth = `Bearer ${ungrantedStaff.generateAccessToken()}`;

      const res = await request(app)
        .post(`/api/v1/auth/block/${customerTarget._id}`)
        .set('Authorization', ungrantedAuth);

      expect(res.status).to.equal(403);
    });

    it('lets a staff caller block a customer account', async function() {
      const res = await request(app)
        .post(`/api/v1/auth/block/${customerTarget._id}`)
        .set('Authorization', staffAuth);

      expect(res.status).to.equal(200);
    });

    it('denies a staff holder of staff.manage blocking a supplier account with 403', async function() {
      const supplierTarget = await User.create({ role: 'supplier', status: 'active', phone: uniquePhone('8') });

      const res = await request(app)
        .post(`/api/v1/auth/block/${supplierTarget._id}`)
        .set('Authorization', staffAuth);

      expect(res.status).to.equal(403);
    });

    it('lets super-admin block a supplier account', async function() {
      const supplierTarget = await User.create({ role: 'supplier', status: 'active', phone: uniquePhone('9') });

      const res = await request(app)
        .post(`/api/v1/auth/block/${supplierTarget._id}`)
        .set('Authorization', superAdminAuth);

      expect(res.status).to.equal(200);
    });

    it('lets super-admin block a staff account', async function() {
      const res = await request(app)
        .post(`/api/v1/auth/block/${staffTarget._id}`)
        .set('Authorization', superAdminAuth);

      expect(res.status).to.equal(200);
    });

    it('denies a staff caller unblocking a staff account with 403', async function() {
      const blockedStaff = await User.create({ role: 'staff', status: 'blocked', email: `blocked-${Date.now()}@example.com` });

      const res = await request(app)
        .post(`/api/v1/auth/unblock/${blockedStaff._id}`)
        .set('Authorization', staffAuth);

      expect(res.status).to.equal(403);
    });

    it('lets super-admin unblock a staff account', async function() {
      const blockedStaff = await User.create({ role: 'staff', status: 'blocked', email: `unblock-${Date.now()}@example.com` });

      const res = await request(app)
        .post(`/api/v1/auth/unblock/${blockedStaff._id}`)
        .set('Authorization', superAdminAuth);

      expect(res.status).to.equal(200);
    });
  });

  describe('C5: company addresses are super-admin only', function() {
    const addressBody = {
      name: 'HQ',
      address: '1 Road',
      city: 'CityA',
      state: 'StateA',
      pincode: '560001'
    };

    it('denies a customer adding an address with 403', async function() {
      const res = await request(app)
        .post('/api/v1/organization/addresses')
        .set('Authorization', customerAuth)
        .send(addressBody);

      expect(res.status).to.equal(403);
    });

    it('denies a staff holder of staff.manage adding an address with 403', async function() {
      const res = await request(app)
        .post('/api/v1/organization/addresses')
        .set('Authorization', staffAuth)
        .send(addressBody);

      expect(res.status).to.equal(403);
    });

    it('lets super-admin add an address', async function() {
      const res = await request(app)
        .post('/api/v1/organization/addresses')
        .set('Authorization', superAdminAuth)
        .send(addressBody);

      expect(res.status).to.equal(201);
    });
  });
});
