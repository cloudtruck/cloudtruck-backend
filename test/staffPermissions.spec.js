import { expect } from 'chai';
import { startTestDB, stopTestDB } from './setup.js';
import User from '../src/models/user.model.js';
import Staff from '../src/models/staff.model.js';
import Permission from '../src/models/permission.model.js';
import { staffHasPermission } from '../src/utils/staffPermissions.js';

const uniq = () => `${Date.now()}${Math.floor(Math.random() * 100000)}`;

describe('staffHasPermission', function () {
  before(startTestDB);
  after(stopTestDB);

  afterEach(async function () {
    await Promise.all([User.deleteMany({}), Staff.deleteMany({}), Permission.deleteMany({})]);
  });

  it('returns true when the staff record holds the permission', async function () {
    const user = await User.create({ role: 'staff', status: 'active', phone: `+1557${uniq().slice(-9)}` });
    const perm = await Permission.create({ key: 'booking.cancel', name: 'booking.cancel', resource: 'booking', action: 'cancel', isActive: true });
    await Staff.create({ user: user._id, name: 'Canceller', permissions: [perm._id] });

    expect(await staffHasPermission(user._id, 'booking', 'cancel')).to.equal(true);
  });

  it('treats <resource>.manage as satisfying any action on that resource', async function () {
    const user = await User.create({ role: 'staff', status: 'active', phone: `+1562${uniq().slice(-9)}` });
    const perm = await Permission.create({ key: 'booking.manage', name: 'booking.manage', resource: 'booking', action: 'manage', isActive: true });
    await Staff.create({ user: user._id, name: 'Manager', permissions: [perm._id] });

    expect(await staffHasPermission(user._id, 'booking', 'read')).to.equal(true);
    expect(await staffHasPermission(user._id, 'booking', 'cancel')).to.equal(true);
    expect(await staffHasPermission(user._id, 'customer', 'read')).to.equal(false);
  });

  it('returns false when the staff record lacks the permission', async function () {
    const user = await User.create({ role: 'staff', status: 'active', phone: `+1558${uniq().slice(-9)}` });
    const perm = await Permission.create({ key: 'booking.read', name: 'booking.read', resource: 'booking', action: 'read', isActive: true });
    await Staff.create({ user: user._id, name: 'Reader', permissions: [perm._id] });

    expect(await staffHasPermission(user._id, 'booking', 'cancel')).to.equal(false);
  });

  it('returns false when the user has no staff record', async function () {
    const user = await User.create({ role: 'customer', status: 'active', phone: `+1559${uniq().slice(-9)}` });

    expect(await staffHasPermission(user._id, 'booking', 'cancel')).to.equal(false);
  });
});
