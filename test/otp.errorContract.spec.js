import { expect } from 'chai';
import request from 'supertest';
import sinon from 'sinon';
import axios from 'axios';
import { startTestDB, stopTestDB, app } from './setup.js';

describe('OTP error contract', function () {
  let axiosStub;

  before(async function () {
    await startTestDB();
  });

  after(async function () {
    await stopTestDB();
  });

  beforeEach(function () {
    axiosStub = sinon.stub(axios, 'request').resolves({
      data: { type: 'success', message: 'ok' }
    });
  });

  afterEach(function () {
    sinon.restore();
    delete process.env.OTP_SEND_LIMIT;
    delete process.env.OTP_VERIFY_LIMIT;
  });

  it('returns 400 (not 401) with the provider message for a wrong OTP', async function () {
    axiosStub.resolves({ data: { type: 'error', message: 'OTP not match' } });
    const res = await request(app)
      .post('/api/v1/auth/otp/verify')
      .send({ phone: '8459727060', otp: '000000', role: 'customer' });
    expect(res.status).to.equal(400);
    expect(res.body.message).to.equal('OTP not match');
  });

  it('returns 400 with the provider message when MSG91 responds with an HTTP error for a wrong OTP', async function () {
    axiosStub.rejects(Object.assign(new Error('bad'), {
      response: { data: { message: 'OTP expired' } }
    }));
    const res = await request(app)
      .post('/api/v1/auth/otp/verify')
      .send({ phone: '8459727061', otp: '000000', role: 'customer' });
    expect(res.status).to.equal(400);
    expect(res.body.message).to.equal('OTP expired');
  });

  it('send limiter 429 uses the OTP-specific message with retry timing', async function () {
    process.env.OTP_SEND_LIMIT = '1';
    await request(app).post('/api/v1/auth/otp/send').send({ phone: '8459727062' });
    const res = await request(app).post('/api/v1/auth/otp/send').send({ phone: '8459727062' });
    expect(res.status).to.equal(429);
    expect(res.body.message).to.match(
      /^Too many OTP requests for this number\. Please try again later\. Try again in \d+ minute\(s\)\.$/
    );
  });

  it('verify limiter 429 uses the incorrect-attempts message with retry timing', async function () {
    process.env.OTP_VERIFY_LIMIT = '1';
    axiosStub.resolves({ data: { type: 'error', message: 'Invalid OTP' } });
    await request(app).post('/api/v1/auth/otp/verify').send({ phone: '8459727063', otp: '000000', role: 'customer' });
    const res = await request(app).post('/api/v1/auth/otp/verify').send({ phone: '8459727063', otp: '000000', role: 'customer' });
    expect(res.status).to.equal(429);
    expect(res.body.message).to.match(
      /^Too many incorrect attempts\. Please try again in a few minutes\. Try again in \d+ minute\(s\)\.$/
    );
  });
});
