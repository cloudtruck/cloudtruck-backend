import { expect } from 'chai';
import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';
import { startTestDB, stopTestDB, makeAuthHeaderForRole } from './setup.js';
import { verifyJWT } from '../src/middlewares/auth.middleware.js';
import { requireFieldPermission } from '../src/middlewares/requireFieldPermission.js';
import errorHandler from '../src/middlewares/errorHandler.middleware.js';
import Staff from '../src/models/staff.model.js';
import Permission from '../src/models/permission.model.js';
import User from '../src/models/user.model.js';

// No route under src/routes currently mounts requireFieldPermission, so these tests
// mount it on a minimal Express app behind the real verifyJWT and errorHandler.
// Migration step 3 of docs/RBAC_FIX_PLAN.md: 'internal' must be permission-based
// exactly like 'staff' in the field-level permission middleware.

const PERMISSION_KEY = 'booking.update.price';

const buildProbeApp = () => {
  const probe = express();
  probe.use(express.json());
  probe.patch('/probe', verifyJWT, requireFieldPermission(PERMISSION_KEY), (req, res) => {
    res.status(200).json({ success: true });
  });
  probe.use(errorHandler);
  return probe;
};

describe('internal role in requireFieldPermission', function() {
  let probeApp;
  let internalUser;
  let internalAuth;
  let superAdminAuth;
  let staffAuth;

  before(async function() {
    await startTestDB();
    probeApp = buildProbeApp();
    superAdminAuth = await makeAuthHeaderForRole('super-admin');

    // Internal and staff users, each with a Staff record but no granted permissions,
    // so the denial is the real permission check rather than "Staff record not found".
    // (makeAuthHeaderForRole('staff') grants booking.update, which matches PERMISSION_KEY.)
    internalUser = await User.create({ role: 'internal', status: 'active' });
    await Staff.create({ user: internalUser._id, name: `Ungranted Internal ${Date.now()}`, permissions: [] });
    internalAuth = `Bearer ${internalUser.generateAccessToken()}`;

    const ungrantedStaff = await User.create({ role: 'staff', status: 'active' });
    await Staff.create({ user: ungrantedStaff._id, name: `Ungranted Staff ${Date.now()}`, permissions: [] });
    staffAuth = `Bearer ${ungrantedStaff.generateAccessToken()}`;
  });

  after(async function() {
    await stopTestDB();
  });

  it('denies an internal user without a granted field permission (403)', async function() {
    const res = await request(probeApp)
      .patch('/probe')
      .set('Authorization', internalAuth);

    expect(res.status).to.equal(403);
  });

  it('denies an internal user with the same message a staff user gets without the grant', async function() {
    const internalRes = await request(probeApp)
      .patch('/probe')
      .set('Authorization', internalAuth);
    const staffRes = await request(probeApp)
      .patch('/probe')
      .set('Authorization', staffAuth);

    expect(staffRes.status).to.equal(403);
    expect(internalRes.status).to.equal(staffRes.status);
    expect(internalRes.body.message).to.equal(staffRes.body.message);
  });

  it('lets an internal user through when the field permission is granted via Staff record', async function() {
    const permission = await Permission.findOneAndUpdate(
      { key: PERMISSION_KEY },
      { key: PERMISSION_KEY, name: PERMISSION_KEY, resource: 'booking', action: 'update', isActive: true },
      { upsert: true, new: true }
    );
    await Staff.updateOne(
      { user: internalUser._id },
      { $set: { permissions: [permission._id] } }
    );

    const res = await request(probeApp)
      .patch('/probe')
      .set('Authorization', internalAuth);

    expect(res.status).to.equal(200);
  });

  it('still lets super-admin through the field permission check (200)', async function() {
    const res = await request(probeApp)
      .patch('/probe')
      .set('Authorization', superAdminAuth);

    expect(res.status).to.equal(200);
  });
});
