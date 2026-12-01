import { expect } from 'chai';
import { startTestDB, stopTestDB } from './setup.js';
import SupplierService from '../src/services/supplier.service.js';
import User from '../src/models/user.model.js';
import Supplier from '../src/models/supplier.model.js';
import Driver from '../src/models/driver.model.js';
import ApiError from '../src/utils/ApiError.js';

describe('SupplierService - dual-role phone identity & fleet driver lookup', function () {
  let actorUser;

  before(async function () {
    await startTestDB();
    await User.syncIndexes();
  });

  after(async function () {
    await stopTestDB();
  });

  beforeEach(async function () {
    actorUser = await User.create({ email: 'staff-sup@cloudtruck.test', role: 'staff', status: 'active' });
  });

  afterEach(async function () {
    await Promise.all([User.deleteMany({}), Supplier.deleteMany({}), Driver.deleteMany({})]);
  });

  it('creates a company supplier even when the phone is already owned by a driver User', async function () {
    const driverUser = await User.create({ phone: '918459727040', role: 'driver', status: 'active' });

    const supplier = await SupplierService.createSupplier(
      {
        supplierType: 'company',
        displayName: 'Fleet Owner Co',
        companyName: 'Fleet Owner Co Pvt Ltd',
        phone: '8459727040'
      },
      actorUser._id
    );

    expect(supplier).to.not.be.null;
    expect(supplier.user.toString()).to.not.equal(driverUser._id.toString());

    const supplierUser = await User.findById(supplier.user);
    expect(supplierUser.role).to.equal('supplier');
    expect(supplierUser.phone).to.equal('918459727040');
  });

  it('rejects duplicate company supplier creation for the same phone with ApiError 409', async function () {
    await SupplierService.createSupplier(
      {
        supplierType: 'company',
        displayName: 'First Fleet',
        phone: '918459727041'
      },
      actorUser._id
    );

    let err = null;
    try {
      await SupplierService.createSupplier(
        {
          supplierType: 'company',
          displayName: 'Second Fleet',
          phone: '+91 84597-27041'
        },
        actorUser._id
      );
    } catch (e) {
      err = e;
    }

    expect(err).to.be.an.instanceOf(ApiError);
    expect(err.statusCode).to.equal(409);
  });

  it('addDriverToFleet never attaches a Driver profile to a non-driver User when looking up by phone', async function () {
    const companySupplier = await SupplierService.createSupplier(
      {
        supplierType: 'company',
        displayName: 'Owner Fleet',
        phone: '918459727042'
      },
      actorUser._id
    );

    // Existing customer User with the driver's phone
    const customerUser = await User.create({ phone: '918459727043', role: 'customer', status: 'active' });

    const fleetDriver = await SupplierService.addDriverToFleet(
      companySupplier._id,
      { phone: '8459727043', name: 'Fleet Driver', licenseNumber: 'LIC-FLEET-43' },
      actorUser._id
    );

    expect(fleetDriver.user.toString()).to.not.equal(customerUser._id.toString());
    const linkedUser = await User.findById(fleetDriver.user);
    expect(linkedUser.role).to.equal('driver');
    expect(linkedUser.phone).to.equal('918459727043');
  });
});
