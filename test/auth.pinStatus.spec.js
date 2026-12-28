import { expect } from 'chai';
import request from 'supertest';
import sinon from 'sinon';
import axios from 'axios';
import { startTestDB, stopTestDB, app } from './setup.js';
import User from '../src/models/user.model.js';

describe('POST /auth/pin/status (phone-first PIN check)', function () {
  let phoneSeq = 0;

  // Unique phone per flow: the OTP-verify limiter allows 5 attempts per phone per 15 min.
  const nextPhone = () => `9198767${String(100000 + ++phoneSeq)}`;

  const otpVerify = async (phone, role = 'customer') => {
    const res = await request(app).post('/api/v1/auth/otp/verify').send({ phone, otp: '482913', role });
    expect(res.status, 'otp verify').to.equal(200);
    return res.body.data;
  };

  const setPin = (accessToken, pin) =>
    request(app)
      .post('/api/v1/auth/pin/set')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ pin });

  const pinStatus = (body) => request(app).post('/api/v1/auth/pin/status').send(body);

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
    delete process.env.PIN_STATUS_LIMIT;
  });

  describe('hasPin', function () {
    it('returns hasPin=true when the user has a PIN', async function () {
      const phone = nextPhone();
      const login = await otpVerify(phone);
      await setPin(login.accessToken, '4321');

      const res = await pinStatus({ phone, role: 'customer' });
      expect(res.status).to.equal(200);
      expect(res.body.success).to.equal(true);
      expect(res.body.data).to.deep.equal({ hasPin: true });
    });

    it('returns hasPin=false when the user exists but has no PIN', async function () {
      const phone = nextPhone();
      await otpVerify(phone);

      const res = await pinStatus({ phone, role: 'customer' });
      expect(res.status).to.equal(200);
      expect(res.body.data).to.deep.equal({ hasPin: false });
    });

    it('returns the same hasPin=false response for an unknown number', async function () {
      const known = nextPhone();
      await otpVerify(known);
      const unknown = nextPhone();

      const knownNoPin = await pinStatus({ phone: known, role: 'customer' });
      const unknownRes = await pinStatus({ phone: unknown, role: 'customer' });

      expect(unknownRes.status).to.equal(200);
      expect(unknownRes.body).to.deep.equal(knownNoPin.body);
      expect(unknownRes.body.data).to.deep.equal({ hasPin: false });
    });

    it('returns hasPin=true for a PIN user whose account is locked or blocked', async function () {
      const phone = nextPhone();
      const login = await otpVerify(phone);
      await setPin(login.accessToken, '4321');
      await User.updateOne({ phone }, { $set: { status: 'blocked' } });

      const res = await pinStatus({ phone, role: 'customer' });
      expect(res.status).to.equal(200);
      expect(res.body.data).to.deep.equal({ hasPin: true });
    });

    it('returns hasPin=false for a soft-deleted user with a PIN', async function () {
      const phone = nextPhone();
      const login = await otpVerify(phone);
      await setPin(login.accessToken, '4321');
      await User.updateOne({ phone }, { $set: { isDeleted: true } });

      const res = await pinStatus({ phone, role: 'customer' });
      expect(res.body.data).to.deep.equal({ hasPin: false });
    });
  });

  describe('role scoping', function () {
    it('does not report a customer PIN for the driver role of the same phone', async function () {
      const phone = nextPhone();
      const cust = await otpVerify(phone, 'customer');
      await setPin(cust.accessToken, '1111');
      await otpVerify(phone, 'driver');

      const customer = await pinStatus({ phone, role: 'customer' });
      const driver = await pinStatus({ phone, role: 'driver' });

      expect(customer.body.data).to.deep.equal({ hasPin: true });
      expect(driver.body.data).to.deep.equal({ hasPin: false });
    });
  });

  describe('phone normalization', function () {
    it('matches the same number written with +, spaces, dashes or a bare 10-digit form', async function () {
      // 10-digit national form: normalizePhone prefixes 91, so store the 12-digit form.
      const phone = `91${String(9000000000 + ++phoneSeq)}`;
      const login = await otpVerify(phone);
      await setPin(login.accessToken, '4321');
      const national = phone.slice(2);

      for (const variant of [`+${phone}`, `+91 ${national.slice(0, 5)}-${national.slice(5)}`, national]) {
        const res = await pinStatus({ phone: variant, role: 'customer' });
        expect(res.status, `variant=${variant}`).to.equal(200);
        expect(res.body.data, `variant=${variant}`).to.deep.equal({ hasPin: true });
      }
    });
  });

  describe('validation', function () {
    it('rejects a phone number shorter than 10 characters', async function () {
      const res = await pinStatus({ phone: '12345', role: 'customer' });
      expect(res.status).to.equal(400);
    });

    it('rejects an unknown role', async function () {
      const res = await pinStatus({ phone: nextPhone(), role: 'admin' });
      expect(res.status).to.equal(400);
    });

    it('rejects a missing body', async function () {
      const res = await request(app).post('/api/v1/auth/pin/status');
      expect(res.status).to.equal(400);
    });
  });

  describe('rate limit', function () {
    it('returns 429 once the per-IP limit is exceeded', async function () {
      process.env.PIN_STATUS_LIMIT = '3';
      const phone = nextPhone();

      const statuses = [];
      for (let i = 0; i < 6; i++) {
        const res = await pinStatus({ phone, role: 'customer' });
        statuses.push(res.status);
        if (res.status === 429) {
          expect(res.body.message).to.match(/too many/i);
          break;
        }
      }
      expect(statuses).to.include(429);
    });
  });
});
