import { expect } from 'chai';
import sinon from 'sinon';
import axios from 'axios';
import mongoose from 'mongoose';
import { startTestDB, stopTestDB } from './setup.js';
import Booking from '../src/models/booking.model.js';
import Tracking from '../src/models/tracking.model.js';
import logger from '../src/utils/logger.js';
import { closeTrip, cancelTrip, getTrips } from '../src/services/freighttiger.service.js';

const httpError = (status, data) =>
  Object.assign(new Error(`Request failed with status code ${status}`), { response: { status, data } });

const rejection = async (promise) => {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error('expected a rejection');
};

let previousToken;
const useToken = () => {
  previousToken = process.env.FREIGHTTIGER_API_TOKEN;
  process.env.FREIGHTTIGER_API_TOKEN = 'test-token';
};
const restoreToken = () => {
  process.env.FREIGHTTIGER_API_TOKEN = previousToken ?? '';
};

describe('freighttiger.service close, cancel and get trips', () => {
  beforeEach(useToken);
  afterEach(() => {
    sinon.restore();
    restoreToken();
  });

  it('closes a trip with the delivery time in UTC', async () => {
    const post = sinon.stub(axios, 'post').resolves({ data: { status: true } });

    await closeTrip('abc', new Date('2026-12-20T18:30:45.123+05:30'));

    const [url, body, config] = post.firstCall.args;
    expect(url).to.contain('/saas/trip/close?token=test-token');
    expect(body).to.include({ feed_unique_id: 'abc', close_date_time: '2026-12-20 13:00:45' });
    expect(body.comment).to.be.a('string').and.not.equal('');
    expect(config.timeout).to.equal(10000);
  });

  it('cancels a trip by feed unique id', async () => {
    const post = sinon.stub(axios, 'post').resolves({ data: { status: true } });

    await cancelTrip('abc');

    const [url, body, config] = post.firstCall.args;
    expect(url).to.contain('/saas/trip/feedUniqueId/abc/cancel?token=');
    expect(body.comment).to.be.a('string').and.not.equal('');
    expect(config.timeout).to.equal(10000);
  });

  it('rejects when FreightTiger refuses or errors', async () => {
    const post = sinon.stub(axios, 'post').resolves({ data: { status: false, message: ['nope'] } });
    expect((await rejection(cancelTrip('abc'))).message).to.contain('nope');

    post.rejects(httpError(500, { message: 'down' }));
    expect((await rejection(closeTrip('abc', new Date()))).message).to.contain('down');
  });

  it('rejects a 200 whose body is not a JSON object', async () => {
    const post = sinon.stub(axios, 'post');
    for (const data of ['<html>Login</html>', '', null, undefined, [], 7]) {
      post.resolves({ data });
      expect((await rejection(closeTrip('abc', new Date()))).message, String(data)).to.contain('FreightTiger');
    }
    post.resolves({ data: { success: false } });
    await rejection(cancelTrip('abc'));
  });

  it('rejects a 422 that is not "not found"', async () => {
    sinon.stub(axios, 'get').rejects(httpError(422, { success: false, message: ['Invalid trip_id', { field: 'size' }] }));

    const err = await rejection(getTrips({ tripIds: [1] }));

    expect(err.statusCode).to.equal(502);
    expect(err.message).to.contain('Invalid trip_id; {"field":"size"}');
  });

  it('treats the 422 "no trips" reply as an empty list, with a timeout', async () => {
    const get = sinon.stub(axios, 'get').rejects(
      httpError(422, { success: false, message: ['Trip Details not found for any params supplied'] })
    );

    expect(await getTrips({ tripIds: [1] })).to.deep.equal([]);
    expect(get.firstCall.args[1].timeout).to.equal(10000);
  });

  it('still rejects other get-trips errors', async () => {
    sinon.stub(axios, 'get').rejects(httpError(401, 'UnAuthorized'));
    expect((await rejection(getTrips({ tripIds: [1] }))).statusCode).to.equal(502);
  });
});

const DELIVERED_AT = new Date('2026-12-20T10:15:00.000Z');
const ftTrip = (tripId, over = {}) => ({
  trip_id: tripId,
  last_known_location: { point: { latitude: 18.9, longitude: 73.1 }, address: 'Panvel' },
  destinations: [{ eta: '2026-12-27 09:49:12' }],
  ...over
});

