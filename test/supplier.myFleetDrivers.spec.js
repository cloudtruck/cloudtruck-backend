import { expect } from 'chai';
import request from 'supertest';
import { startTestDB, stopTestDB, makeAuthHeaderForRole, app } from './setup.js';
import User from '../src/models/user.model.js';
import Supplier from '../src/models/supplier.model.js';
import Driver from '../src/models/driver.model.js';
import Vehicle from '../src/models/vehicle.model.js';
import SupplierService from '../src/services/supplier.service.js';

const uniq = () => `${Date.now()}${Math.floor(Math.random() * 100000)}`;

async function createSupplierFixture(label = 'A') {
  const user = await User.create({
    role: 'supplier',
    status: 'active',
    phone: `+9198${uniq().slice(-8)}`,
  });
  const supplier = await Supplier.create({
    user: user._id,
    supplierType: 'company',
    displayName: `Fleet ${label}`,
    phone: user.phone,
    verificationStatus: 'verified',
  });
  return { user, supplier, auth: `Bearer ${user.generateAccessToken()}` };
}

async function createDriverFixture(supplierId, name = 'Ramesh Kumar') {
  const user = await User.create({
    role: 'driver',
    status: 'active',
    phone: `+9197${uniq().slice(-8)}`,
  });
  const driver = await Driver.create({
    user: user._id,
    name,
    licenseNumber: `DL-${uniq().slice(-6)}`,
    supplierOwner: supplierId,
    driverRole: 'employee',
    isApprovedBySupplier: true,
    availability: 'available',
  });
  return { user, driver };
}

async function createVehicleFixture(supplierId) {
  return Vehicle.create({
    vehicleNumber: `MH12AB${uniq().slice(-4)}`,
    truckType: '17ft',
    length: { value: 17, unit: 'ft' },
    capacity: { value: 10, unit: 'tons' },
    bodyType: 'open',
    expiryDates: { insurance: new Date('2030-01-01') },
    ownershipType: 'attached',
    ownerRef: { kind: 'Supplier', item: supplierId },
    supplierOwner: supplierId,
    availability: 'available',
  });
}

