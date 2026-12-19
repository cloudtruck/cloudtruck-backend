import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import app from '../src/app.js';
import User from '../src/models/user.model.js';
import Staff from '../src/models/staff.model.js';
import Permission from '../src/models/permission.model.js';

let mongoServer;
let starting;

// One transaction-capable replica set serves the whole mocha run (starting
// mongod per spec file cost ~76 startups against a 10s hook timeout).
// storageEngine must be wiredTiger: the default ephemeralForTest engine
// segfaults on some reverse-cursor queries, which killed mongod mid-run and
// surfaced as "MongoNetworkError: connection closed" and hook timeouts.
const ensureServer = () => {
  starting ??= MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } }).then((srv) => {
    mongoServer = srv;
  });
  return starting;
};

// Start (once), connect, and wait for autoIndex builds so unique-index assertions don't race them.
// Also run from the root hook so the slow first call is covered by its long timeout, not a spec's 10s.
const connectAndIndex = async () => {
  await ensureServer();
  if (mongoose.connection.readyState === 0) {
    await mongoose.connect(mongoServer.getUri());
  }
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
};

// Root hooks: pay the one-time startup cost with a generous timeout, and stop
// the server once, after every spec has finished.
before(async function () {
  this.timeout(120000);
  await connectAndIndex();
});
after(async function () {
  this.timeout(30000);
  await mongoose.disconnect().catch(() => {});
  await mongoServer?.stop().catch(() => {});
});

export const startTestDB = connectAndIndex;

// Empty every collection but keep the connection, collections and indexes, so
// the next spec file starts clean without a server restart.
export const stopTestDB = async () => {
  if (mongoose.connection.readyState !== 1) return;
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
};

export const STAFF_TEST_PERMISSIONS = [
  ['booking', 'assign'], ['booking', 'create'], ['booking', 'read'], ['booking', 'update-status'], ['booking', 'update'],
  ['customer', 'approve'], ['customer', 'create'], ['customer', 'delete'], ['customer', 'read'], ['customer', 'update'],
  ['document', 'delete'], ['document', 'read'],
  ['driver', 'approve'], ['driver', 'block'], ['driver', 'create'], ['driver', 'delete'], ['driver', 'read'], ['driver', 'reject'], ['driver', 'update'],
  ['eway-bill', 'cancel'], ['eway-bill', 'create'], ['eway-bill', 'read'], ['eway-bill', 'update-part-b'],
  ['master-data', 'read'],
  ['notification', 'send'],
  ['organization', 'read'],
  ['payment', 'mark-received'], ['payment', 'read'], ['payment', 'refund'],
  ['reports', 'export'],
  ['staff', 'manage'],
  ['supplier', 'approve'], ['supplier', 'block'], ['supplier', 'create'], ['supplier', 'delete'], ['supplier', 'read'], ['supplier', 'reject'], ['supplier', 'update'],
  ['tracking', 'read'],
  ['vehicle', 'create'], ['vehicle', 'delete'], ['vehicle', 'read'], ['vehicle', 'verify'],
];

/**
 * Make a user for `role` and return a Bearer header.
 *
 * `staff` always gets a Staff record with the full test permission set, because
 * route guards resolve permissions from that record. Internal users do NOT get
 * one by default (internal.bypass.spec.js asserts an ungranted internal is
 * denied); pass `{ grantStaffPermissions: true }` when a test needs an internal
 * user that actually holds the permissions under test.
 */
export const makeAuthHeaderForRole = async (role, { grantStaffPermissions = false } = {}) => {
  const data = { role, status: 'active' };
  // driver/customer roles require phone
  if (['customer', 'driver'].includes(role)) {
    data.phone = `+1555${Date.now().toString().slice(-7)}`;
  }
  const user = await User.create(data);

  // Staff users in tests are granted the full permission set used by the
  // route guards so that RBAC does not mask unrelated test assertions.
  if (role === 'staff' || grantStaffPermissions) {
    const permissionIds = [];
    for (const [resource, action] of STAFF_TEST_PERMISSIONS) {
      const key = `${resource}.${action}`;
      const perm = await Permission.findOneAndUpdate(
        { key },
        { key, name: key, resource, action, isActive: true },
        { upsert: true, new: true }
      );
      permissionIds.push(perm._id);
    }
    await Staff.create({ user: user._id, name: `Test Staff ${Date.now()}`, permissions: permissionIds });
  }

  const token = user.generateAccessToken();
  return `Bearer ${token}`;
};

export { app };