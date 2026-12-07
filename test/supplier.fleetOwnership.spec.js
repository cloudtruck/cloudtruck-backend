import { expect } from 'chai';
import { startTestDB, stopTestDB } from './setup.js';
import User from '../src/models/user.model.js';
import Supplier from '../src/models/supplier.model.js';
import Vehicle from '../src/models/vehicle.model.js';
import SupplierService from '../src/services/supplier.service.js';

const uniq = () => `${Date.now()}${Math.floor(Math.random() * 100000)}`;

describe('Supplier fleet vehicles are market (attached) trucks, not Cloudtruck own', function () {
  before(startTestDB);
  after(stopTestDB);

  afterEach(async function () {
    await Promise.all([User.deleteMany({}), Supplier.deleteMany({}), Vehicle.deleteMany({})]);
  });

  it('createFleetVehicle stores ownershipType attached with the supplier as owner', async function () {
    const user = await User.create({ role: 'supplier', status: 'active', phone: `+1557${uniq().slice(-9)}` });
    const supplier = await Supplier.create({
      user: user._id,
      supplierType: 'company',
      displayName: 'Fleet Co',
      phone: user.phone,
      verificationStatus: 'verified',
    });

    const vehicle = await SupplierService.createFleetVehicle(
      String(supplier._id),
      {
        truckNumber: `MH15AH${uniq().slice(-4)}`,
        truckType: '17ft',
        truckHeight: 8,
        truckLength: 17,
        truckCapacity: 10,
        insuranceExpiryDate: '2030-01-01',
        driverPhoneNumber: '9876543210',
        currentCity: 'Surat',
      },
      user._id
    );

    expect(vehicle.ownershipType).to.equal('attached');
    expect(vehicle.ownerRef.kind).to.equal('Supplier');
    expect(String(vehicle.ownerRef.item)).to.equal(String(supplier._id));

    const saved = await Vehicle.findById(vehicle._id);
    expect(saved.ownershipType).to.equal('attached');
  });
});
