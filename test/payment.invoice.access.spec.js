import { expect } from 'chai';
import request from 'supertest';
import sinon from 'sinon';
import mongoose from 'mongoose';
import { startTestDB, stopTestDB, app } from './setup.js';
import User from '../src/models/user.model.js';
import Customer from '../src/models/customer.model.js';
import Payment from '../src/models/payment.model.js';
import Staff from '../src/models/staff.model.js';
import Permission from '../src/models/permission.model.js';
import PDFService from '../src/services/pdf.service.js';

const uniq = () => `${Date.now()}${Math.floor(Math.random() * 100000)}`;

const makeUser = async (role, prefix) => {
  const user = await User.create({ role, status: 'active', phone: `+${prefix}${uniq().slice(-9)}` });
  return { user, auth: `Bearer ${user.generateAccessToken()}` };
};

const makeCustomer = async (user, companyName) =>
  Customer.create({ user: user._id, companyName });

const makePayment = async (customerId) =>
  Payment.create({
    booking: new mongoose.Types.ObjectId(),
    customer: customerId,
    amount: 1000,
    paymentMethod: 'cash',
    gateway: 'manual',
    status: 'success',
  });

describe('GET /api/v1/payments/:id/invoice - access control', function () {
  let pdfStub;

  before(async function () {
    await startTestDB();
  });

  after(async function () {
    await stopTestDB();
  });

  beforeEach(function () {
    pdfStub = sinon.stub(PDFService, 'generateInvoice').resolves(Buffer.from('%PDF-1.4 test'));
  });

  afterEach(async function () {
    pdfStub.restore();
    await Promise.all([
      User.deleteMany({}),
      Customer.deleteMany({}),
      Payment.deleteMany({}),
      Staff.deleteMany({}),
      Permission.deleteMany({}),
    ]);
  });

  it('rejects an unauthenticated request with 401', async function () {
    const owner = await makeUser('customer', '1570');
    const customer = await makeCustomer(owner.user, 'Owner Co');
    const payment = await makePayment(customer._id);

    const res = await request(app).get(`/api/v1/payments/${payment._id}/invoice`);

    expect(res.status).to.equal(401);
    expect(pdfStub.called).to.equal(false);
  });

  it('allows the customer who owns the payment (200)', async function () {
    const owner = await makeUser('customer', '1571');
    const customer = await makeCustomer(owner.user, 'Owner Co');
    const payment = await makePayment(customer._id);

    const res = await request(app)
      .get(`/api/v1/payments/${payment._id}/invoice`)
      .set('Authorization', owner.auth);

    expect(res.status).to.equal(200);
    expect(res.headers['content-type']).to.match(/application\/pdf/);
  });

  it('forbids a different customer (403)', async function () {
    const owner = await makeUser('customer', '1572');
    const customer = await makeCustomer(owner.user, 'Owner Co');
    const other = await makeUser('customer', '1573');
    await makeCustomer(other.user, 'Other Co');
    const payment = await makePayment(customer._id);

    const res = await request(app)
      .get(`/api/v1/payments/${payment._id}/invoice`)
      .set('Authorization', other.auth);

    expect(res.status).to.equal(403);
    expect(pdfStub.called).to.equal(false);
  });

  it('allows super-admin (200)', async function () {
    const owner = await makeUser('customer', '1574');
    const customer = await makeCustomer(owner.user, 'Owner Co');
    const payment = await makePayment(customer._id);
    const admin = await makeUser('super-admin', '1575');

    const res = await request(app)
      .get(`/api/v1/payments/${payment._id}/invoice`)
      .set('Authorization', admin.auth);

    expect(res.status).to.equal(200);
  });

  it('allows staff holding payment.read (200)', async function () {
    const owner = await makeUser('customer', '1576');
    const customer = await makeCustomer(owner.user, 'Owner Co');
    const payment = await makePayment(customer._id);
    const staff = await makeUser('staff', '1577');
    const perm = await Permission.create({ key: 'payment.read', name: 'payment.read', resource: 'payment', action: 'read', isActive: true });
    await Staff.create({ user: staff.user._id, name: 'Reader Staff', permissions: [perm._id] });

    const res = await request(app)
      .get(`/api/v1/payments/${payment._id}/invoice`)
      .set('Authorization', staff.auth);

    expect(res.status).to.equal(200);
  });

  it('forbids staff without payment.read (403)', async function () {
    const owner = await makeUser('customer', '1578');
    const customer = await makeCustomer(owner.user, 'Owner Co');
    const payment = await makePayment(customer._id);
    const staff = await makeUser('staff', '1579');
    await Staff.create({ user: staff.user._id, name: 'No Perm Staff', permissions: [] });

    const res = await request(app)
      .get(`/api/v1/payments/${payment._id}/invoice`)
      .set('Authorization', staff.auth);

    expect(res.status).to.equal(403);
  });

  it('forbids a driver (403)', async function () {
    const owner = await makeUser('customer', '1580');
    const customer = await makeCustomer(owner.user, 'Owner Co');
    const payment = await makePayment(customer._id);
    const driver = await makeUser('driver', '1581');

    const res = await request(app)
      .get(`/api/v1/payments/${payment._id}/invoice`)
      .set('Authorization', driver.auth);

    expect(res.status).to.equal(403);
  });
});
