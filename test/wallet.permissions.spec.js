import { expect } from 'chai';
import request from 'supertest';
import { startTestDB, stopTestDB, makeAuthHeaderForRole, app } from './setup.js';
import User from '../src/models/user.model.js';
import Staff from '../src/models/staff.model.js';
import Permission from '../src/models/permission.model.js';

// Phase 2 of docs/RBAC_FIX_PLAN.md (C4): wallet payouts and credits are gated by
// payout.approve and wallet.credit, not by role name alone.
// Denial cases must fail on the pre-fix code; permission-holder cases must not be 403.

const grantedPermission = async (resource, action) => {
  const key = `${resource}.${action}`;
  return Permission.findOneAndUpdate(
    { key },
    { key, name: key, resource, action, isActive: true },
    { upsert: true, new: true }
  );
};

const staffAuthWith = async (permissionIds) => {
  const user = await User.create({ role: 'staff', status: 'active', email: `wallet-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@example.com` });
  await Staff.create({ user: user._id, name: 'Wallet Test Staff', permissions: permissionIds });
  return `Bearer ${user.generateAccessToken()}`;
};

describe('Wallet payouts and credits are permission-gated (C4)', function() {
  let noGrantsAuth;
  let payoutOnlyAuth;
  let creditOnlyAuth;
  let customerAuth;
  const fakeId = '000000000000000000000000';

  before(async function() {
    await startTestDB();

    const payoutPerm = await grantedPermission('payout', 'approve');
    const creditPerm = await grantedPermission('wallet', 'credit');

    noGrantsAuth = await staffAuthWith([]);
    payoutOnlyAuth = await staffAuthWith([payoutPerm._id]);
    creditOnlyAuth = await staffAuthWith([creditPerm._id]);
    customerAuth = await makeAuthHeaderForRole('customer');
  });

  after(async function() {
    await stopTestDB();
  });

  describe('payout approval and rejection require payout.approve', function() {
    it('denies a staff member without payout.approve on approve with 403', async function() {
      const res = await request(app)
        .patch(`/api/v1/wallet/payouts/${fakeId}/approve`)
        .set('Authorization', noGrantsAuth);

      expect(res.status).to.equal(403);
    });

    it('denies a staff member without payout.approve on reject with 403', async function() {
      const res = await request(app)
        .patch(`/api/v1/wallet/payouts/${fakeId}/reject`)
        .set('Authorization', noGrantsAuth);

      expect(res.status).to.equal(403);
    });

    it('does not deny a staff member holding payout.approve', async function() {
      const res = await request(app)
        .patch(`/api/v1/wallet/payouts/${fakeId}/approve`)
        .set('Authorization', payoutOnlyAuth);

      expect(res.status).to.not.equal(403);
    });

    it('denies a customer on approve with 403', async function() {
      const res = await request(app)
        .patch(`/api/v1/wallet/payouts/${fakeId}/approve`)
        .set('Authorization', customerAuth);

      expect(res.status).to.equal(403);
    });
  });

  describe('wallet credit requires wallet.credit', function() {
    it('denies a staff member without wallet.credit with 403', async function() {
      const res = await request(app)
        .post(`/api/v1/wallet/drivers/${fakeId}/credit`)
        .set('Authorization', noGrantsAuth)
        .send({ amount: 100 });

      expect(res.status).to.equal(403);
    });

    it('does not deny a staff member holding wallet.credit', async function() {
      const res = await request(app)
        .post(`/api/v1/wallet/drivers/${fakeId}/credit`)
        .set('Authorization', creditOnlyAuth)
        .send({ amount: 100 });

      expect(res.status).to.not.equal(403);
    });
  });

  describe('payout queues and driver wallet views', function() {
    it('denies a staff member without payout.approve on the pending queue with 403', async function() {
      const res = await request(app)
        .get('/api/v1/wallet/payouts/pending')
        .set('Authorization', noGrantsAuth);

      expect(res.status).to.equal(403);
    });

    it('denies a staff member without wallet.credit on a driver wallet view with 403', async function() {
      const res = await request(app)
        .get(`/api/v1/wallet/drivers/${fakeId}`)
        .set('Authorization', noGrantsAuth);

      expect(res.status).to.equal(403);
    });
  });
});
