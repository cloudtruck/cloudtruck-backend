import { expect } from 'chai';
import request from 'supertest';
import sinon from 'sinon';
import axios from 'axios';
import { startTestDB, stopTestDB, app } from './setup.js';
import User from '../src/models/user.model.js';

describe('Role-scoped refresh cookies', function () {
  const staffEmail = 'cookiescope.staff@example.com';
  const staffPassword = 'Password123!';
  let phoneCounter = 0; // fresh phone per test: the verify limiter allows 5 attempts per phone
  let staffLogin; // { accessToken, refreshToken, user }
  let customerLogin;

  const setCookies = (res) => [].concat(res.headers['set-cookie'] || []);
  const cookieNamed = (res, name) => setCookies(res).find((c) => c.startsWith(`${name}=`));
  const cookieValue = (res, name) => {
    const c = cookieNamed(res, name);
    return c ? c.split(';')[0].slice(name.length + 1) : undefined;
  };
  const isCleared = (cookie) => /Expires=Thu, 01 Jan 1970|Max-Age=0/i.test(cookie);

  before(async function () {
    await startTestDB();
    await User.create({ email: staffEmail, password: staffPassword, role: 'staff', status: 'active' });
  });

  after(async function () {
    await stopTestDB();
  });

  beforeEach(async function () {
    sinon.stub(axios, 'request').resolves({ data: { type: 'success', message: 'ok' } });

    const staffRes = await request(app).post('/api/v1/auth/login/staff').send({ email: staffEmail, password: staffPassword });
    expect(staffRes.status, 'staff login').to.equal(200);
    staffLogin = { res: staffRes, ...staffRes.body.data };

    const custRes = await request(app).post('/api/v1/auth/otp/verify').send({ phone: `9198765${String(10000 + ++phoneCounter)}`, otp: '482913', role: 'customer' });
    expect(custRes.status, 'customer otp verify').to.equal(200);
    customerLogin = { res: custRes, ...custRes.body.data };
  });

  afterEach(function () {
    sinon.restore();
  });

  it('staff login sets refreshToken_staff and clears the legacy refreshToken cookie', function () {
    expect(cookieValue(staffLogin.res, 'refreshToken_staff')).to.equal(staffLogin.refreshToken);
    const legacy = cookieNamed(staffLogin.res, 'refreshToken');
    expect(legacy === undefined || isCleared(legacy), 'legacy refreshToken must not be set').to.equal(true);
  });

  it('customer OTP verify sets refreshToken_customer', function () {
    expect(cookieValue(customerLogin.res, 'refreshToken_customer')).to.equal(customerLogin.refreshToken);
  });

  it('with scope=customer and both cookies present, refresh returns the CUSTOMER session', async function () {
    const res = await request(app)
      .post('/api/v1/auth/refresh-token')
      .set('Cookie', [`refreshToken_staff=${staffLogin.refreshToken}`, `refreshToken_customer=${customerLogin.refreshToken}`])
      .send({ scope: 'customer' });

    expect(res.status).to.equal(200);
    const [, payload] = res.body.data.accessToken.split('.');
    expect(JSON.parse(Buffer.from(payload, 'base64url').toString()).role).to.equal('customer');
    expect(cookieNamed(res, 'refreshToken_customer'), 'rotated scoped cookie').to.exist;
  });

  it('with scope=staff and both cookies present, refresh returns the STAFF session', async function () {
    const res = await request(app)
      .post('/api/v1/auth/refresh-token')
      .set('Cookie', [`refreshToken_staff=${staffLogin.refreshToken}`, `refreshToken_customer=${customerLogin.refreshToken}`])
      .send({ scope: 'staff' });

    expect(res.status).to.equal(200);
    const [, payload] = res.body.data.accessToken.split('.');
    expect(JSON.parse(Buffer.from(payload, 'base64url').toString()).role).to.equal('staff');
    expect(cookieNamed(res, 'refreshToken_staff'), 'rotated scoped cookie').to.exist;
  });

  it('refresh returns the user profile (without password) so a reloaded admin session is restored', async function () {
    const res = await request(app)
      .post('/api/v1/auth/refresh-token')
      .set('Cookie', [`refreshToken_staff=${staffLogin.refreshToken}`])
      .send({ scope: 'staff' });
    expect(res.status).to.equal(200);
    expect(res.body.data.user, 'user profile').to.be.an('object');
    expect(res.body.data.user.email).to.equal(staffEmail);
    expect(res.body.data.user.role).to.equal('staff');
    expect(res.body.data.user).to.not.have.property('password');
  });

  it('scope=customer with only the staff cookie (and a legacy cookie) is rejected, never picked up cross-scope', async function () {
    const res = await request(app)
      .post('/api/v1/auth/refresh-token')
      .set('Cookie', [`refreshToken_staff=${staffLogin.refreshToken}`, `refreshToken=${staffLogin.refreshToken}`])
      .send({ scope: 'customer' });

    expect(res.status).to.equal(401);
  });

  it('with scope set, a refreshToken in the body is ignored', async function () {
    const res = await request(app)
      .post('/api/v1/auth/refresh-token')
      .send({ scope: 'customer', refreshToken: customerLogin.refreshToken });

    expect(res.status).to.equal(401);
  });

  it('without scope, the legacy cookie and the body token still work (mobile / old clients)', async function () {
    const viaCookie = await request(app)
      .post('/api/v1/auth/refresh-token')
      .set('Cookie', [`refreshToken=${staffLogin.refreshToken}`])
      .send({});
    expect(viaCookie.status).to.equal(200);

    const viaBody = await request(app)
      .post('/api/v1/auth/refresh-token')
      .send({ refreshToken: customerLogin.refreshToken });
    expect(viaBody.status).to.equal(200);
  });

  it('rejects an unknown scope value with 400', async function () {
    const res = await request(app).post('/api/v1/auth/refresh-token').send({ scope: 'admin-ish' });
    expect(res.status).to.equal(400);
  });

  it('logout clears the scoped cookie and the legacy cookie', async function () {
    const res = await request(app)
      .post('/api/v1/auth/logout')
      .set('Authorization', `Bearer ${customerLogin.accessToken}`)
      .set('Cookie', [`refreshToken_customer=${customerLogin.refreshToken}`])
      .send({});

    expect(res.status).to.equal(200);
    const scoped = cookieNamed(res, 'refreshToken_customer');
    const legacy = cookieNamed(res, 'refreshToken');
    expect(scoped, 'scoped cookie cleared').to.exist;
    expect(isCleared(scoped)).to.equal(true);
    expect(legacy, 'legacy cookie cleared').to.exist;
    expect(isCleared(legacy)).to.equal(true);
  });
});
