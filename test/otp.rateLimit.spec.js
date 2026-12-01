import { expect } from 'chai';
import request from 'supertest';
import sinon from 'sinon';
import axios from 'axios';
import { startTestDB, stopTestDB, app } from './setup.js';
import * as rateLimiters from '../src/middlewares/rateLimiter.middleware.js';

describe('OTP Rate Limiters (/auth/otp/send, /auth/otp/resend, /auth/otp/verify)', function () {
  let axiosStub;

  before(async function () {
    await startTestDB();
  });

  after(async function () {
    await stopTestDB();
  });

  beforeEach(function () {
    axiosStub = sinon.stub(axios, 'request').resolves({
      data: { type: 'success', message: 'mock-session-id' }
    });
  });

  afterEach(function () {
    sinon.restore();
    delete process.env.OTP_SEND_LIMIT;
    delete process.env.OTP_SEND_WINDOW_MS;
    delete process.env.OTP_VERIFY_LIMIT;
    delete process.env.OTP_VERIFY_WINDOW_MS;
  });

  it('exports otpLimiter and otpVerifyLimiter middlewares from rateLimiter.middleware.js', function () {
    expect(rateLimiters.otpLimiter).to.be.a('function');
    expect(rateLimiters.otpVerifyLimiter).to.be.a('function');
  });

  it('rate-limits /auth/otp/send and /auth/otp/resend on the same normalized phone (default 3, 429 on 4th)', async function () {
    const r1 = await request(app).post('/api/v1/auth/otp/send').send({ phone: '+918459727050' });
    const r2 = await request(app).post('/api/v1/auth/otp/send').send({ phone: '918459727050' });
    const r3 = await request(app).post('/api/v1/auth/otp/resend').send({ phone: '8459727050' });

    expect(r1.status).to.not.equal(429);
    expect(r2.status).to.not.equal(429);
    expect(r3.status).to.not.equal(429);

    // 4th request for the same normalized phone must return 429
    const r4 = await request(app).post('/api/v1/auth/otp/send').send({ phone: '+91 84597-27050' });
    expect(r4.status).to.equal(429);
    expect(axiosStub.called).to.be.true;
  });

  it('rate-limits /auth/otp/verify attempts per normalized phone (default 5, 429 on 6th)', async function () {
    axiosStub.resolves({ data: { type: 'error', message: 'Invalid OTP' } });

    const formats = ['+918459727051', '918459727051', '8459727051', '+91 84597-27051', '918459727051'];
    for (const phone of formats) {
      const res = await request(app)
        .post('/api/v1/auth/otp/verify')
        .send({ phone, otp: '000000', role: 'customer' });
      expect(res.status).to.not.equal(429);
    }

    const r6 = await request(app)
      .post('/api/v1/auth/otp/verify')
      .send({ phone: '8459727051', otp: '000000', role: 'customer' });
    expect(r6.status).to.equal(429);
  });

  it('allows overriding OTP send and verify limits via OTP_SEND_LIMIT and OTP_VERIFY_LIMIT', async function () {
    process.env.OTP_SEND_LIMIT = '1';
    process.env.OTP_VERIFY_LIMIT = '1';

    const send1 = await request(app).post('/api/v1/auth/otp/send').send({ phone: '8459727052' });
    const send2 = await request(app).post('/api/v1/auth/otp/send').send({ phone: '+918459727052' });
    expect(send1.status).to.not.equal(429);
    expect(send2.status).to.equal(429);

    axiosStub.resolves({ data: { type: 'error', message: 'Invalid OTP' } });
    const ver1 = await request(app).post('/api/v1/auth/otp/verify').send({ phone: '8459727053', otp: '000000', role: 'customer' });
    const ver2 = await request(app).post('/api/v1/auth/otp/verify').send({ phone: '+918459727053', otp: '000000', role: 'customer' });
    expect(ver1.status).to.not.equal(429);
    expect(ver2.status).to.equal(429);
  });
});
