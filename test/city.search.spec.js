import { expect } from 'chai';
import request from 'supertest';
import { app } from './setup.js';

describe('City search returns coordinates', function () {
  it('includes lat and lng on search results', async function () {
    const res = await request(app).get('/api/v1/cities/search').query({ q: 'mumbai' });

    expect(res.status).to.equal(200);
    const mumbai = res.body.data.find((city) => city.name === 'Mumbai');
    expect(mumbai).to.deep.include({ name: 'Mumbai', state: 'Maharashtra' });
    expect(mumbai.lat).to.be.a('number');
    expect(mumbai.lng).to.be.a('number');
  });

  it('includes lat and lng on the full city list, null where unknown', async function () {
    const res = await request(app).get('/api/v1/cities');

    expect(res.status).to.equal(200);
    expect(res.body.data.length).to.be.greaterThan(0);
    for (const city of res.body.data) {
      expect(city).to.have.all.keys('name', 'state', 'lat', 'lng');
      expect(city.lat === null || typeof city.lat === 'number').to.equal(true);
      expect(city.lng === null || typeof city.lng === 'number').to.equal(true);
    }
  });
});
