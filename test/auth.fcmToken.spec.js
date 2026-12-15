import { expect } from 'chai';
import { startTestDB, stopTestDB } from './setup.js';
import AuthService from '../src/services/auth.service.js';
import User from '../src/models/user.model.js';

const TOKEN = 'fcm-token-device-abcdefghijklmnop';

describe('AuthService FCM token lifecycle', function () {
  before(async function () {
    await startTestDB();
    await User.syncIndexes();
  });

  after(async function () {
    await stopTestDB();
  });

  afterEach(async function () {
    await User.deleteMany({});
  });

  it('saving a token sets fcmToken on that user', async function () {
    const user = await User.create({ role: 'driver', phone: '919800000001', status: 'active' });

    await AuthService.updateFcmToken(user._id, TOKEN);

    const fresh = await User.findById(user._id).lean();
    expect(fresh.fcmToken).to.equal(TOKEN);
  });

  it('saving a token another user already has removes it from that other user', async function () {
    const other = await User.create({ role: 'driver', phone: '919800000002', status: 'active', fcmToken: TOKEN });
    const user = await User.create({ role: 'driver', phone: '919800000003', status: 'active' });

    await AuthService.updateFcmToken(user._id, TOKEN);

    const otherFresh = await User.findById(other._id).lean();
    const userFresh = await User.findById(user._id).lean();
    expect(otherFresh.fcmToken).to.be.undefined;
    expect(userFresh.fcmToken).to.equal(TOKEN);
  });

  it('logout clears the user fcmToken', async function () {
    const user = await User.create({ role: 'driver', phone: '919800000004', status: 'active', fcmToken: TOKEN });

    await AuthService.logout(user._id, undefined);

    const fresh = await User.findById(user._id).lean();
    expect(fresh.fcmToken).to.be.undefined;
  });

  it('logoutAllDevices clears the user fcmToken', async function () {
    const user = await User.create({ role: 'driver', phone: '919800000005', status: 'active', fcmToken: TOKEN });

    await AuthService.logoutAllDevices(user._id);

    const fresh = await User.findById(user._id).lean();
    expect(fresh.fcmToken).to.be.undefined;
  });
});
