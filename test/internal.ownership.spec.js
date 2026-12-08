import { expect } from 'chai';
import { startTestDB, stopTestDB } from './setup.js';
import User from '../src/models/user.model.js';
import { checkOwnership, checkSelfAccess } from '../src/middlewares/roleCheck.middleware.js';
import { checkOwnershipOrAdmin } from '../src/middlewares/auth.middleware.js';

// 'internal' must behave exactly like 'staff' in the ownership checks.
// Neither role is an ownership bypass; only super-admin is.
// No route currently mounts these middlewares, so they are exercised directly.

// Runs an Express-style middleware and reports whether it passed (next() with no
// error) or failed (next(err), sync throw, or rejected promise).
const runMiddleware = (middleware, req) =>
  new Promise((resolve) => {
    const next = (err) => resolve({ passed: !err, statusCode: err?.statusCode });
    try {
      const result = middleware(req, {}, next);
      if (result && typeof result.then === 'function') {
        result.then(
          () => resolve({ passed: false, statusCode: undefined }),
          (err) => resolve({ passed: false, statusCode: err?.statusCode })
        );
      }
    } catch (err) {
      resolve({ passed: false, statusCode: err?.statusCode });
    }
  });

describe('internal role in ownership checks behaves like staff', function() {
  let staffUser;
  let internalUser;
  let superAdminUser;
  let ownerId;

  before(async function() {
    await startTestDB();
    staffUser = await User.create({ role: 'staff', status: 'active' });
    internalUser = await User.create({ role: 'internal', status: 'active' });
    superAdminUser = await User.create({ role: 'super-admin', status: 'active' });
    const owner = await User.create({ role: 'customer', status: 'active', phone: `+15557${Date.now().toString().slice(-6)}` });
    ownerId = owner._id;
  });

  after(async function() {
    await stopTestDB();
  });

  describe('checkOwnership', function() {
    const notOwnerResource = async () => ownerId;

    it('gives internal the same non-owner result as staff', async function() {
      const staff = await runMiddleware(checkOwnership(notOwnerResource), { user: staffUser, params: {} });
      const internal = await runMiddleware(checkOwnership(notOwnerResource), { user: internalUser, params: {} });

      expect(internal).to.deep.equal(staff);
    });

    it('still lets super-admin through', async function() {
      const res = await runMiddleware(checkOwnership(notOwnerResource), { user: superAdminUser, params: {} });
      expect(res.passed).to.equal(true);
    });
  });

  describe('checkSelfAccess', function() {
    it('gives internal the same result as staff', async function() {
      const req = (user) => ({ user, params: { id: ownerId.toString() }, body: {} });
      const staff = await runMiddleware(checkSelfAccess('customer'), req(staffUser));
      const internal = await runMiddleware(checkSelfAccess('customer'), req(internalUser));

      expect(internal).to.deep.equal(staff);
    });

    it('still lets super-admin through', async function() {
      const res = await runMiddleware(checkSelfAccess('customer'), { user: superAdminUser, params: { id: ownerId.toString() }, body: {} });
      expect(res.passed).to.equal(true);
    });
  });

  describe('checkOwnershipOrAdmin', function() {
    it('gives internal the same non-owner result as staff', async function() {
      const req = (user) => ({ user, params: { user: ownerId.toString() } });
      const staff = await runMiddleware(checkOwnershipOrAdmin('user'), req(staffUser));
      const internal = await runMiddleware(checkOwnershipOrAdmin('user'), req(internalUser));

      expect(internal).to.deep.equal(staff);
    });

    it('still lets super-admin through', async function() {
      const res = await runMiddleware(checkOwnershipOrAdmin('user'), { user: superAdminUser, params: { user: ownerId.toString() } });
      expect(res.passed).to.equal(true);
    });
  });
});
