import { expect } from 'chai';
import { startTestDB, stopTestDB } from './setup.js';
import SupplierService from '../src/services/supplier.service.js';
import User from '../src/models/user.model.js';
import Supplier from '../src/models/supplier.model.js';

const GSTIN = '27AAPFU0939F1ZV';
let n = 0;
const company = (extra = {}) => ({
  supplierType: 'company',
  displayName: `Fleet ${++n}`,
  phone: `91845972${String(7000 + n)}`,
  ...extra,
});

describe('Supplier GSTIN uniqueness', function () {
  let actor;

  before(startTestDB);
  after(stopTestDB);

  beforeEach(async function () {
    actor = await User.create({ email: `gstin-${Date.now()}@cloudtruck.test`, role: 'staff', status: 'active' });
  });

  afterEach(async function () {
    await Promise.all([User.deleteMany({}), Supplier.deleteMany({})]);
  });

  it('has its unique partial index actually created in MongoDB', async function () {
    // init() rejects on the (separate, known) panNumber index defect, but indexes are built in
    // declaration order and gstin_1 comes before it.
    await Supplier.init().catch(() => {});
    const idx = (await Supplier.collection.indexes()).find((i) => i.name === 'gstin_1');
    expect(idx, 'gstin_1 index missing').to.exist;
    expect(idx.unique).to.equal(true);
  });

  it('rejects a second supplier with the same GSTIN (case/space-insensitive) with 409', async function () {
    await SupplierService.createSupplier(company({ gstin: GSTIN }), actor._id);
    try {
      await SupplierService.createSupplier(company({ gstin: ` ${GSTIN.toLowerCase()} ` }), actor._id);
      expect.fail('should have thrown');
    } catch (err) {
      expect(err.statusCode).to.equal(409);
      expect(err.message).to.match(/GSTIN already registered/);
    }
  });

  it('allows many suppliers without a GSTIN', async function () {
    await SupplierService.createSupplier(company(), actor._id);
    await SupplierService.createSupplier(company(), actor._id);
    expect(await Supplier.countDocuments({})).to.equal(2);
  });

  it('allows reusing the GSTIN of a deleted supplier', async function () {
    const first = await SupplierService.createSupplier(company({ gstin: GSTIN }), actor._id);
    await Supplier.updateOne({ _id: first._id }, { isDeleted: true });
    const again = await SupplierService.createSupplier(company({ gstin: GSTIN }), actor._id);
    expect(again.gstin).to.equal(GSTIN);
  });

  it('update: rejects another supplier\'s GSTIN, accepts its own unchanged', async function () {
    const a = await SupplierService.createSupplier(company({ gstin: GSTIN }), actor._id);
    const b = await SupplierService.createSupplier(company(), actor._id);
    try {
      await SupplierService.updateSupplier(b._id, { gstin: GSTIN }, actor._id);
      expect.fail('should have thrown');
    } catch (err) {
      expect(err.statusCode).to.equal(409);
    }
    const same = await SupplierService.updateSupplier(a._id, { gstin: GSTIN, city: 'Pune' }, actor._id);
    expect(same.city).to.equal('Pune');
  });
});
