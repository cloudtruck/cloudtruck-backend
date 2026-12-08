import { expect } from 'chai';
import request from 'supertest';
import { startTestDB, stopTestDB, makeAuthHeaderForRole, app } from './setup.js';

// Migration step 3 of docs/RBAC_FIX_PLAN.md: 'internal' is no longer a permission bypass.
// An internal user without granted permissions must be denied like any staff user.
// Super-admin behaviour must not change.

describe('internal role is not a permission bypass', function() {
  let internalAuth;
  let superAdminAuth;

  before(async function() {
    await startTestDB();
    internalAuth = await makeAuthHeaderForRole('internal');
    superAdminAuth = await makeAuthHeaderForRole('super-admin');
  });

  after(async function() {
    await stopTestDB();
  });

  it('denies an internal user without granted permissions on a staff.manage route (403)', async function() {
    const res = await request(app)
      .get('/api/v1/accounts')
      .set('Authorization', internalAuth);

    expect(res.status).to.equal(403);
  });

  it('denies an internal user on a payout approval route (403)', async function() {
    const res = await request(app)
      .get('/api/v1/wallet/payouts/pending')
      .set('Authorization', internalAuth);

    expect(res.status).to.equal(403);
  });

  it('still lets super-admin through the same staff.manage route', async function() {
    const res = await request(app)
      .get('/api/v1/accounts')
      .set('Authorization', superAdminAuth);

    expect(res.status).to.equal(200);
  });
});
