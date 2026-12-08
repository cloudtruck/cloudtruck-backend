import { expect } from 'chai';
import request from 'supertest';
import { startTestDB, stopTestDB, makeAuthHeaderForRole, app } from './setup.js';
import Booking from '../src/models/booking.model.js';
import Customer from '../src/models/customer.model.js';
import Document from '../src/models/document.model.js';
import Driver from '../src/models/driver.model.js';
import Supplier from '../src/models/supplier.model.js';
import User from '../src/models/user.model.js';

const uniq = () => `${Date.now()}${Math.floor(Math.random() * 100000)}`;

// Document access rules:
// - GET /documents/:id checks the document's owner, like the entity route.
// - Company owners read documents of their employees' trips and trips using their trucks.
// - Suppliers may read documents of open indents (no driver assigned), as approved.
// - Other companies and other customers get 403.
describe('Document access for suppliers and by document id', function () {
  let ownerCustomerAuth;
  let otherCustomerAuth;
  let companyAAuth;
  let companyBAuth;
  let staffDocAuth;
  let employeeTrip;
  let openIndent;
  let employeeTripDoc;
  let openIndentDoc;
  let orphanDoc;

  const bookingFixture = (overrides) => ({
    bookingId: `BKDOC${uniq()}`,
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

  const documentFor = (kind, item, uploadedBy) => ({
    ownerRef: { kind, item },
    documentType: 'lr-copy',
    type: 'lr-copy',
    url: 'https://example.com/doc.pdf',
    cloudinaryId: `cid-${uniq()}`,
    format: 'pdf',
    bytes: 10,
    uploadedBy,
  });

  before(async function () {
    await startTestDB();

    const cu = await User.create({ role: 'customer', status: 'active', phone: `+15611${uniq().slice(-6)}` });
    const customer = await Customer.create({ user: cu._id, companyName: 'Owner' });
    ownerCustomerAuth = `Bearer ${cu.generateAccessToken()}`;

    const ou = await User.create({ role: 'customer', status: 'active', phone: `+15612${uniq().slice(-6)}` });
    await Customer.create({ user: ou._id, companyName: 'Other' });
    otherCustomerAuth = `Bearer ${ou.generateAccessToken()}`;

    const uA = await User.create({ role: 'supplier', status: 'active', phone: `+15613${uniq().slice(-6)}` });
    const companyA = await Supplier.create({ user: uA._id, supplierType: 'company', phone: `+15614${uniq().slice(-6)}`, displayName: 'Company A' });
    companyAAuth = `Bearer ${uA.generateAccessToken()}`;

    const uB = await User.create({ role: 'supplier', status: 'active', phone: `+15615${uniq().slice(-6)}` });
    await Supplier.create({ user: uB._id, supplierType: 'company', phone: `+15616${uniq().slice(-6)}`, displayName: 'Company B' });
    companyBAuth = `Bearer ${uB.generateAccessToken()}`;

    const uE = await User.create({ role: 'driver', status: 'active', phone: `+15617${uniq().slice(-6)}` });
    const employee = await Driver.create({ user: uE._id, name: 'Employee A', licenseNumber: `PENDING_${uE._id}`, supplierOwner: companyA._id });

    employeeTrip = await Booking.create(bookingFixture({ customer: customer._id, driver: employee._id }));
    openIndent = await Booking.create(bookingFixture({ customer: customer._id }));

    employeeTripDoc = await Document.create(documentFor('booking', employeeTrip._id, cu._id));
    openIndentDoc = await Document.create(documentFor('booking', openIndent._id, cu._id));
    orphanDoc = await Document.create({ ...documentFor('booking', null, cu._id), ownerRef: { kind: null, item: null } });

    staffDocAuth = await makeAuthHeaderForRole('staff');
  });

  after(async function () {
    await stopTestDB();
  });

  describe('GET /documents/:id', function () {
    it('denies an unrelated customer with 403', async function () {
      const res = await request(app).get(`/api/v1/documents/${employeeTripDoc._id}`).set('Authorization', otherCustomerAuth);
      expect(res.status).to.equal(403);
    });

    it('denies a document with no owner to a customer', async function () {
      const res = await request(app).get(`/api/v1/documents/${orphanDoc._id}`).set('Authorization', ownerCustomerAuth);
      expect(res.status).to.equal(403);
    });

    it('allows the owning customer', async function () {
      const res = await request(app).get(`/api/v1/documents/${employeeTripDoc._id}`).set('Authorization', ownerCustomerAuth);
      expect(res.status).to.equal(200);
    });

    it('allows staff with document.read', async function () {
      const res = await request(app).get(`/api/v1/documents/${employeeTripDoc._id}`).set('Authorization', staffDocAuth);
      expect(res.status).to.equal(200);
    });
  });

  describe('company supplier, trip documents', function () {
    it('lets the company owner read its employee trip LR', async function () {
      const res = await request(app).get(`/api/v1/documents/booking/${employeeTrip._id}/lr`).set('Authorization', companyAAuth);
      expect(res.status).to.not.equal(403);
    });

    it('does not let another company read that trip LR', async function () {
      const res = await request(app).get(`/api/v1/documents/booking/${employeeTrip._id}/lr`).set('Authorization', companyBAuth);
      expect(res.status).to.equal(403);
    });

    it('does not let another company read that trip by document id', async function () {
      const res = await request(app).get(`/api/v1/documents/${employeeTripDoc._id}`).set('Authorization', companyBAuth);
      expect(res.status).to.equal(403);
    });
  });

  describe('supplier, open indent documents (approved)', function () {
    it('lets a supplier read documents of an open indent', async function () {
      const res = await request(app).get(`/api/v1/documents/booking/${openIndent._id}/lr`).set('Authorization', companyBAuth);
      expect(res.status).to.not.equal(403);
    });

    it('lets a supplier read an open indent document by id', async function () {
      const res = await request(app).get(`/api/v1/documents/${openIndentDoc._id}`).set('Authorization', companyBAuth);
      expect(res.status).to.equal(200);
    });

    it('still denies an unrelated customer on an open indent document', async function () {
      const res = await request(app).get(`/api/v1/documents/${openIndentDoc._id}`).set('Authorization', otherCustomerAuth);
      expect(res.status).to.equal(403);
    });
  });
});
