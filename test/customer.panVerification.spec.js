import { expect } from 'chai';
import request from 'supertest';
import sinon from 'sinon';
import axios from 'axios';
import { startTestDB, stopTestDB, makeAuthHeaderForRole, app } from './setup.js';
import User from '../src/models/user.model.js';
import Customer from '../src/models/customer.model.js';
import AuditLog from '../src/models/auditLog.model.js';
import CustomerService from '../src/services/customer.service.js';
import PanVerificationService from '../src/services/panVerification.service.js';
import ApiError from '../src/utils/ApiError.js';

const PAN = 'ABCDE1234F';
const GST_WITH_PAN = '27ABCDE1234F1Z5'; // chars 3-12 = ABCDE1234F
const GST_OTHER_PAN = '27XYZPQ5678R1Z5'; // chars 3-12 = XYZPQ5678R
const OTHER_PAN = 'XYZPQ5678R';

let phoneSeq = 0;
const makeCustomer = async ({ gst, companyName = 'Acme Logistics' } = {}) => {
  phoneSeq += 1;
  const user = await User.create({ phone: `+1555${String(7000000 + phoneSeq)}`, role: 'customer', status: 'active' });
  const customer = await Customer.create({ user: user._id, companyName, gst });
  return { user, customer, auth: `Bearer ${user.generateAccessToken()}` };
};

const growSuccess = (pan = PAN, name = 'SAMPLE USER') => ({
  status: 'success',
  environment: 'test',
  data: {
    meta: { status: 'success', message: '', timestamp: new Date().toISOString() },
    result: { panNumber: pan, name },
    statusCode: 200
  },
  request_id: 'req_test'
});

const growHttpError = (status, code) => Object.assign(new Error(`HTTP ${status}`), {
  response: { status, data: { status: 'error', error: { code, message: 'upstream detail' }, request_id: 'req_err' } }
});

const verifyUrl = '/api/v1/customers/my-pan/verify';
const verify = (auth, body = { pan: PAN, consent: true }) =>
  request(app).post(verifyUrl).set('Authorization', auth).send(body);

const reloadCustomer = (id) => Customer.findById(id);

