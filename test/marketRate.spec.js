import { expect } from 'chai';
import request from 'supertest';
import { startTestDB, stopTestDB, app } from './setup.js';
import MarketRate from '../src/models/marketRate.model.js';

describe('Market Rates API (public filters)', function () {
  before(async function () {
    await startTestDB();
  });

  after(async function () {
    await stopTestDB();
  });

  beforeEach(async function () {
    await MarketRate.deleteMany({});
    await MarketRate.create([
      { fromCity: 'Mumbai', toCity: 'Pune', truckType: 'eicher-17ft', price: 8500 },
      { fromCity: 'Navi Mumbai', toCity: 'Pune', truckType: 'eicher-17ft', price: 9000 },
    ]);
  });

  it('does not 500 on regex metacharacters in fromCity', async function () {
    const res = await request(app).get('/api/v1/market-rates').query({ fromCity: '(' });
    expect(res.status).to.equal(200);
    expect(res.body.data.data).to.deep.equal([]);
  });

  it('matches city names exactly and case-insensitively (no "Navi Mumbai" for "Mumbai")', async function () {
    const res = await request(app).get('/api/v1/market-rates').query({ fromCity: 'mumbai', toCity: 'PUNE' });
    expect(res.status).to.equal(200);
    const rows = res.body.data.data;
    expect(rows).to.have.length(1);
    expect(rows[0].fromCity).to.equal('Mumbai');
    expect(rows[0].price).to.equal(8500);
  });

  it('treats regex-special input literally on /trends', async function () {
    const res = await request(app).get('/api/v1/market-rates/trends').query({ fromCity: 'M.*' });
    expect(res.status).to.equal(200);
    expect(res.body.data).to.deep.equal([]);
  });
});