describe('Supplier self-service fleet driver management', function () {
  before(startTestDB);
  after(stopTestDB);

  afterEach(async function () {
    await Promise.all([
      User.deleteMany({}),
      Supplier.deleteMany({}),
      Driver.deleteMany({}),
      Vehicle.deleteMany({}),
    ]);
  });

  it('getFleetVehicles populates currentDriver and getFleetDrivers attaches assigned vehicle', async function () {
    const { user, supplier } = await createSupplierFixture();
    const { driver: d1 } = await createDriverFixture(supplier._id, 'Driver One');
    const { driver: d2 } = await createDriverFixture(supplier._id, 'Driver Two');
    const vehicle = await createVehicleFixture(supplier._id);

    await SupplierService.assignDriverToFleetVehicle(
      supplier._id,
      vehicle._id,
      d1._id,
      user._id
    );

    const vehiclesRes = await SupplierService.getFleetVehicles(supplier._id);
    expect(vehiclesRes.data).to.have.lengthOf(1);
    expect(vehiclesRes.data[0].currentDriver).to.be.an('object');
    expect(vehiclesRes.data[0].currentDriver.name).to.equal('Driver One');
    expect(vehiclesRes.data[0].currentDriver.licenseNumber).to.equal(d1.licenseNumber);

    const driversRes = await SupplierService.getFleetDrivers(supplier._id);
    expect(driversRes.data).to.have.lengthOf(2);
    const foundD1 = driversRes.data.find((d) => String(d._id) === String(d1._id));
    const foundD2 = driversRes.data.find((d) => String(d._id) === String(d2._id));
    expect(foundD1.vehicle).to.be.an('object');
    expect(foundD1.vehicle.vehicleNumber).to.equal(vehicle.vehicleNumber);
    expect(foundD2.vehicle).to.equal(null);
  });

  it('assignDriverToFleetVehicle clears previous vehicle assignment in same fleet and supports unassign', async function () {
    const { user, supplier } = await createSupplierFixture();
    const { user: driverUser, driver } = await createDriverFixture(supplier._id);
    const v1 = await createVehicleFixture(supplier._id);
    const v2 = await createVehicleFixture(supplier._id);

    const assigned1 = await SupplierService.assignDriverToFleetVehicle(
      supplier._id,
      v1._id,
      driver._id,
      user._id
    );
    expect(String(assigned1.currentDriver._id)).to.equal(String(driver._id));
    expect(assigned1.driverPhoneNumber).to.equal(driverUser.phone);

    // Assigning same driver to v2 clears v1.currentDriver
    await SupplierService.assignDriverToFleetVehicle(
      supplier._id,
      v2._id,
      driver._id,
      user._id
    );
    const refreshedV1 = await Vehicle.findById(v1._id);
    const refreshedV2 = await Vehicle.findById(v2._id);
    expect(refreshedV1.currentDriver).to.equal(null);
    expect(String(refreshedV2.currentDriver)).to.equal(String(driver._id));

    // Unassign with null
    const unassigned = await SupplierService.assignDriverToFleetVehicle(
      supplier._id,
      v2._id,
      null,
      user._id
    );
    expect(unassigned.currentDriver).to.equal(null);
  });

  it('removeDriverFromFleet clears currentDriver on assigned fleet vehicles', async function () {
    const { user, supplier } = await createSupplierFixture();
    const { driver } = await createDriverFixture(supplier._id);
    const vehicle = await createVehicleFixture(supplier._id);

    await SupplierService.assignDriverToFleetVehicle(supplier._id, vehicle._id, driver._id, user._id);
    await SupplierService.removeDriverFromFleet(supplier._id, driver._id, user._id);

    const refreshedVehicle = await Vehicle.findById(vehicle._id);
    const refreshedDriver = await Driver.findById(driver._id);
    expect(refreshedVehicle.currentDriver).to.equal(null);
    expect(refreshedDriver.supplierOwner).to.equal(null);
  });

  it('enforces tenant isolation across suppliers', async function () {
    const supA = await createSupplierFixture('A');
    const supB = await createSupplierFixture('B');
    const { driver: driverB } = await createDriverFixture(supB.supplier._id, 'Driver B');
    const vehicleA = await createVehicleFixture(supA.supplier._id);
    const vehicleB = await createVehicleFixture(supB.supplier._id);

    // Supplier A cannot update Supplier B's driver
    const patchRes = await request(app)
      .patch(`/api/v1/suppliers/my-fleet/drivers/${driverB._id}`)
      .set('Authorization', supA.auth)
      .send({ name: 'Hijacked' });
    expect(patchRes.status).to.equal(404);

    // Supplier A cannot assign Supplier B's driver to Supplier A's vehicle
    const assignCrossDriver = await request(app)
      .patch(`/api/v1/suppliers/my-fleet/vehicles/${vehicleA._id}/assign-driver`)
      .set('Authorization', supA.auth)
      .send({ driverId: String(driverB._id) });
    expect(assignCrossDriver.status).to.equal(404);

    // Supplier A cannot assign to Supplier B's vehicle
    const assignCrossVehicle = await request(app)
      .patch(`/api/v1/suppliers/my-fleet/vehicles/${vehicleB._id}/assign-driver`)
      .set('Authorization', supA.auth)
      .send({ driverId: null });
    expect(assignCrossVehicle.status).to.equal(404);
  });

  it('HTTP routes validate payloads, guard by isSupplier, and update/delete/assign', async function () {
    const { supplier, auth } = await createSupplierFixture();
    const { driver } = await createDriverFixture(supplier._id, 'Original Name');
    const vehicle = await createVehicleFixture(supplier._id);

    // Non-supplier blocked with 403
    const driverAuth = await makeAuthHeaderForRole('driver');
    const forbiddenRes = await request(app)
      .patch(`/api/v1/suppliers/my-fleet/drivers/${driver._id}`)
      .set('Authorization', driverAuth)
      .send({ name: 'Should Fail' });
    expect(forbiddenRes.status).to.equal(403);

    // Empty body fails Zod validation (400)
    const invalidRes = await request(app)
      .patch(`/api/v1/suppliers/my-fleet/drivers/${driver._id}`)
      .set('Authorization', auth)
      .send({});
    expect(invalidRes.status).to.equal(400);

    // Valid PATCH /my-fleet/drivers/:driverId
    const updateRes = await request(app)
      .patch(`/api/v1/suppliers/my-fleet/drivers/${driver._id}`)
      .set('Authorization', auth)
      .send({ name: 'Updated Name', licenseNumber: 'DL-NEW-999', availability: 'offline' });
    expect(updateRes.status).to.equal(200);
    expect(updateRes.body.data.name).to.equal('Updated Name');
    expect(updateRes.body.data.licenseNumber).to.equal('DL-NEW-999');
    expect(updateRes.body.data.availability).to.equal('offline');

    // Valid PATCH /my-fleet/vehicles/:vehicleId/assign-driver
    const assignRes = await request(app)
      .patch(`/api/v1/suppliers/my-fleet/vehicles/${vehicle._id}/assign-driver`)
      .set('Authorization', auth)
      .send({ driverId: String(driver._id) });
    expect(assignRes.status).to.equal(200);
    expect(String(assignRes.body.data.currentDriver._id)).to.equal(String(driver._id));

    // Valid DELETE /my-fleet/drivers/:driverId clears vehicle.currentDriver
    const deleteRes = await request(app)
      .delete(`/api/v1/suppliers/my-fleet/drivers/${driver._id}`)
      .set('Authorization', auth);
    expect(deleteRes.status).to.equal(200);

    const vAfter = await Vehicle.findById(vehicle._id);
    expect(vAfter.currentDriver).to.equal(null);
  });
});
