import { expect } from 'chai';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { startTestDB, stopTestDB, app } from './setup.js';
import User from '../src/models/user.model.js';
import { optionalAuth } from '../src/middlewares/auth.middleware.js';

describe('Auth token precedence: Authorization header wins over accessToken cookie', function () {
  let staffUser;
  let customerUser;
  let staffToken;
  let customerToken;

  before(async function () {
    await startTestDB();
    staffUser = await User.create({ role: 'staff', email: 'precedence.staff@example.com', status: 'active' });
    customerUser = await User.create({ role: 'customer', phone: '919876500001', status: 'active' });
    staffToken = staffUser.generateAccessToken();
    customerToken = customerUser.generateAccessToken();
  });

  after(async function () {
    await stopTestDB();
  });

  const meBody = (res) => JSON.stringify(res.body);

  it('authenticates as the Bearer user when a different user\'s accessToken cookie is also sent', async function () {
    const res = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${staffToken}`)
      .set('Cookie', [`accessToken=${customerToken}`]);

    expect(res.status).to.equal(200);
    expect(meBody(res)).to.include(String(staffUser._id));
    expect(meBody(res)).to.not.include(String(customerUser._id));
  });

  it('still authenticates from the cookie when there is no Authorization header', async function () {
    const res = await request(app)
      .get('/api/v1/auth/me')
      .set('Cookie', [`accessToken=${customerToken}`]);

    expect(res.status).to.equal(200);
    expect(meBody(res)).to.include(String(customerUser._id));
  });

  it('authenticates from the Bearer header alone', async function () {
    const res = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${staffToken}`);

    expect(res.status).to.equal(200);
    expect(meBody(res)).to.include(String(staffUser._id));
  });

  it('does not fall back to the cookie when the Bearer token is present but invalid', async function () {
    const res = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${jwt.sign({ _id: staffUser._id }, 'wrong-secret')}`)
      .set('Cookie', [`accessToken=${customerToken}`]);

    expect(res.status).to.equal(401);
  });

  it('optionalAuth also prefers the Bearer header over the cookie', async function () {
    const req = {
      cookies: { accessToken: customerToken },
      header: (name) => (name === 'Authorization' ? `Bearer ${staffToken}` : undefined)
    };
    await new Promise((resolve, reject) => {
      optionalAuth(req, {}, (err) => (err ? reject(err) : resolve()));
    });

    expect(req.user, 'optionalAuth should attach a user').to.exist;
    expect(String(req.user._id)).to.equal(String(staffUser._id));
  });
});
