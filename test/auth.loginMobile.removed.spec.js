import { expect } from 'chai';
import request from 'supertest';
import { startTestDB, stopTestDB, app } from './setup.js';

describe('POST /api/v1/auth/login/mobile removal', function () {
  before(async function () {
    await startTestDB();
  });

  after(async function () {
    await stopTestDB();
  });

  it('returns 404 for POST /api/v1/auth/login/mobile', async function () {
    const res = await request(app)
      .post('/api/v1/auth/login/mobile')
      .send({ phone: '918459727003', role: 'customer' });

    expect(res.status).to.equal(404);
  });
});
