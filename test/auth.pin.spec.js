import { expect } from 'chai';
import request from 'supertest';
import sinon from 'sinon';
import axios from 'axios';
import { startTestDB, stopTestDB, app } from './setup.js';
import User from '../src/models/user.model.js';
import RefreshToken from '../src/models/refreshToken.model.js';

describe('Mobile 4-digit PIN login', function () {
  let phoneSeq = 0;

  // Unique phone per flow: OTP-verify limiter allows 5 attempts per phone per 15 min.
  const nextPhone = () => `9198765${String(100000 + ++phoneSeq)}`;

  const otpVerify = async (phone, role = 'customer') => {
    const res = await request(app).post('/api/v1/auth/otp/verify').send({ phone, otp: '482913', role });
    expect(res.status, 'otp verify').to.equal(200);
    return res.body.data;
  };

  const setPin = async (accessToken, pin) => {
    return request(app)
      .post('/api/v1/auth/pin/set')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ pin });
  };

  before(async function () {
    await startTestDB();
  });

  after(async function () {
    await stopTestDB();
  });

  beforeEach(function () {
    sinon.stub(axios, 'request').resolves({ data: { type: 'success', message: 'ok' } });
  });

  afterEach(function () {
    sinon.restore();
  });

  it('returns hasPin=false after OTP login for a new user and never leaks the hash', async function () {
    const login = await otpVerify(nextPhone());
    expect(login.user.hasPin).to.equal(false);
    expect(login.user.pin).to.equal(undefined);

    const user = await User.findById(login.user._id).select('+pin');
    expect(user.pin).to.equal(undefined);
  });

  it('sets first PIN, stores it hashed, and /auth/me reports hasPin=true without the hash', async function () {
    const phone = nextPhone();
    const login = await otpVerify(phone);

    const setRes = await setPin(login.accessToken, '4321');
    expect(setRes.status).to.equal(200);
    expect(setRes.body.data.hasPin).to.equal(true);

    const user = await User.findById(login.user._id).select('+pin');
    expect(user.pin).to.be.a('string');
    expect(user.pin).to.not.equal('4321');

    const me = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${login.accessToken}`);
    expect(me.status).to.equal(200);
    expect(me.body.data.hasPin).to.equal(true);
    expect(me.body.data.pin).to.equal(undefined);
  });

  it('rejects setting a second PIN through /pin/set', async function () {
    const login = await otpVerify(nextPhone());
    expect((await setPin(login.accessToken, '4321')).status).to.equal(200);

    const second = await setPin(login.accessToken, '9876');
    expect(second.status).to.equal(400);
  });

  it('rejects PIN values that are not exactly 4 digits', async function () {
    const login = await otpVerify(nextPhone());
    for (const bad of ['123', '12345', '12a4', '', ' 1234']) {
      const res = await setPin(login.accessToken, bad);
      expect(res.status, `pin=${JSON.stringify(bad)}`).to.equal(400);
    }
  });

  it('logs in with phone + PIN and rejects a wrong PIN', async function () {
    const phone = nextPhone();
    const login = await otpVerify(phone);
    await setPin(login.accessToken, '4321');

    const ok = await request(app).post('/api/v1/auth/pin/login').send({ phone, pin: '4321', role: 'customer' });
    expect(ok.status).to.equal(200);
    expect(ok.body.data.accessToken).to.be.a('string');
    expect(ok.body.data.user.hasPin).to.equal(true);

    const bad = await request(app).post('/api/v1/auth/pin/login').send({ phone, pin: '0000', role: 'customer' });
    expect(bad.status).to.equal(401);
  });

  it('fails PIN login for a user who has no PIN yet', async function () {
    const phone = nextPhone();
    await otpVerify(phone);

    const res = await request(app).post('/api/v1/auth/pin/login').send({ phone, pin: '4321', role: 'customer' });
    expect(res.status).to.equal(401);
  });

  it('keeps customer and driver PINs separate for the same phone', async function () {
    const phone = nextPhone();
    const cust = await otpVerify(phone, 'customer');
    await setPin(cust.accessToken, '1111');

    const driver = await otpVerify(phone, 'driver');
    expect(driver.user.hasPin).to.equal(false);

    const custLogin = await request(app).post('/api/v1/auth/pin/login').send({ phone, pin: '1111', role: 'customer' });
    expect(custLogin.status).to.equal(200);

    const driverLogin = await request(app).post('/api/v1/auth/pin/login').send({ phone, pin: '1111', role: 'driver' });
    expect(driverLogin.status).to.equal(401);
  });

  it('locks the account after 5 wrong PIN attempts', async function () {
    const phone = nextPhone();
    const login = await otpVerify(phone);
    await setPin(login.accessToken, '4321');

    for (let i = 0; i < 5; i++) {
      const res = await request(app).post('/api/v1/auth/pin/login').send({ phone, pin: '0000', role: 'customer' });
      expect(res.status, `attempt ${i + 1}`).to.equal(401);
    }

    const locked = await request(app).post('/api/v1/auth/pin/login').send({ phone, pin: '4321', role: 'customer' });
    expect(locked.status).to.equal(403);
  });

  it('changes PIN from settings with the current PIN and revokes sessions', async function () {
    const phone = nextPhone();
    const login = await otpVerify(phone);
    await setPin(login.accessToken, '4321');

    const wrong = await request(app)
      .post('/api/v1/auth/pin/change')
      .set('Authorization', `Bearer ${login.accessToken}`)
      .send({ currentPin: '0000', newPin: '5678' });
    expect(wrong.status).to.equal(401);

    const changed = await request(app)
      .post('/api/v1/auth/pin/change')
      .set('Authorization', `Bearer ${login.accessToken}`)
      .send({ currentPin: '4321', newPin: '5678' });
    expect(changed.status).to.equal(200);

    const oldPin = await request(app).post('/api/v1/auth/pin/login').send({ phone, pin: '4321', role: 'customer' });
    expect(oldPin.status).to.equal(401);

    const newPin = await request(app).post('/api/v1/auth/pin/login').send({ phone, pin: '5678', role: 'customer' });
    expect(newPin.status).to.equal(200);

    const active = await RefreshToken.countDocuments({
      user: login.user._id,
      isRevoked: false,
      expiresAt: { $gt: new Date() }
    });
    // Only the session minted by the new PIN login remains active.
    expect(active).to.equal(1);
  });

  it('resets a forgotten PIN after OTP verification and logs the user in', async function () {
    const phone = nextPhone();
    const login = await otpVerify(phone);
    await setPin(login.accessToken, '4321');

    const reset = await request(app)
      .post('/api/v1/auth/pin/reset')
      .send({ phone, otp: '482913', role: 'customer', newPin: '2468' });
    expect(reset.status).to.equal(200);
    expect(reset.body.data.accessToken).to.be.a('string');
    expect(reset.body.data.user.hasPin).to.equal(true);

    const oldPin = await request(app).post('/api/v1/auth/pin/login').send({ phone, pin: '4321', role: 'customer' });
    expect(oldPin.status).to.equal(401);

    const newPin = await request(app).post('/api/v1/auth/pin/login').send({ phone, pin: '2468', role: 'customer' });
    expect(newPin.status).to.equal(200);
  });

  it('rejects forgot-PIN reset when OTP verification fails', async function () {
    sinon.restore();
    sinon.stub(axios, 'request').resolves({ data: { type: 'error', message: 'Invalid OTP' } });

    const phone = nextPhone();
    const res = await request(app)
      .post('/api/v1/auth/pin/reset')
      .send({ phone, otp: '9999', role: 'customer', newPin: '2468' });
    expect(res.status).to.equal(400);
  });
});
