import { expect } from 'chai';
import request from 'supertest';
import { startTestDB, stopTestDB, app } from './setup.js';
import Booking from '../src/models/booking.model.js';
import Customer from '../src/models/customer.model.js';
import Driver from '../src/models/driver.model.js';
import Supplier from '../src/models/supplier.model.js';
import User from '../src/models/user.model.js';

const uniq = () => `${Date.now()}${Math.floor(Math.random() * 100000)}`;

// Visibility rules (approved):
// - Open indents (no driver yet): every driver and every supplier can see them.
// - Trips (driver assigned): an employee driver sees only their own trips.
//   A company supplier sees trips of its own drivers, and trips booked to its supplier entity.
//   An individual supplier (a driver with a Supplier record) sees its own trips and its supplier-entity trips.
// - Customers see only their own bookings. Staff keep unscoped access.
describe('Booking indent and trip visibility', function () {
  let customerAuth;
  let otherCustomerAuth;
  let empDriverAuth;
  let otherCoDriverAuth;
  let individualAuth;
  let companyAAuth;
  let companyBAuth;

  let indent;
  let tripEmp;
  let tripOtherEmp;
  let tripIndividual;
  let tripSupplierEntity;

  const fixture = (overrides) => ({
    bookingId: `BKVIS${uniq()}`,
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

  const supplierUser = async (role, phone) => {
    const user = await User.create({ role, status: 'active', phone });
    return user;
  };

  before(async function () {
    await startTestDB();

    const cA = await User.create({ role: 'customer', status: 'active', phone: `+15591${uniq().slice(-6)}` });
    const customerA = await Customer.create({ user: cA._id, companyName: 'Customer A' });
    customerAuth = `Bearer ${cA.generateAccessToken()}`;

    const cB = await User.create({ role: 'customer', status: 'active', phone: `+15592${uniq().slice(-6)}` });
    await Customer.create({ user: cB._id, companyName: 'Customer B' });
    otherCustomerAuth = `Bearer ${cB.generateAccessToken()}`;

    // Company A (supplier user) with employee driver
    const uSA = await supplierUser('supplier', `+15593${uniq().slice(-6)}`);
    const companyA = await Supplier.create({ user: uSA._id, supplierType: 'company', phone: `+15594${uniq().slice(-6)}`, displayName: 'Company A' });
    companyAAuth = `Bearer ${uSA.generateAccessToken()}`;

    const uEmp = await User.create({ role: 'driver', status: 'active', phone: `+15595${uniq().slice(-6)}` });
    const empDriver = await Driver.create({ user: uEmp._id, name: 'Employee A', licenseNumber: `PENDING_${uEmp._id}`, supplierOwner: companyA._id });
    empDriverAuth = `Bearer ${uEmp.generateAccessToken()}`;

    // Company B (supplier user) with its own employee driver
    const uSB = await supplierUser('supplier', `+15596${uniq().slice(-6)}`);
    const companyB = await Supplier.create({ user: uSB._id, supplierType: 'company', phone: `+15597${uniq().slice(-6)}`, displayName: 'Company B' });
    companyBAuth = `Bearer ${uSB.generateAccessToken()}`;

    const uOther = await User.create({ role: 'driver', status: 'active', phone: `+15598${uniq().slice(-6)}` });
    const otherDriver = await Driver.create({ user: uOther._id, name: 'Employee B', licenseNumber: `PENDING_${uOther._id}`, supplierOwner: companyB._id });
    otherCoDriverAuth = `Bearer ${uOther.generateAccessToken()}`;

    // Individual supplier: a driver who is also the supplier
    const uInd = await User.create({ role: 'driver', status: 'active', phone: `+15599${uniq().slice(-6)}` });
    const indDriver = await Driver.create({ user: uInd._id, name: 'Solo', licenseNumber: `PENDING_${uInd._id}` });
    const indSupplier = await Supplier.create({ supplierType: 'individual', driver: indDriver._id, phone: `+15500${uniq().slice(-6)}`, displayName: 'Solo Supplier' });
    individualAuth = `Bearer ${uInd.generateAccessToken()}`;

    indent = await Booking.create(fixture({ customer: customerA._id }));
    tripEmp = await Booking.create(fixture({ customer: customerA._id, driver: empDriver._id }));
    tripOtherEmp = await Booking.create(fixture({ customer: customerA._id, driver: otherDriver._id }));
    tripIndividual = await Booking.create(fixture({ customer: customerA._id, driver: indDriver._id, supplierEntity: indSupplier._id }));
    tripSupplierEntity = await Booking.create(fixture({ customer: customerA._id, driver: otherDriver._id, supplierEntity: companyA._id }));
  });

  after(async function () {
    await stopTestDB();
  });

  const ids = (body) => JSON.stringify(body);

  describe('employee driver', function () {
    it('lists open indents and own trips only', async function () {
      const res = await request(app).get('/api/v1/bookings').set('Authorization', empDriverAuth);
      expect(res.status).to.equal(200);
      expect(ids(res.body)).to.include(String(indent._id));
      expect(ids(res.body)).to.include(String(tripEmp._id));
      expect(ids(res.body)).to.not.include(String(tripOtherEmp._id));
      expect(ids(res.body)).to.not.include(String(tripIndividual._id));
    });

    it('can open an open indent', async function () {
      const res = await request(app).get(`/api/v1/bookings/${indent._id}`).set('Authorization', empDriverAuth);
      expect(res.status).to.equal(200);
    });

    it('cannot open another driver trip', async function () {
      const res = await request(app).get(`/api/v1/bookings/${tripOtherEmp._id}`).set('Authorization', empDriverAuth);
      expect(res.status).to.equal(403);
    });
  });

  describe('company supplier', function () {
    it('lists indents, its drivers trips, and trips booked to its supplier entity', async function () {
      const res = await request(app).get('/api/v1/bookings').set('Authorization', companyAAuth);
      expect(res.status).to.equal(200);
      expect(ids(res.body)).to.include(String(indent._id));
      expect(ids(res.body)).to.include(String(tripEmp._id));
      expect(ids(res.body)).to.include(String(tripSupplierEntity._id));
      expect(ids(res.body)).to.not.include(String(tripOtherEmp._id));
      expect(ids(res.body)).to.not.include(String(tripIndividual._id));
    });

    it('can open its employee trip', async function () {
      const res = await request(app).get(`/api/v1/bookings/${tripEmp._id}`).set('Authorization', companyAAuth);
      expect(res.status).to.equal(200);
    });

    it('cannot open a trip of another company driver', async function () {
      const res = await request(app).get(`/api/v1/bookings/${tripOtherEmp._id}`).set('Authorization', companyAAuth);
      expect(res.status).to.equal(403);
    });

    it('cannot open a trip of another company', async function () {
      const res = await request(app).get(`/api/v1/bookings/${tripEmp._id}`).set('Authorization', companyBAuth);
      expect(res.status).to.equal(403);
    });
  });

  describe('other company driver', function () {
    it('cannot open the employee trip of company A', async function () {
      const res = await request(app).get(`/api/v1/bookings/${tripEmp._id}`).set('Authorization', otherCoDriverAuth);
      expect(res.status).to.equal(403);
    });
  });

  describe('individual supplier', function () {
    it('lists indents and own trips, including supplier-entity trips', async function () {
      const res = await request(app).get('/api/v1/bookings').set('Authorization', individualAuth);
      expect(res.status).to.equal(200);
      expect(ids(res.body)).to.include(String(indent._id));
      expect(ids(res.body)).to.include(String(tripIndividual._id));
      expect(ids(res.body)).to.not.include(String(tripEmp._id));
    });

    it('cannot open an employee trip of company A', async function () {
      const res = await request(app).get(`/api/v1/bookings/${tripEmp._id}`).set('Authorization', individualAuth);
      expect(res.status).to.equal(403);
    });
  });

  describe('customer', function () {
    it('can open their own booking', async function () {
      const res = await request(app).get(`/api/v1/bookings/${indent._id}`).set('Authorization', customerAuth);
      expect(res.status).to.equal(200);
    });

    it('cannot open another customer booking', async function () {
      const res = await request(app).get(`/api/v1/bookings/${indent._id}`).set('Authorization', otherCustomerAuth);
      expect(res.status).to.equal(403);
    });
  });
});
