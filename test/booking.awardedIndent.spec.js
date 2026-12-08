import { expect } from 'chai';
import request from 'supertest';
import { startTestDB, stopTestDB, app } from './setup.js';
import Booking from '../src/models/booking.model.js';
import Customer from '../src/models/customer.model.js';
import Supplier from '../src/models/supplier.model.js';
import Driver from '../src/models/driver.model.js';
import User from '../src/models/user.model.js';
import Document from '../src/models/document.model.js';
import BookingService from '../src/services/booking.service.js';

const uniq = () => `${Date.now()}${Math.floor(Math.random() * 100000)}`;

// An indent awarded to a company (supplierEntity set) but without a driver is NOT open:
// only that company (and, for drivers, its employees) may see it.
describe('Indent awarded to a company before a driver is assigned', function () {
  let companyA;
  let companyBUser;
  let companyAUser;
  let awarded;
  let awardedDoc;

  const bookingFixture = (overrides) => ({
    bookingId: `BKAWD${uniq()}`,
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

    const cu = await User.create({ role: 'customer', status: 'active', phone: `+15621${uniq().slice(-6)}` });
    const customer = await Customer.create({ user: cu._id, companyName: 'Awd Customer' });

    const uA = await User.create({ role: 'supplier', status: 'active', phone: `+15622${uniq().slice(-6)}` });
    companyA = await Supplier.create({ user: uA._id, supplierType: 'company', phone: `+15623${uniq().slice(-6)}`, displayName: 'Awd A' });
    companyAUser = uA;

    const uB = await User.create({ role: 'supplier', status: 'active', phone: `+15624${uniq().slice(-6)}` });
    await Supplier.create({ user: uB._id, supplierType: 'company', phone: `+15625${uniq().slice(-6)}`, displayName: 'Awd B' });
    companyBUser = uB;

    awarded = await Booking.create(bookingFixture({ customer: customer._id, supplierEntity: companyA._id }));
    awardedDoc = await Document.create({
      ownerRef: { kind: 'booking', item: awarded._id },
      documentType: 'lr-copy',
      type: 'lr-copy',
      url: 'https://example.com/lr.pdf',
      cloudinaryId: `cid-${uniq()}`,
      format: 'pdf',
      bytes: 10,
      uploadedBy: cu._id,
    });
  });

  after(async function () {
    await stopTestDB();
  });

  it('denies another company the detail of an awarded indent (no driver)', async function () {
    let error;
    try {
      await BookingService.getBookingById(String(awarded._id), companyBUser._id, 'supplier');
    } catch (err) {
      error = err;
    }
    expect(error, 'expected 403').to.exist;
    expect(error.statusCode).to.equal(403);
  });

  it('does not list the awarded indent for another company', async function () {
    const result = await BookingService.getBookingsForRequester(
      { _id: companyBUser._id, role: 'supplier' },
      {},
      { page: 1, limit: 100 }
    );
    const rows = Array.isArray(result) ? result : result.data || result.docs || [];
    const ids = rows.map((b) => String(b._id));
    expect(ids).to.not.include(String(awarded._id));
  });

  it('denies another company the documents of an awarded indent', async function () {
    const token = companyBUser.generateAccessToken();
    const res = await request(app)
      .get(`/api/v1/documents/${awardedDoc._id}`)
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).to.equal(403);
  });

  describe('drivers and open-indent documents (approved)', function () {
    let driverToken;

    before(async function () {
      const cu = await User.findOne({ role: 'customer' }).lean();
      const customer = await Customer.findOne({ user: cu._id }).lean();
      const openIndent = await Booking.create(bookingFixture({ customer: customer._id }));
      await Document.create({
        ownerRef: { kind: 'booking', item: openIndent._id },
        documentType: 'lr-copy',
        type: 'lr-copy',
        url: 'https://example.com/open-lr.pdf',
        cloudinaryId: `cid-${uniq()}`,
        format: 'pdf',
        bytes: 10,
        uploadedBy: cu._id,
      });
      const du = await User.create({ role: 'driver', status: 'active', phone: `+15626${uniq().slice(-6)}` });
      await Driver.create({ user: du._id, name: 'Open Driver', licenseNumber: `PENDING_${du._id}` });
      driverToken = `Bearer ${du.generateAccessToken()}`;
      this.openIndentId = openIndent._id;
    });

    it('lets an unaffiliated driver read documents of an open indent', async function () {
      const res = await request(app)
        .get(`/api/v1/documents/booking/${this.openIndentId}/lr`)
        .set('Authorization', driverToken);
      expect(res.status).to.equal(200);
    });

    it('does not let that driver read documents of an indent awarded to a company', async function () {
      const res = await request(app)
        .get(`/api/v1/documents/booking/${awarded._id}/lr`)
        .set('Authorization', driverToken);
      expect(res.status).to.equal(403);
    });
  });

  it('still lets the awarded company see its own awarded indent', async function () {
    const fetched = await BookingService.getBookingById(String(awarded._id), companyAUser._id, 'supplier');
    expect(String(fetched._id)).to.equal(String(awarded._id));
  });
});
