import { expect } from 'chai';
import sinon from 'sinon';
import MasterData from '../src/models/masterData.model.js';
import { getTruckTypes } from '../src/controllers/booking.controller.js';
import { createBookingSchema } from '../src/validators/booking.validator.js';

const validBody = () => ({
  pickupCity: 'Mumbai',
  pickupLat: 19.076,
  pickupLng: 72.8777,
  pickupAddress: 'Mumbai, Maharashtra',
  dropCity: 'Surat',
  dropLat: 21.1702,
  dropLng: 72.8311,
  dropAddress: 'Surat, Gujarat',
  materialType: 'furniture',
  weight: 18,
  truckType: 'eicher-17ft',
});

describe('createBookingSchema truckType validation', function () {
  it('accepts a valid truckType', function () {
    const result = createBookingSchema.safeParse({
      body: validBody(),
      query: {},
      params: {},
    });

    expect(result.success).to.equal(true);
    expect(result.data.body.truckType).to.equal('eicher-17ft');
  });

  it('rejects a missing truckType', function () {
    const body = validBody();
    delete body.truckType;

    const result = createBookingSchema.safeParse({
      body,
      query: {},
      params: {},
    });

    expect(result.success).to.equal(false);
    const truckTypeIssue = result.error.issues.find(
      (issue) => issue.path.join('.') === 'body.truckType',
    );
    expect(truckTypeIssue).to.exist;
  });

  it('rejects an empty string truckType', function () {
    const result = createBookingSchema.safeParse({
      body: { ...validBody(), truckType: '' },
      query: {},
      params: {},
    });

    expect(result.success).to.equal(false);
    const truckTypeIssue = result.error.issues.find(
      (issue) => issue.path.join('.') === 'body.truckType',
    );
    expect(truckTypeIssue).to.exist;
    expect(truckTypeIssue.message).to.equal('Truck type is required');
  });

  it('rejects a null truckType', function () {
    const result = createBookingSchema.safeParse({
      body: { ...validBody(), truckType: null },
      query: {},
      params: {},
    });

    expect(result.success).to.equal(false);
    const truckTypeIssue = result.error.issues.find(
      (issue) => issue.path.join('.') === 'body.truckType',
    );
    expect(truckTypeIssue).to.exist;
  });
});

describe('GET /bookings/truck-types', function () {
  afterEach(() => sinon.restore());

  it('serves Cloudinary truck images with the framing transform', async function () {
    sinon.stub(MasterData, 'findByCategory').resolves([
      { key: 'tata-ace', imageUrl: 'https://res.cloudinary.com/demo/image/upload/v1/ace.png' },
    ]);
    const body = await new Promise((resolve, reject) => {
      const res = { status: () => res, json: resolve };
      getTruckTypes({}, res, reject);
    });

    expect(body.data[0].imageUrl).to.equal(
      'https://res.cloudinary.com/demo/image/upload/e_trim:10/c_fit,w_720,h_480/c_lpad,w_800,h_600,b_white/v1/ace.png',
    );
  });
});
