import { expect } from 'chai';
import request from 'supertest';
import crypto from 'crypto';
import { startTestDB, stopTestDB, app } from './setup.js';
import User from '../src/models/user.model.js';
import RefreshToken from '../src/models/refreshToken.model.js';

describe('Password reset consume endpoint', function () {
  const email = `resetconsume${Date.now()}@example.com`;
  const oldPassword = 'OldPassword123!';
  const newPassword = 'NewPassword456!';
  let user;

  const issueResetToken = async (rawToken, expiresInMs = 30 * 60 * 1000) => {
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    await RefreshToken.create({
      user: user._id,
      tokenHash,
      deviceInfo: { model: 'PASSWORD_RESET' },
      expiresAt: new Date(Date.now() + expiresInMs),
      isRevoked: false,
      revokedReason: 'password_reset_pending'
    });
    return tokenHash;
  };

  before(async function () {
    await startTestDB();
    user = await User.create({ email, password: oldPassword, role: 'staff', status: 'active' });
  });

  after(async function () {
    await RefreshToken.deleteMany({ user: user._id });
    await User.deleteOne({ _id: user._id });
    await stopTestDB();
  });

  it('consumes a valid token, sets the new password and mints a session', async function () {
    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = await issueResetToken(rawToken);

    // A pre-existing session must be revoked by the reset.
    const oldSession = await RefreshToken.create({
      user: user._id,
      tokenHash: crypto.createHash('sha256').update('old-session-token').digest('hex'),
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      isRevoked: false
    });

    const res = await request(app)
      .post('/api/v1/auth/reset-password/consume')
      .send({ token: rawToken, newPassword });

    expect(res.status).to.equal(200);
    expect(res.body.data.accessToken).to.be.a('string');
    expect(res.body.data.refreshToken).to.be.a('string');
    expect(res.body.data.user.email).to.equal(email);

    const claimed = await RefreshToken.findOne({ tokenHash }).select('+tokenHash');
    expect(claimed.isRevoked).to.equal(true);
    expect(claimed.revokedReason).to.equal('password_reset_consumed');

    const stale = await RefreshToken.findById(oldSession._id);
    expect(stale.isRevoked).to.equal(true);

    const loginRes = await request(app)
      .post('/api/v1/auth/login/staff')
      .send({ email, password: newPassword });
    expect(loginRes.status).to.equal(200);
  });

  it('rejects replaying a consumed token', async function () {
    const rawToken = crypto.randomBytes(32).toString('hex');
    await issueResetToken(rawToken);

    const first = await request(app)
      .post('/api/v1/auth/reset-password/consume')
      .send({ token: rawToken, newPassword: 'AnotherPass789!' });
    expect(first.status).to.equal(200);

    const replay = await request(app)
      .post('/api/v1/auth/reset-password/consume')
      .send({ token: rawToken, newPassword: 'AnotherPass789!' });
    expect(replay.status).to.equal(400);
  });

  it('rejects an expired token', async function () {
    const rawToken = crypto.randomBytes(32).toString('hex');
    await issueResetToken(rawToken, -60 * 1000);

    const res = await request(app)
      .post('/api/v1/auth/reset-password/consume')
      .send({ token: rawToken, newPassword: 'AnotherPass789!' });
    expect(res.status).to.equal(400);
  });

  it('rejects an unknown token', async function () {
    const res = await request(app)
      .post('/api/v1/auth/reset-password/consume')
      .send({ token: crypto.randomBytes(32).toString('hex'), newPassword: 'AnotherPass789!' });
    expect(res.status).to.equal(400);
  });
});
