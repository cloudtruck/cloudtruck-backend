import { expect } from 'chai';
import { startTestDB, stopTestDB } from './setup.js';
import SupplierService from '../src/services/supplier.service.js';
import User from '../src/models/user.model.js';
import Supplier from '../src/models/supplier.model.js';
import Vehicle from '../src/models/vehicle.model.js';
import errorHandler from '../src/middlewares/errorHandler.middleware.js';

let n = 0;
const company = (extra = {}) => ({
  supplierType: 'company',
  displayName: `Fleet ${++n}`,
  phone: `91845973${String(1000 + n)}`,
  ...extra,
});
const vehicle = (vehicleNumber) => ({
  vehicleNumber, truckType: 'Open Body', ownershipType: 'own', bodyType: 'open',
  height: { value: 8, unit: 'ft' }, length: { value: 20, unit: 'ft' }, capacity: { value: 10, unit: 'tons' }, expiryDates: { insurance: new Date('2030-01-01') },
});

const rejection = (promise) => promise.then(() => { throw new Error('expected a rejection'); }, (err) => err);

describe('Unique PAN (supplier) and vehicle number indexes', function () {
  let actor;
  before(startTestDB);
  after(stopTestDB);
  beforeEach(async function () {
    actor = await User.create({ email: `uid-${Date.now()}@cloudtruck.test`, role: 'staff', status: 'active' });
  });
  afterEach(() => Promise.all([User.deleteMany({}), Supplier.deleteMany({}), Vehicle.deleteMany({})]));

  it('both indexes are actually created', async function () {
    await Promise.all([Supplier.init(), Vehicle.init()]);
    const pan = (await Supplier.collection.indexes()).find((i) => i.name === 'panNumber_1');
    const veh = (await Vehicle.collection.indexes()).find((i) => i.name === 'vehicleNumber_unique_live');
    expect(pan?.unique, 'panNumber_1').to.equal(true);
    expect(veh?.unique, 'vehicleNumber_unique_live').to.equal(true);
  });

  it('vehicle unique index still builds when production\'s old plain vehicleNumber_1 index exists', async function () {
    await Vehicle.collection.dropIndexes();
    await Vehicle.collection.createIndex({ vehicleNumber: 1 }, { name: 'vehicleNumber_1', background: true });
    try {
      await Vehicle.createIndexes(); // autoIndex only creates, it never drops
      const names = (await Vehicle.collection.indexes()).map((i) => i.name);
      expect(names).to.include('vehicleNumber_unique_live');
    } finally {
      await Vehicle.syncIndexes(); // leave the shared test DB as the schema defines it
    }
  });

  it('supplier: rejects a duplicate PAN on create and update with 409', async function () {
    await SupplierService.createSupplier(company({ panNumber: 'abcde1234f' }), actor._id);
    const dup = await rejection(SupplierService.createSupplier(company({ panNumber: 'ABCDE1234F' }), actor._id));
    expect(dup.statusCode).to.equal(409);
    expect(dup.message).to.match(/PAN/);
    const b = await SupplierService.createSupplier(company(), actor._id);
    expect((await rejection(SupplierService.updateSupplier(b._id, { panNumber: 'ABCDE1234F' }, actor._id))).statusCode).to.equal(409);
  });

  it('supplier: a PAN derived from a second GSTIN of the same entity is rejected with 409', async function () {
    await SupplierService.createSupplier(company({ gstin: '27AAPFU0939F1ZV' }), actor._id);
    // same PAN, other state: caught by the unique index (PAN is derived in the model hook)
    expect((await rejection(SupplierService.createSupplier(company({ gstin: '24AAPFU0939F1ZV' }), actor._id))).statusCode).to.equal(409);
  });

  it('supplier: a blank PAN is stored as null (not indexed), and a deleted supplier\'s PAN is reusable', async function () {
    await SupplierService.createSupplier(company({ panNumber: '' }), actor._id);
    await SupplierService.createSupplier(company({ panNumber: '  ' }), actor._id);
    const a = await SupplierService.createSupplier(company({ panNumber: 'ABCDE1234F' }), actor._id);
    await Supplier.updateOne({ _id: a._id }, { isDeleted: true });
    const again = await SupplierService.createSupplier(company({ panNumber: 'ABCDE1234F' }), actor._id);
    expect(again.panNumber).to.equal('ABCDE1234F');
  });

  it('vehicle: duplicate number is rejected by the DB, but a deleted vehicle\'s number is reusable', async function () {
    const v = await Vehicle.create(vehicle('MH12AB1234'));
    let err;
    await Vehicle.create(vehicle('mh12ab1234')).catch((e) => { err = e; });
    expect(err?.code).to.equal(11000);
    await Vehicle.updateOne({ _id: v._id }, { isDeleted: true });
    expect(await Vehicle.create(vehicle('MH12AB1234'))).to.exist;
  });

  it('error handler maps a duplicate-key error to 409 without leaking field names', function () {
    let status; let body;
    const res = { status(s) { status = s; return this; }, json(b) { body = b; } };
    errorHandler({ code: 11000, keyPattern: { vehicleNumber: 1 }, message: 'E11000' }, { originalUrl: '/x', method: 'POST' }, res, () => {});
    expect(status).to.equal(409);
    expect(body.message).to.equal('This record already exists');
    expect(body.message).to.not.match(/vehicleNumber/);
  });
});
