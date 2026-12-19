import { expect } from 'chai';
import request from 'supertest';
import sinon from 'sinon';
import axios from 'axios';
import { startTestDB, stopTestDB, makeAuthHeaderForRole, app } from './setup.js';
import Vehicle from '../src/models/vehicle.model.js';
import { DHBOSS_CONFIG } from '../src/config/dhboss.config.js';

describe('POST /api/v1/vehicles/:id/verify-external', function () {
  let postStub = null;
  const original = { ...DHBOSS_CONFIG };

  before(async function () {
    await startTestDB();
  });

  after(async function () {
    await stopTestDB();
    if (postStub) postStub.restore();
    Object.assign(DHBOSS_CONFIG, original);
  });

  afterEach(async function () {
    await Vehicle.deleteMany({}); // vehicleNumber is unique among live vehicles
    if (postStub) {
      postStub.restore();
      postStub = null;
    }
    Object.assign(DHBOSS_CONFIG, original);
  });

  const createVehicle = () =>
    Vehicle.create({
      vehicleNumber: 'KA01AB1234',
      truckType: '14ft',
      length: { value: 14, unit: 'ft' },
      capacity: { value: 1.5, unit: 'tons' },
      bodyType: 'open',
      createdBy: '64a1f2b8e8f4b2d05cfae999',
      expiryDates: { insurance: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000) }
    });

  it('returns 503 when verification is not configured', async function () {
    const vehicle = await createVehicle();
    const auth = await makeAuthHeaderForRole('staff');

    const res = await request(app)
      .post(`/api/v1/vehicles/${vehicle._id}/verify-external`)
      .set('Authorization', auth)
      .expect(503);

    expect(res.body.success).to.equal(false);
    expect(res.body.data.rc.skipped).to.equal(true);
    expect(res.body.data.fastag.skipped).to.equal(true);
  });

  it('stores the result and reuses it instead of paying for it twice', async function () {
    Object.assign(DHBOSS_CONFIG, original, {
      enabled: true,
      apiKey: 'test-key',
      billerId: 'SBIB00000NAT25'
    });
    postStub = sinon.stub(axios, 'post').callsFake(() => Promise.resolve({ data: { respCode: '000' } }));

    const vehicle = await createVehicle();
    const auth = await makeAuthHeaderForRole('staff');
    const url = `/api/v1/vehicles/${vehicle._id}/verify-external`;

    const first = await request(app).post(url).set('Authorization', auth).expect(200);
    expect(first.body.data.cached).to.equal(false);
    expect(postStub.callCount).to.equal(2); // one RC hit + one FASTag hit

    const second = await request(app).post(url).set('Authorization', auth).expect(200);
    expect(second.body.data.cached).to.equal(true);
    expect(postStub.callCount).to.equal(2); // no additional paid hits

    const forced = await request(app)
      .post(url)
      .set('Authorization', auth)
      .send({ force: true })
      .expect(200);
    expect(forced.body.data.cached).to.equal(false);
    expect(postStub.callCount).to.equal(4);

    const stored = await Vehicle.findById(vehicle._id).select('+externalVerification');
    expect(stored.externalVerification.rc).to.deep.equal({ respCode: '000' });
    expect(stored.externalVerification.fastag).to.deep.equal({ respCode: '000' });
    expect(stored.verificationStatus).to.equal('pending'); // approval stays manual
  });

  const enableVendor = () =>
    Object.assign(DHBOSS_CONFIG, original, {
      enabled: true,
      apiKey: 'test-key',
      billerId: 'SBIB00000NAT25'
    });

  it('does not cache a total failure, so the next click retries', async function () {
    enableVendor();
    postStub = sinon.stub(axios, 'post').callsFake(() => Promise.reject({ request: {} }));

    const vehicle = await createVehicle();
    const auth = await makeAuthHeaderForRole('staff');
    const url = `/api/v1/vehicles/${vehicle._id}/verify-external`;

    await request(app).post(url).set('Authorization', auth).expect(502);
    expect(postStub.callCount).to.equal(2);

    postStub.callsFake(() => Promise.resolve({ data: { respCode: '000' } }));
    const retry = await request(app).post(url).set('Authorization', auth).expect(200);
    expect(retry.body.data.cached).to.equal(false);
    expect(postStub.callCount).to.equal(4);
  });

  it('keeps the stored result when a forced re-fetch fails completely', async function () {
    enableVendor();
    postStub = sinon.stub(axios, 'post').callsFake(() => Promise.resolve({ data: { respCode: '000' } }));

    const vehicle = await createVehicle();
    const auth = await makeAuthHeaderForRole('staff');
    const url = `/api/v1/vehicles/${vehicle._id}/verify-external`;

    await request(app).post(url).set('Authorization', auth).expect(200);

    postStub.callsFake(() => Promise.reject({ request: {} }));
    await request(app).post(url).set('Authorization', auth).send({ force: true }).expect(502);

    const stored = await Vehicle.findById(vehicle._id).select('+externalVerification');
    expect(stored.externalVerification.rc).to.deep.equal({ respCode: '000' });
  });

  it('uses and remembers the FASTag issuer chosen by staff', async function () {
    enableVendor();
    postStub = sinon.stub(axios, 'post').callsFake(() => Promise.resolve({ data: { respCode: '000' } }));

    const vehicle = await createVehicle();
    const auth = await makeAuthHeaderForRole('staff');
    const url = `/api/v1/vehicles/${vehicle._id}/verify-external`;
    const fastagBillerIds = () =>
      postStub.getCalls().filter((c) => c.args[0].includes('fastag_details')).map((c) => c.args[1].billerid);

    await request(app).post(url).set('Authorization', auth).send({ billerId: 'HDFC00000NAT5K' }).expect(200);
    expect(fastagBillerIds()).to.deep.equal(['HDFC00000NAT5K']);

    const saved = await Vehicle.findById(vehicle._id);
    expect(saved.fastag.billerId).to.equal('HDFC00000NAT5K');

    // A different issuer is a different lookup: it must not be served from cache.
    const switched = await request(app)
      .post(url)
      .set('Authorization', auth)
      .send({ billerId: 'TOLL00000NAT72' })
      .expect(200);
    expect(switched.body.data.cached).to.equal(false);

    // Later lookups reuse the remembered issuer instead of the env default.
    await request(app).post(url).set('Authorization', auth).send({ force: true }).expect(200);
    expect(fastagBillerIds()).to.deep.equal(['HDFC00000NAT5K', 'TOLL00000NAT72', 'TOLL00000NAT72']);
  });

  it('rejects a malformed biller id before spending a hit', async function () {
    const vehicle = await createVehicle();
    const auth = await makeAuthHeaderForRole('staff');

    await request(app)
      .post(`/api/v1/vehicles/${vehicle._id}/verify-external`)
      .set('Authorization', auth)
      .send({ billerId: 'not-a-biller' })
      .expect(400);
  });

  it('hides the raw RC payload from default reads but shows it to staff', async function () {
    enableVendor();
    postStub = sinon.stub(axios, 'post').callsFake(() => Promise.resolve({ data: { owner: 'ACME' } }));

    const vehicle = await createVehicle();
    const auth = await makeAuthHeaderForRole('staff');
    await request(app).post(`/api/v1/vehicles/${vehicle._id}/verify-external`).set('Authorization', auth).expect(200);

    const plain = await Vehicle.findById(vehicle._id).lean();
    expect(plain.externalVerification).to.equal(undefined);

    const staffView = await request(app).get(`/api/v1/vehicles/${vehicle._id}`).set('Authorization', auth).expect(200);
    expect(staffView.body.data.externalVerification.rc).to.deep.equal({ owner: 'ACME' });
  });
});
