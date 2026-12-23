import { expect } from 'chai';
import sinon from 'sinon';
import axios from 'axios';

const ID = '64b000000000000000000001';

const makeBooking = (over = {}) => ({
  _id: ID,
  driver: { name: 'Ravi', user: { phone: '9876543210' } },
  vehicle: { vehicleNumber: 'MH12AB1234' },
  lrDetails: { lrNumber: 'LR-1' },
  ewayBillNo: '123456789012',
  pickup: { location: { coordinates: [72.8, 19.0] }, address: 'Dock 1', city: 'Mumbai' },
  drop: { location: { coordinates: [73.8, 18.5] }, address: 'Gate 2', city: 'Pune' },
  loadDate: new Date('2026-12-01T00:00:00Z'),
  ...over
});

const httpError = (data, status = 422) =>
  Object.assign(new Error(`Request failed with status code ${status}`), { response: { status, data } });

describe('freighttiger.service addTrip', () => {
  let addTrip;
  let post;
  let previousToken;

  before(async () => {
    previousToken = process.env.FREIGHTTIGER_API_TOKEN;
    process.env.FREIGHTTIGER_API_TOKEN = 'test-token';
    // query string forces a fresh module instance that reads the token set above
    ({ addTrip } = await import('../src/services/freighttiger.service.js?addTripSpec'));
  });

  after(() => {
    if (previousToken === undefined) delete process.env.FREIGHTTIGER_API_TOKEN;
    else process.env.FREIGHTTIGER_API_TOKEN = previousToken;
  });

  beforeEach(() => {
    post = sinon.stub(axios, 'post').resolves({
      data: { status: true, result: { id: 7, feed_unique_id: ID, shareUrl: 'https://s/7' } }
    });
  });

  afterEach(() => sinon.restore());

  const sentPayload = async (over) => {
    await addTrip(makeBooking(over));
    return post.firstCall.args[1];
  };

  const rejection = async () => {
    try {
      await addTrip(makeBooking());
    } catch (err) {
      return err;
    }
    throw new Error('expected addTrip to reject');
  };

  for (const phone of ['919876543210', '+91 98765-43210', '9876543210']) {
    it(`sends a 10 digit driver number for "${phone}"`, async () => {
      const payload = await sentPayload({ driver: { name: 'Ravi', user: { phone } } });
      expect(payload.driverNumbers).to.deep.equal(['9876543210']);
    });
  }

  it('sends no driver numbers without a phone', async () => {
    const payload = await sentPayload({ driver: { name: 'Ravi' } });
    expect(payload.driverNumbers).to.deep.equal([]);
  });

  it('normalises vehicle.vehicleNumber', async () => {
    const payload = await sentPayload({
      vehicle: { vehicleNumber: 'mh 12-ab 1234', registrationNumber: 'IGNORED' }
    });
    expect(payload.vehicleNumber).to.equal('MH12AB1234');
  });

  it('sends the LR number and the booking eway bill number', async () => {
    const payload = await sentPayload();
    expect(payload.lrnumber).to.equal('LR-1');
    expect(payload.customValues).to.deep.equal({ ewayBillNo: '123456789012' });
  });

  it('omits lrnumber and customValues when absent', async () => {
    const payload = await sentPayload({ lrDetails: undefined, ewayBillNo: undefined });
    expect(payload).to.not.have.property('lrnumber');
    expect(payload).to.not.have.property('customValues');
  });

  it('falls back between address, city and area', async () => {
    const payload = await sentPayload({
      pickup: { location: { coordinates: [72.8, 19.0] }, city: 'Mumbai' },
      drop: { location: { coordinates: [73.8, 18.5] }, address: 'Gate 2' }
    });
    expect(payload.loading).to.include({ address: 'Mumbai', area: 'Mumbai' });
    expect(payload.unloading).to.include({ address: 'Gate 2', area: 'Gate 2' });
  });

  it('does not send primary_attributes', async () => {
    expect(await sentPayload()).to.not.have.property('primary_attributes');
  });

  const duplicate = (data) =>
    httpError({ status: false, message: ['Duplicate Trip created for vehicle'], data });

  it('treats a duplicate of this booking as success', async () => {
    post.rejects(duplicate([
      { feed_unique_id: 'other', trip_id: 1, id: 1, shareUrl: 'https://s/1' },
      { feed_unique_id: ID, trip_id: 42, id: 9, shareUrl: 'https://s/42' }
    ]));
    expect(await addTrip(makeBooking())).to.deep.equal({ tripId: 42, feedUniqueId: ID, shareUrl: 'https://s/42' });
  });

  it('falls back to id when the duplicate has no trip_id', async () => {
    post.rejects(duplicate([{ feed_unique_id: ID, id: 9, shareUrl: 'https://s/9' }]));
    expect((await addTrip(makeBooking())).tripId).to.equal(9);
  });

  it('rejects a duplicate belonging to another booking with a readable message', async () => {
    post.rejects(duplicate([{ feed_unique_id: 'other', trip_id: 1 }]));
    const err = await rejection();
    expect(err.statusCode).to.equal(502);
    expect(err.message).to.equal('FreightTiger API error: Duplicate Trip created for vehicle');
  });

  it('joins array messages from a status:false response', async () => {
    post.resolves({ data: { status: false, message: ['Bad vehicle', 'Bad driver'] } });
    const err = await rejection();
    expect(err.statusCode).to.equal(422);
    expect(err.message).to.equal('FreightTiger AddTrip failed: Bad vehicle; Bad driver');
  });

  it('keeps object messages readable and falls back to the axios message', async () => {
    post.rejects(httpError({ message: [{ field: 'lat' }] }, 400));
    expect((await rejection()).message).to.equal('FreightTiger API error: {"field":"lat"}');
    post.rejects(new Error('timeout of 10000ms exceeded'));
    expect((await rejection()).message).to.equal('FreightTiger API error: timeout of 10000ms exceeded');
  });
});
