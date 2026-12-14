import { expect } from 'chai';
import request from 'supertest';
import { startTestDB, stopTestDB, makeAuthHeaderForRole, app } from './setup.js';
import MasterData from '../src/models/masterData.model.js';
import VehicleRate from '../src/models/vehicleRate.model.js';
import { seedVehicleRates, VEHICLE_RATES } from '../src/scripts/seed-vehicle-rates.js';

describe('Vehicle Rates API (super-admin only)', function () {
  let superAdminAuth;
  let staffAuth;
  let internalAuth;

  before(async function () {
    await startTestDB();
    superAdminAuth = await makeAuthHeaderForRole('super-admin');
    staffAuth = await makeAuthHeaderForRole('staff');
    internalAuth = await makeAuthHeaderForRole('internal');
  });

  after(async function () {
    await stopTestDB();
  });

  beforeEach(async function () {
    await MasterData.deleteMany({});
    await VehicleRate.deleteMany({});
    await MasterData.create([
      { category: 'truck-type', key: 'tata-ace', displayName: 'Tata Ace', displayOrder: 1 },
      { category: 'truck-type', key: '32ft-mxl', displayName: '32ft MXL', displayOrder: 2 }
    ]);
  });

  it('creates a rate and lists it against the master truck type', async function () {
    const saved = await request(app)
      .put('/api/v1/vehicle-rates/32ft-mxl')
      .set('Authorization', superAdminAuth)
      .send({ ratePerKm: 29, minimumFare: 11000 });

    expect(saved.status).to.equal(200);
    expect(saved.body.data.ratePerKm).to.equal(29);
    expect(saved.body.data.minimumFare).to.equal(11000);
    expect(saved.body.data.isActive).to.equal(true);

    const list = await request(app).get('/api/v1/vehicle-rates').set('Authorization', superAdminAuth);
    expect(list.status).to.equal(200);
    const rows = list.body.data;
    expect(rows).to.have.length(2);

    const configured = rows.find((row) => row.truckType === '32ft-mxl');
    expect(configured.ratePerKm).to.equal(29);
    expect(configured.minimumFare).to.equal(11000);
    expect(configured.displayName).to.equal('32ft MXL');

    // Unconfigured types are listed with a null rate so the CRM can show "Not configured".
    const unconfigured = rows.find((row) => row.truckType === 'tata-ace');
    expect(unconfigured.ratePerKm).to.equal(null);
    expect(unconfigured.minimumFare).to.equal(null);
  });

  it('updates in place instead of creating a second document', async function () {
    await request(app)
      .put('/api/v1/vehicle-rates/32ft-mxl')
      .set('Authorization', superAdminAuth)
      .send({ ratePerKm: 29, minimumFare: 11000 });

    // No minimumFare in the second call: the configured floor must survive.
    await request(app)
      .put('/api/v1/vehicle-rates/32ft-mxl')
      .set('Authorization', superAdminAuth)
      .send({ ratePerKm: 31, isActive: false });

    const docs = await VehicleRate.find({ truckType: '32ft-mxl' });
    expect(docs).to.have.length(1);
    expect(docs[0].ratePerKm).to.equal(31);
    expect(docs[0].minimumFare).to.equal(11000);
    expect(docs[0].isActive).to.equal(false);
  });

  it('rejects an unknown truck type even though the upsert would create it', async function () {
    const res = await request(app)
      .put('/api/v1/vehicle-rates/not-a-truck')
      .set('Authorization', superAdminAuth)
      .send({ ratePerKm: 29 });

    expect(res.status).to.equal(400);
    expect(await VehicleRate.countDocuments()).to.equal(0);
  });

  it('rejects rates outside the typo-guard bounds', async function () {
    for (const ratePerKm of [0, 501, -5]) {
      const res = await request(app)
        .put('/api/v1/vehicle-rates/32ft-mxl')
        .set('Authorization', superAdminAuth)
        .send({ ratePerKm });
      expect(res.status, `ratePerKm ${ratePerKm}`).to.equal(400);
    }

    for (const minimumFare of [-1, 100001]) {
      const res = await request(app)
        .put('/api/v1/vehicle-rates/32ft-mxl')
        .set('Authorization', superAdminAuth)
        .send({ ratePerKm: 29, minimumFare });
      expect(res.status, `minimumFare ${minimumFare}`).to.equal(400);
    }
  });

  it('denies staff and internal users', async function () {
    for (const [label, auth] of [['staff', staffAuth], ['internal', internalAuth]]) {
      const list = await request(app).get('/api/v1/vehicle-rates').set('Authorization', auth);
      expect(list.status, `${label} list`).to.equal(403);

      const write = await request(app)
        .put('/api/v1/vehicle-rates/32ft-mxl')
        .set('Authorization', auth)
        .send({ ratePerKm: 29 });
      expect(write.status, `${label} write`).to.equal(403);
    }
  });

  // The seed is the only writer that bypasses the API, so it must respect the same
  // "only real truck types" rule and must never overwrite a rate the super admin set.
  describe('seed script', function () {
    it('creates a rate for every seeded truck type and skips unknown ones', async function () {
      const { created, unknown } = await seedVehicleRates();

      // Two master types exist in this fixture; the seed has more entries than that.
      expect(created.sort()).to.deep.equal(['32ft-mxl', 'tata-ace']);
      expect(unknown).to.have.length(VEHICLE_RATES.length - 2);
      expect(await VehicleRate.countDocuments()).to.equal(2);
    });

    it('never overwrites a rate the super admin already set', async function () {
      await VehicleRate.create({ truckType: '32ft-mxl', ratePerKm: 99 });
      // Rows that predate the floor have no minimumFare field at all.
      await VehicleRate.updateOne({ truckType: '32ft-mxl' }, { $unset: { minimumFare: 1 } });

      const { created, skipped } = await seedVehicleRates();

      expect(created).to.deep.equal(['tata-ace']);
      expect(skipped).to.deep.equal(['32ft-mxl']);

      const existing = await VehicleRate.findOne({ truckType: '32ft-mxl' });
      expect(existing.ratePerKm).to.equal(99);
      // The floor is filled in because the field was absent, not edited.
      expect(existing.minimumFare).to.equal(11000);
    });
  });
});
