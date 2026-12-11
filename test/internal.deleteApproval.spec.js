import { expect } from 'chai';
import request from 'supertest';
import { startTestDB, stopTestDB, makeAuthHeaderForRole, app } from './setup.js';
import OrganizationSettings from '../src/models/organizationSettings.model.js';
import Staff from '../src/models/staff.model.js';
import User from '../src/models/user.model.js';

// 'internal' must behave exactly like 'staff' for requireDeleteApproval:
// deletes on a policy-protected resource are queued for approval (202), not executed.
// Super-admin still deletes directly (200).

const makeTargetStaff = async () => {
  const user = await User.create({ role: 'staff', status: 'active' });
  const staff = await Staff.create({ user: user._id, name: `Delete Target ${Date.now()}`, permissions: [] });
  return staff._id.toString();
};

describe('requireDeleteApproval applies to internal role like staff', function() {
  let staffAuth;
  let internalAuth;
  let superAdminAuth;

  before(async function() {
    await startTestDB();
    staffAuth = await makeAuthHeaderForRole('staff');
    internalAuth = await makeAuthHeaderForRole('internal', { grantStaffPermissions: true });
    superAdminAuth = await makeAuthHeaderForRole('super-admin');

    const settings = await OrganizationSettings.getInstance();
    settings.deletionPolicy = { requireApprovalFor: ['staff'] };
    await settings.save();
  });

  after(async function() {
    await stopTestDB();
  });

  it('staff delete on a policy-protected route is queued for approval (202)', async function() {
    const id = await makeTargetStaff();
    const res = await request(app)
      .delete(`/api/v1/staff/${id}`)
      .set('Authorization', staffAuth);

    expect(res.status).to.equal(202);
  });

  it('internal delete on a policy-protected route is queued for approval (202), not deleted directly', async function() {
    const id = await makeTargetStaff();
    const res = await request(app)
      .delete(`/api/v1/staff/${id}`)
      .set('Authorization', internalAuth);

    expect(res.status).to.equal(202);
    expect(res.body.data).to.have.property('deleteRequestId');

    const target = await Staff.findById(id);
    expect(target.isDeleted).to.not.equal(true);
  });

  it('super-admin delete on the same route still deletes directly (200)', async function() {
    const id = await makeTargetStaff();
    const res = await request(app)
      .delete(`/api/v1/staff/${id}`)
      .set('Authorization', superAdminAuth);

    expect(res.status).to.equal(200);
  });
});