describe('Customer PAN verification (GrowAPI)', function () {
  let axiosPost;
  const savedEnv = {
    key: process.env.GROWAPI_API_KEY,
    url: process.env.GROWAPI_API_URL,
    nodeEnv: process.env.NODE_ENV
  };

  before(async function () {
    await startTestDB();
  });

  after(async function () {
    process.env.GROWAPI_API_KEY = savedEnv.key;
    process.env.GROWAPI_API_URL = savedEnv.url;
    process.env.NODE_ENV = savedEnv.nodeEnv;
    await stopTestDB();
  });

  beforeEach(function () {
    process.env.GROWAPI_API_KEY = 'gro_live_unit_key';
    process.env.GROWAPI_API_URL = 'https://growapi.test';
    axiosPost = sinon.stub(axios, 'post').resolves({ data: growSuccess() });
  });

  afterEach(async function () {
    axiosPost.restore();
    await Promise.all([User.deleteMany({}), Customer.deleteMany({}), AuditLog.deleteMany({})]);
  });

  describe('POST /customers/my-pan/verify', function () {
    it('verifies, stores the PAN and holder name, and calls GrowAPI with the exact body', async function () {
      const { customer, auth } = await makeCustomer({ gst: GST_WITH_PAN });

      const res = await verify(auth, { pan: ' abcde1234f ', consent: true }).expect(200);

      expect(res.body.data.pan).to.equal(PAN);
      expect(res.body.data.panVerified).to.equal(true);
      expect(res.body.data.panHolderName).to.equal('S***** U***');

      expect(axiosPost.calledOnce).to.equal(true);
      const [url, body, config] = axiosPost.firstCall.args;
      expect(url).to.equal('https://growapi.test/v1/pan');
      expect(Object.keys(body).sort()).to.deep.equal(['pan_number', 'reference_id']);
      expect(body.pan_number).to.equal(PAN);
      expect(body.reference_id).to.match(/^pan-[0-9a-f]{24}-[0-9a-f]{16}-\d{8}$/);
      expect(body.reference_id).to.not.include(PAN);
      expect(config.headers.Authorization).to.equal('Bearer gro_live_unit_key');
      expect(config.timeout).to.equal(30000);

      const fresh = await reloadCustomer(customer._id);
      expect(fresh.pan).to.equal(PAN);
      expect(fresh.panVerification.pan).to.equal(PAN);
      expect(fresh.panVerification.holderName).to.equal('SAMPLE USER');
      expect(fresh.panVerification.verifiedAt).to.be.instanceOf(Date);
      expect(fresh.panVerification.consentAt).to.be.instanceOf(Date);
    });

    it('writes an audit entry without the PAN or the holder name', async function () {
      const { customer, auth } = await makeCustomer();
      await verify(auth).expect(200);

      const entry = await AuditLog.findOne({ action: 'VERIFY_CUSTOMER_PAN', entityId: customer._id });
      expect(entry).to.exist;
      const json = JSON.stringify(entry.toObject());
      expect(json).to.not.include(PAN);
      expect(json).to.not.include('SAMPLE');
    });

    it('verifies a customer with no GSTIN on file', async function () {
      const { auth } = await makeCustomer();
      await verify(auth).expect(200);
    });

    it('returns 422 and stores nothing when the name is empty', async function () {
      axiosPost.resolves({ data: growSuccess(PAN, '   ') });
      const { customer, auth } = await makeCustomer({ gst: GST_WITH_PAN });

      await verify(auth).expect(422);

      expect((await reloadCustomer(customer._id)).panVerification?.pan).to.be.undefined;
    });

    it('returns 422 when the returned PAN differs from the submitted one', async function () {
      axiosPost.resolves({ data: growSuccess(OTHER_PAN) });
      const { auth } = await makeCustomer();
      await verify(auth).expect(422);
    });

    it('returns 422 when the body status is not success even with HTTP 200', async function () {
      axiosPost.resolves({ data: { ...growSuccess(), status: 'error' } });
      const { auth } = await makeCustomer();
      await verify(auth).expect(422);
    });

    it('returns 422 when meta.status is not success', async function () {
      const body = growSuccess();
      body.data.meta.status = 'failed';
      axiosPost.resolves({ data: body });
      const { auth } = await makeCustomer();
      await verify(auth).expect(422);
    });

    it('maps GrowAPI 404 and 400 to 422', async function () {
      const { auth } = await makeCustomer();
      axiosPost.rejects(growHttpError(404, 'not_found'));
      await verify(auth).expect(422);
      axiosPost.rejects(growHttpError(400, 'invalid_request'));
      await verify(auth).expect(422);
    });

    it('maps GrowAPI 429 to 429', async function () {
      const { auth } = await makeCustomer();
      axiosPost.rejects(growHttpError(429, 'rate_limited'));
      await verify(auth).expect(429);
    });

    it('never passes GrowAPI 401, 402, 502 or a timeout through: all become 503', async function () {
      const { customer, auth } = await makeCustomer();
      const failures = [
        growHttpError(401, 'unauthorized'),
        growHttpError(402, 'insufficient_credits'),
        growHttpError(502, 'provider_unavailable'),
        Object.assign(new Error('timeout of 30000ms exceeded'), { code: 'ECONNABORTED' })
      ];
      for (const failure of failures) {
        axiosPost.rejects(failure);
        const res = await verify(auth).expect(503);
        expect(res.body.message).to.not.match(/unauthorized|insufficient|upstream detail/i);
      }
      expect((await reloadCustomer(customer._id)).panVerification?.pan).to.be.undefined;
    });

    it('returns 503 without calling GrowAPI when no key is configured', async function () {
      delete process.env.GROWAPI_API_KEY;
      const { auth } = await makeCustomer();
      await verify(auth).expect(503);
      expect(axiosPost.called).to.equal(false);
    });

    it('returns 409 for a customer that already has a verified PAN, without calling GrowAPI', async function () {
      const { auth } = await makeCustomer({ gst: GST_WITH_PAN });
      await verify(auth).expect(200);
      axiosPost.resetHistory();

      await verify(auth).expect(409);
      expect(axiosPost.called).to.equal(false);
    });

    it('returns 409 when another customer already verified the same PAN, without calling GrowAPI', async function () {
      const first = await makeCustomer();
      const second = await makeCustomer();
      await verify(first.auth).expect(200);
      axiosPost.resetHistory();

      await verify(second.auth).expect(409);
      expect(axiosPost.called).to.equal(false);
    });

    it('lets two customers race for the same PAN: exactly one wins (unique index)', async function () {
      const first = await makeCustomer();
      const second = await makeCustomer();

      const results = await Promise.all([verify(first.auth), verify(second.auth)]);
      expect(results.map((r) => r.status).sort()).to.deep.equal([200, 409]);
      expect(await Customer.countDocuments({ 'panVerification.pan': PAN })).to.equal(1);
    });

    it('lets one customer double-submit: the second request gets 409 and the record is written once', async function () {
      const { customer, auth } = await makeCustomer();

      const results = await Promise.all([verify(auth), verify(auth)]);
      expect(results.map((r) => r.status).sort()).to.deep.equal([200, 409]);
      expect((await reloadCustomer(customer._id)).panVerification.pan).to.equal(PAN);
    });

    it('returns 400 when the PAN differs from the PAN inside the stored GSTIN, before the paid call', async function () {
      const { auth } = await makeCustomer({ gst: GST_OTHER_PAN });
      await verify(auth, { pan: PAN, consent: true }).expect(400);
      expect(axiosPost.called).to.equal(false);
    });

    it('returns 409 and keeps the PAN unverified when the GSTIN changes during the paid call', async function () {
      const { customer, auth } = await makeCustomer({ gst: GST_WITH_PAN });
      axiosPost.callsFake(async () => {
        await Customer.updateOne({ _id: customer._id }, { $set: { gst: GST_OTHER_PAN, pan: OTHER_PAN } });
        return { data: growSuccess() };
      });

      await verify(auth).expect(409);

      const fresh = await reloadCustomer(customer._id);
      expect(fresh.panVerification?.pan).to.be.undefined;
      expect(fresh.gst).to.equal(GST_OTHER_PAN);
    });

    it('keeps the verification when the customer is saved later (pre-save hook)', async function () {
      const { customer, auth } = await makeCustomer({ gst: GST_WITH_PAN });
      await verify(auth).expect(200);

      const doc = await reloadCustomer(customer._id);
      doc.companyName = 'Renamed Logistics';
      await doc.save();

      const fresh = await reloadCustomer(customer._id);
      expect(fresh.panVerification.pan).to.equal(PAN);
    });

    it('returns 400 without using up attempts when the body is invalid', async function () {
      const { auth } = await makeCustomer();
      const invalid = [
        { pan: 'ABCDE12', consent: true },
        { pan: PAN, consent: false },
        { pan: PAN, consent: 'true' },
        { pan: PAN },
        { consent: true }
      ];
      for (const body of invalid) {
        await verify(auth, body).expect(400);
      }
      expect(axiosPost.called).to.equal(false);
    });

    it('returns 401 without a token and 403 for a staff token', async function () {
      await request(app).post(verifyUrl).send({ pan: PAN, consent: true }).expect(401);
      const staffAuth = await makeAuthHeaderForRole('staff');
      await verify(staffAuth).expect(403);
    });

    it('allows 5 attempts per user per day, then returns 429', async function () {
      const { auth } = await makeCustomer({ gst: GST_OTHER_PAN });
      // Mismatching GSTIN: each valid attempt is counted and rejected before the paid call.
      for (let i = 0; i < 5; i += 1) {
        await verify(auth).expect(400);
      }
      await verify(auth).expect(429);
    });

    it('shows the verified state and masked holder name on GET /customers/my-profile, never the raw name', async function () {
      const { auth } = await makeCustomer({ gst: GST_WITH_PAN });
      await verify(auth).expect(200);

      const res = await request(app).get('/api/v1/customers/my-profile').set('Authorization', auth).expect(200);
      expect(res.body.data.panVerified).to.equal(true);
      expect(res.body.data.panHolderName).to.equal('S***** U***');
      expect(JSON.stringify(res.body)).to.not.include('SAMPLE USER');
    });
  });

  describe('Customer model', function () {
    it('has a unique partial index on panVerification.pan', async function () {
      await Customer.init();
      const idx = (await Customer.collection.indexes()).find((i) => i.name === 'panVerification.pan_1');
      expect(idx, 'panVerification.pan_1 index missing').to.exist;
      expect(idx.unique).to.equal(true);
      expect(idx.partialFilterExpression).to.exist;
    });

    it('still derives the PAN from the GSTIN when a customer is created', async function () {
      const { customer } = await makeCustomer({ gst: GST_WITH_PAN });
      expect(customer.pan).to.equal(PAN);
    });
  });

  describe('PanVerificationService', function () {
    it('refuses a test key in production without calling GrowAPI', async function () {
      process.env.NODE_ENV = 'production';
      process.env.GROWAPI_API_KEY = 'gro_test_abc';
      let err = null;
      try {
        await PanVerificationService.verifyPan(PAN, { customerId: '64a1f2b8e8f4b2d05cfae999' });
      } catch (e) {
        err = e;
      }
      expect(err).to.be.an.instanceOf(ApiError);
      expect(err.statusCode).to.equal(503);
      expect(axiosPost.called).to.equal(false);
    });
  });

  describe('staff PAN and GSTIN edits on a verified customer', function () {
    const verifiedCustomer = async () => {
      const made = await makeCustomer({ gst: GST_WITH_PAN });
      await verify(made.auth).expect(200);
      axiosPost.resetHistory();
      return made;
    };

    it('clears the verification when staff change the PAN', async function () {
      const { customer, user } = await verifiedCustomer();
      await CustomerService.updateCustomer(customer._id, { pan: OTHER_PAN }, user._id);
      const fresh = await reloadCustomer(customer._id);
      expect(fresh.pan).to.equal(OTHER_PAN);
      expect(fresh.panVerification?.pan).to.be.undefined;
    });

    it('keeps the verification when staff resend the same PAN', async function () {
      const { customer, user } = await verifiedCustomer();
      await CustomerService.updateCustomer(customer._id, { pan: PAN }, user._id);
      expect((await reloadCustomer(customer._id)).panVerification.pan).to.equal(PAN);
    });

    it('keeps the verification on an unrelated update', async function () {
      const { customer, user } = await verifiedCustomer();
      await CustomerService.updateCustomer(customer._id, { companyName: 'Other Name' }, user._id);
      expect((await reloadCustomer(customer._id)).panVerification.pan).to.equal(PAN);
    });

    it('lets staff blank a PAN that the GSTIN contains: it stays blank and the verification is cleared', async function () {
      const { customer, user } = await verifiedCustomer();
      await CustomerService.updateCustomer(customer._id, { pan: '' }, user._id);
      const fresh = await reloadCustomer(customer._id);
      expect(fresh.pan).to.equal('');
      expect(fresh.panVerification?.pan).to.be.undefined;
    });

    it('derives the PAN from the GSTIN on create even when a blank PAN is sent', async function () {
      const user = await User.create({ phone: '9000000999', role: 'customer' });
      const customer = await Customer.create({ user: user._id, companyName: 'Blank Co', gst: GST_WITH_PAN, pan: '' });
      expect(customer.pan).to.equal(GST_WITH_PAN.substring(2, 12));
    });

    it('keeps a blanked PAN blank on a later unrelated save', async function () {
      const { customer, user } = await verifiedCustomer();
      await CustomerService.updateCustomer(customer._id, { pan: '' }, user._id);
      await CustomerService.updateCustomer(customer._id, { companyName: 'Renamed Co' }, user._id);
      expect((await reloadCustomer(customer._id)).pan).to.equal('');
    });

    it('rejects a GSTIN whose PAN differs from the verified PAN', async function () {
      const { customer, user } = await verifiedCustomer();
      let err = null;
      try {
        await CustomerService.updateCustomer(customer._id, { gstNumber: GST_OTHER_PAN }, user._id);
      } catch (e) {
        err = e;
      }
      expect(err).to.be.an.instanceOf(ApiError);
      expect(err.statusCode).to.equal(400);
      expect((await reloadCustomer(customer._id)).gst).to.equal(GST_WITH_PAN);
    });

    it('rejects a my-gst change that mismatches the verified PAN, through the route', async function () {
      const { auth } = await verifiedCustomer();
      const res = await request(app)
        .patch('/api/v1/customers/my-gst')
        .set('Authorization', auth)
        .send({ gstNumber: GST_OTHER_PAN })
        .expect(400);
      expect(res.body.message).to.be.a('string');
    });

    it('accepts a PAN and GSTIN change in one staff request, which clears the old verification', async function () {
      const { customer, user } = await verifiedCustomer();
      await CustomerService.updateCustomer(
        customer._id,
        { pan: OTHER_PAN, gstNumber: GST_OTHER_PAN },
        user._id
      );
      const fresh = await reloadCustomer(customer._id);
      expect(fresh.gst).to.equal(GST_OTHER_PAN);
      expect(fresh.pan).to.equal(OTHER_PAN);
      expect(fresh.panVerification?.pan).to.be.undefined;
    });

    it('returns 409 for a my-gst save that races a verification it did not see', async function () {
      const { customer, user } = await makeCustomer({ gst: GST_OTHER_PAN });
      const originalFindOne = Customer.findOne;
      // The save loads the customer before the verification lands, then tries to save.
      const findOneStub = sinon.stub(Customer, 'findOne').callsFake(async (...args) => {
        const doc = await originalFindOne.apply(Customer, args);
        await Customer.collection.updateOne(
          { _id: customer._id },
          { $set: { pan: PAN, panVerification: { pan: PAN, holderName: 'SAMPLE USER', verifiedAt: new Date() } } }
        );
        return doc;
      });

      let err = null;
      try {
        await CustomerService.updateCustomer(customer._id, { gstNumber: GST_WITH_PAN }, user._id);
      } catch (e) {
        err = e;
      } finally {
        findOneStub.restore();
      }

      expect(err).to.be.an.instanceOf(ApiError);
      expect(err.statusCode).to.equal(409);
      const fresh = await reloadCustomer(customer._id);
      expect(fresh.panVerification.pan).to.equal(PAN);
      expect(fresh.gst).to.equal(GST_OTHER_PAN);
    });
  });
});
