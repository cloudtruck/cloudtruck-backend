import { expect } from 'chai';
import { startTestDB, stopTestDB } from './setup.js';
import User from '../src/models/user.model.js';
import Driver from '../src/models/driver.model.js';
import Vehicle from '../src/models/vehicle.model.js';
import VehicleService from '../src/services/vehicle.service.js';

const uniq = () => `${Date.now()}${Math.floor(Math.random() * 100000)}`;

describe('Driver-added trucks are market (attached) trucks, not Cloudtruck own', function () {
  before(startTestDB);
  after(stopTestDB);

  afterEach(async function () {
    await Promise.all([User.deleteMany({}), Driver.deleteMany({}), Vehicle.deleteMany({})]);
  });

  it('addDriverTruck stores ownershipType attached with the driver as owner', async function () {
    const user = await User.create({ role: 'driver', status: 'active', phone: `+1556${uniq().slice(-9)}` });
    const driver = await Driver.create({
      user: user._id,
      name: 'Ravi Driver',
      licenseNumber: `PENDING_${user._id}`,
    });

    const vehicle = await VehicleService.addDriverTruck(user._id, {
      truckNumber: `MH15AH${uniq().slice(-4)}`,
      truckType: '17ft',
      truckHeight: 8,
      truckLength: 17,
      truckCapacity: 10,
      insuranceExpiryDate: '2030-01-01',
      driverPhoneNumber: '9876543210',
      currentCity: 'Surat',
    });

    expect(vehicle.ownershipType).to.equal('attached');
    expect(vehicle.ownerRef.kind).to.equal('Driver');
    expect(String(vehicle.ownerRef.item)).to.equal(String(driver._id));

    const saved = await Vehicle.findById(vehicle._id);
    expect(saved.ownershipType).to.equal('attached');
  });
});
