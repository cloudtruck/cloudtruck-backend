import { expect } from 'chai';
import request from 'supertest';
import { startTestDB, stopTestDB, app } from './setup.js';
import Booking from '../src/models/booking.model.js';
import Customer from '../src/models/customer.model.js';
import Driver from '../src/models/driver.model.js';
import Permission from '../src/models/permission.model.js';
import Staff from '../src/models/staff.model.js';
import Supplier from '../src/models/supplier.model.js';
import User from '../src/models/user.model.js';
import Vehicle from '../src/models/vehicle.model.js';

const uniq = () => `${Date.now()}${Math.floor(Math.random() * 100000)}`;

// (3) Staff detail view needs booking.read. (4) A company supplier sees trips that use its trucks.
describe('Booking detail for staff, and company truck trips', function () {
  let staffNoReadAuth;
  let staffReadAuth;
  let companyAuth;
  let otherCompanyAuth;
  let ownerCustomerAuth;
  let booking;
  let truckTrip;

  const fixture = (overrides) => ({
    bookingId: `BKSTF${uniq()}`,
    pickup: { city: 'CityA', address: 'Addr', location: { type: 'Point', coordinates: [77.5946, 12.9716] } },
    drop: { city: 'CityB', address: 'Addr', location: { type: 'Point', coordinates: [77.7046, 12.9716] } },
    materialType: 'FMCG',
    weight: { value: 1, unit: 'tons' },
    truckTypeNeeded: '17ft',
    bodyType: 'open',
    advanceRequired: 0,
    loadDate: new Date(),
    loadTime: '10:00',
    status: 'created',
    ...overrides,
  });

  before(async function () {
    await startTestDB();

    const cu = await User.create({ role: 'customer', status: 'active', phone: `+15601${uniq().slice(-6)}` });
    const customer = await Customer.create({ user: cu._id, companyName: 'Owner' });
    ownerCustomerAuth = `Bearer ${cu.generateAccessToken()}`;

    const readPerm = await Permission.findOneAndUpdate(
      { key: 'booking.read' },
      { key: 'booking.read', name: 'booking.read', resource: 'booking', action: 'read', isActive: true },
      { upsert: true, new: true }
    );

    const noRead = await User.create({ role: 'staff', status: 'active' });
    await Staff.create({ user: noRead._id, name: `NoRead ${uniq()}`, permissions: [] });
    staffNoReadAuth = `Bearer ${noRead.generateAccessToken()}`;

    const withRead = await User.create({ role: 'staff', status: 'active' });
    await Staff.create({ user: withRead._id, name: `Read ${uniq()}`, permissions: [readPerm._id] });
    staffReadAuth = `Bearer ${withRead.generateAccessToken()}`;

    // Company A owns a truck; the trip is driven by someone else (a driver of company B)
    const uA = await User.create({ role: 'supplier', status: 'active', phone: `+15602${uniq().slice(-6)}` });
    const companyA = await Supplier.create({ user: uA._id, supplierType: 'company', phone: `+15603${uniq().slice(-6)}`, displayName: 'Company A' });
    companyAuth = `Bearer ${uA.generateAccessToken()}`;

    const uB = await User.create({ role: 'supplier', status: 'active', phone: `+15604${uniq().slice(-6)}` });
    await Supplier.create({ user: uB._id, supplierType: 'company', phone: `+15605${uniq().slice(-6)}`, displayName: 'Company B' });
    otherCompanyAuth = `Bearer ${uB.generateAccessToken()}`;

    const uDB = await User.create({ role: 'driver', status: 'active', phone: `+15606${uniq().slice(-6)}` });
    const driverB = await Driver.create({ user: uDB._id, name: 'Driver B', licenseNumber: `PENDING_${uDB._id}` });

    const truck = await Vehicle.create({
      vehicleNumber: `MH12TR${uniq().slice(-4)}`,
      truckType: '17ft',
      bodyType: 'open',
      capacity: { value: 10, unit: 'tons' },
      length: { value: 17, unit: 'ft' },
      expiryDates: { insurance: new Date('2030-01-01') },
      supplierOwner: companyA._id,
    });

    booking = await Booking.create(fixture({ customer: customer._id }));
    truckTrip = await Booking.create(fixture({ customer: customer._id, driver: driverB._id, vehicle: truck._id }));
  });

  after(async function () {
    await stopTestDB();
  });

  describe('staff detail view', function () {
    it('denies staff without booking.read with 403', async function () {
      const res = await request(app).get(`/api/v1/bookings/${booking._id}`).set('Authorization', staffNoReadAuth);
      expect(res.status).to.equal(403);
    });

    it('allows staff with booking.read', async function () {
      const res = await request(app).get(`/api/v1/bookings/${booking._id}`).set('Authorization', staffReadAuth);
      expect(res.status).to.equal(200);
    });
  });

  describe('company truck trips', function () {
    it('lets the company owner open a trip that uses its truck', async function () {
      const res = await request(app).get(`/api/v1/bookings/${truckTrip._id}`).set('Authorization', companyAuth);
      expect(res.status).to.equal(200);
    });

    it('does not let another company open that trip', async function () {
      const res = await request(app).get(`/api/v1/bookings/${truckTrip._id}`).set('Authorization', otherCompanyAuth);
      expect(res.status).to.equal(403);
    });

    it('still lets the owning customer open the trip', async function () {
      const res = await request(app).get(`/api/v1/bookings/${truckTrip._id}`).set('Authorization', ownerCustomerAuth);
      expect(res.status).to.equal(200);
    });
  });
});