describe('FreightTigerSyncJob', () => {
  let Job;
  let get;
  let post;
  let emit;
  let namespace;
  let sequence = 0;

  const makeBooking = async ({ ft = {}, ...over } = {}) => {
    sequence += 1;
    const _id = new mongoose.Types.ObjectId();
    return Booking.create({
      _id,
      bookingId: `BKSYNC${sequence}`,
      customer: new mongoose.Types.ObjectId(),
      driver: new mongoose.Types.ObjectId(),
      pickup: { city: 'CityA', location: { type: 'Point', coordinates: [72.8, 19.0] } },
      drop: { city: 'CityB', location: { type: 'Point', coordinates: [73.8, 18.5] } },
      estimatedDistance: { value: 1 },
      materialType: 'FMCG', weight: { value: 1, unit: 'tons' }, truckTypeNeeded: '17ft', bodyType: 'open',
      advanceRequired: 0, loadDate: new Date(), loadTime: '10:00', status: 'in-transit',
      ftIntegration: { tripId: sequence, feedUniqueId: _id.toString(), ...ft },
      ...over
    });
  };

  const reload = (booking) => Booking.findById(booking._id).lean();
  const respondWith = (...trips) => get.resolves({ data: { success: true, data: { trips } } });

  before(async () => {
    ({ default: Job } = await import('../src/jobs/freighttigerSync.job.js'));
    await startTestDB();
  });

  after(stopTestDB);

  beforeEach(async () => {
    useToken();
    await Booking.deleteMany({});
    await Tracking.deleteMany({});
    get = sinon.stub(axios, 'get').resolves({ data: { success: true, data: { trips: [] } } });
    post = sinon.stub(axios, 'post').resolves({ data: { status: true } });
    emit = sinon.spy();
    namespace = { to: sinon.stub().returns({ emit }) };
  });

  afterEach(() => {
    sinon.restore();
    restoreToken();
  });

  for (const status of ['delivered', 'pod-received', 'closed']) {
    it(`closes the trip once for a ${status} booking, using the delivery time`, async () => {
      const booking = await makeBooking({
        status,
        statusHistory: [{ status: 'delivered', timestamp: DELIVERED_AT }, { status, timestamp: new Date() }]
      });

      await Job.sync(namespace);
      await Job.sync(namespace);

      expect(post.calledOnce).to.equal(true);
      expect(post.firstCall.args[1]).to.include({
        feed_unique_id: booking._id.toString(),
        close_date_time: '2026-12-20 10:15:00'
      });
      expect((await reload(booking)).ftIntegration.closedAt).to.be.instanceOf(Date);
      expect(get.called).to.equal(false);
    });
  }

  it('falls back to the POD delivery time when there is no delivered history entry', async () => {
    await makeBooking({ status: 'pod-received', podDetails: { deliveredAt: DELIVERED_AT } });

    await Job.sync(namespace);

    expect(post.firstCall.args[1].close_date_time).to.equal('2026-12-20 10:15:00');
  });

  it('cancels the trip of a cancelled, soft-deleted booking', async () => {
    const booking = await makeBooking({ status: 'cancelled', isDeleted: true });

    await Job.sync(namespace);

    expect(post.firstCall.args[0]).to.contain(`/feedUniqueId/${booking._id}/cancel`);
    expect((await reload(booking)).ftIntegration.closedAt).to.be.instanceOf(Date);
  });

  it('retries a failed close on the next run without blocking other bookings', async () => {
    const first = await makeBooking({ status: 'delivered' });
    const second = await makeBooking({ status: 'delivered' });
    post.onFirstCall().rejects(httpError(500, { message: 'down' }));

    await Job.sync(namespace);
    const closed = [await reload(first), await reload(second)].filter((b) => b.ftIntegration.closedAt);
    expect(closed).to.have.length(1);

    await Job.sync(namespace);
    expect(post.callCount).to.equal(3);
    expect((await reload(first)).ftIntegration.closedAt).to.be.instanceOf(Date);
    expect((await reload(second)).ftIntegration.closedAt).to.be.instanceOf(Date);
  });

  it('stores a new position and the UTC ETA, and emits it', async () => {
    const booking = await makeBooking();
    respondWith(ftTrip(booking.ftIntegration.tripId));

    await Job.sync(namespace);

    const saved = await reload(booking);
    expect(saved.lastKnownLocation.coordinates).to.deep.equal([73.1, 18.9]);
    expect(saved.lastLocationUpdate).to.be.instanceOf(Date);
    expect(saved.ftIntegration.lastPosition).to.deep.equal([73.1, 18.9]);
    expect(saved.ftIntegration.eta.toISOString()).to.equal('2026-12-27T09:49:12.000Z');

    const rows = await Tracking.find({ booking: booking._id }).lean();
    expect(rows).to.have.length(1);
    expect(rows[0].source).to.equal('device');
    expect(rows[0].location.coordinates).to.deep.equal([73.1, 18.9]);

    expect(namespace.to.calledOnceWithExactly(`booking:${booking._id}`)).to.equal(true);
    const [event, payload] = emit.firstCall.args;
    expect(event).to.equal('location:updated');
    expect(payload.bookingId).to.equal(booking._id.toString());
    expect(payload.location).to.deep.equal({ latitude: 18.9, longitude: 73.1 });
    expect(payload.timestamp).to.be.instanceOf(Date);
  });

  it('leaves a newer driver-app position alone when the FT position has not changed', async () => {
    const booking = await makeBooking({
      ft: { lastPosition: [73.1, 18.9] },
      lastKnownLocation: { type: 'Point', coordinates: [73.5, 18.6] }
    });
    respondWith(ftTrip(booking.ftIntegration.tripId));

    await Job.sync(namespace);

    const saved = await reload(booking);
    expect(saved.lastKnownLocation.coordinates).to.deep.equal([73.5, 18.6]);
    expect(saved.ftIntegration.eta).to.be.instanceOf(Date);
    expect(await Tracking.countDocuments()).to.equal(0);
    expect(emit.called).to.equal(false);
  });

  it('writes no tracking row when the booking has no driver', async () => {
    const booking = await makeBooking({ driver: null });
    respondWith(ftTrip(booking.ftIntegration.tripId));

    await Job.sync(namespace);

    expect((await reload(booking)).lastKnownLocation.coordinates).to.deep.equal([73.1, 18.9]);
    expect(await Tracking.countDocuments()).to.equal(0);
    expect(emit.calledOnce).to.equal(true);
  });

  it('ignores a trip with no location or ETA, and an unusable point', async () => {
    const booking = await makeBooking();
    const other = await makeBooking();
    respondWith(
      ftTrip(booking.ftIntegration.tripId, { last_known_location: null, destinations: [{ eta: null }] }),
      ftTrip(other.ftIntegration.tripId, {
        last_known_location: { point: { latitude: null, longitude: 500 } },
        destinations: [{ eta: 'soon' }]
      })
    );

    await Job.sync(namespace);

    for (const saved of [await reload(booking), await reload(other)]) {
      expect(saved.lastLocationUpdate).to.equal(undefined);
      expect(saved.ftIntegration.eta).to.equal(undefined);
    }
    expect(emit.called).to.equal(false);
  });

  it('polls by trip id in batches of 100, and a failed batch does not stop the next', async () => {
    const bookings = await Promise.all(Array.from({ length: 101 }, () => makeBooking()));
    get.onFirstCall().rejects(httpError(500, { message: 'down' }));

    await Job.sync(namespace);

    expect(get.callCount).to.equal(2);
    const sizes = get.getCalls().map((call) => call.args[1].params.trip_id.split(',').length);
    expect(sizes).to.deep.equal([100, 1]);
    expect(bookings).to.have.length(101);
  });

  it('copes with the "no trips" 422', async () => {
    const error = sinon.spy(logger, 'error');
    await makeBooking();
    get.rejects(httpError(422, { success: false, message: ['Trip Details not found for any params supplied'] }));

    await Job.sync(namespace);

    expect(error.called).to.equal(false);
    expect(emit.called).to.equal(false);
  });

  const appReport = (booking, minutesAgo) => Tracking.create({
    booking: booking._id,
    driver: booking.driver,
    location: { type: 'Point', coordinates: [73.5, 18.6] },
    ts: new Date(Date.now() - minutesAgo * 60000)
  });

  it('keeps a fresh driver-app position, still updating the ETA, and never applies that FT point later', async () => {
    const booking = await makeBooking({ lastKnownLocation: { type: 'Point', coordinates: [73.5, 18.6] } });
    const row = await appReport(booking, 9);
    respondWith(ftTrip(booking.ftIntegration.tripId));

    await Job.sync(namespace);
    await Tracking.updateOne({ _id: row._id }, { $set: { ts: new Date(Date.now() - 3600000) } });
    await Job.sync(namespace);

    const saved = await reload(booking);
    expect(saved.lastKnownLocation.coordinates).to.deep.equal([73.5, 18.6]);
    expect(saved.ftIntegration.eta).to.be.instanceOf(Date);
    expect(await Tracking.countDocuments({ source: 'device' })).to.equal(0);
    expect(emit.called).to.equal(false);
  });

  it('uses the FT position when the last driver-app report is older than 10 minutes', async () => {
    const booking = await makeBooking();
    await appReport(booking, 11);
    respondWith(ftTrip(booking.ftIntegration.tripId));

    await Job.sync(namespace);

    expect((await reload(booking)).lastKnownLocation.coordinates).to.deep.equal([73.1, 18.9]);
    expect(emit.calledOnce).to.equal(true);
  });

  it('does not overwrite a position written while FT was being polled', async () => {
    const booking = await makeBooking();
    get.callsFake(async () => {
      await Booking.updateOne({ _id: booking._id }, {
        $set: { lastKnownLocation: { type: 'Point', coordinates: [73.5, 18.6] }, lastLocationUpdate: new Date() }
      });
      return { data: { success: true, data: { trips: [ftTrip(booking.ftIntegration.tripId)] } } };
    });

    await Job.sync(namespace);

    const saved = await reload(booking);
    expect(saved.lastKnownLocation.coordinates).to.deep.equal([73.5, 18.6]);
    expect(saved.ftIntegration.eta).to.be.instanceOf(Date);
    expect(await Tracking.countDocuments()).to.equal(0);
    expect(emit.called).to.equal(false);
  });

  it('accepts string trip ids and coordinates, and skips null trips', async () => {
    const booking = await makeBooking();
    respondWith(null, ftTrip(String(booking.ftIntegration.tripId), {
      last_known_location: { point: { latitude: '18.9', longitude: '73.1' } }
    }));

    await Job.sync(namespace);

    expect((await reload(booking)).lastKnownLocation.coordinates).to.deep.equal([73.1, 18.9]);
  });

  it('carries on to the next batch when one returns a non-array of trips', async () => {
    const bookings = await Promise.all(Array.from({ length: 101 }, () => makeBooking()));
    get.onFirstCall().resolves({ data: { success: true, data: { trips: { total: 0 } } } });
    get.onSecondCall().callsFake(async (url, { params }) => (
      { data: { success: true, data: { trips: [ftTrip(Number(params.trip_id))] } } }
    ));

    await Job.sync(namespace);

    expect(bookings).to.have.length(101);
    expect(emit.calledOnce).to.equal(true);
  });

  it('polls before closing, so failing closes cannot hold up tracking', async () => {
    await makeBooking({ status: 'delivered' });
    await makeBooking();
    post.rejects(httpError(500, { message: 'down' }));

    await Job.sync(namespace);

    expect(get.calledBefore(post)).to.equal(true);
  });

  it('does nothing without a token', async () => {
    process.env.FREIGHTTIGER_API_TOKEN = '';
    await makeBooking({ status: 'delivered' });
    await makeBooking();

    await Job.sync(namespace);

    expect(get.called).to.equal(false);
    expect(post.called).to.equal(false);
  });

  it('ignores bookings without an FT trip', async () => {
    await makeBooking({ status: 'delivered', ftIntegration: {} });

    await Job.sync(namespace);

    expect(post.called).to.equal(false);
    expect(get.called).to.equal(false);
  });
});
