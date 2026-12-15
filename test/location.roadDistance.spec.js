import { expect } from 'chai';
import sinon from 'sinon';
import axios from 'axios';
import LocationService, { ROAD_DISTANCE_FACTOR } from '../src/services/location.service.js';
import logger from '../src/utils/logger.js';

const MUMBAI = { latitude: 19.076, longitude: 72.8777 };
const SURAT = { latitude: 21.1702, longitude: 72.8311 };

describe('LocationService.roadDistance', function () {
  let axiosGetStub;
  let warnStub;
  let errorStub;
  let origServerKey;
  let origApiKey;

  beforeEach(function () {
    origServerKey = process.env.GOOGLE_MAPS_SERVER_KEY;
    origApiKey = process.env.GOOGLE_MAPS_API_KEY;
    process.env.GOOGLE_MAPS_SERVER_KEY = 'test-server-key';
    process.env.GOOGLE_MAPS_API_KEY = 'test-api-key';

    axiosGetStub = sinon.stub(axios, 'get');
    warnStub = sinon.stub(logger, 'warn');
    errorStub = sinon.stub(logger, 'error');
    LocationService.resetDirectionsWarning?.();
  });

  afterEach(function () {
    sinon.restore();
    if (origServerKey === undefined) {
      delete process.env.GOOGLE_MAPS_SERVER_KEY;
    } else {
      process.env.GOOGLE_MAPS_SERVER_KEY = origServerKey;
    }
    if (origApiKey === undefined) {
      delete process.env.GOOGLE_MAPS_API_KEY;
    } else {
      process.env.GOOGLE_MAPS_API_KEY = origApiKey;
    }
    LocationService.resetDirectionsWarning?.();
  });

  it('returns google-directions distanceKm and durationMinutes when Directions succeeds', async function () {
    axiosGetStub.resolves({
      data: {
        status: 'OK',
        routes: [
          {
            overview_polyline: { points: 'encoded-poly' },
            legs: [
              {
                distance: { text: '284 km', value: 284460 },
                duration: { text: '5 hours', value: 18000 }
              }
            ]
          }
        ]
      }
    });

    const result = await LocationService.roadDistance(MUMBAI, SURAT);

    expect(result).to.deep.equal({
      distanceKm: 284.46,
      durationMinutes: 300,
      source: 'google-directions'
    });
  });

  it('prefers GOOGLE_MAPS_SERVER_KEY over GOOGLE_MAPS_API_KEY when both are set', async function () {
    axiosGetStub.resolves({
      data: {
        status: 'OK',
        routes: [
          {
            overview_polyline: { points: 'encoded-poly' },
            legs: [
              {
                distance: { text: '284 km', value: 284460 },
                duration: { text: '5 hours', value: 18000 }
              }
            ]
          }
        ]
      }
    });

    await LocationService.roadDistance(MUMBAI, SURAT);

    expect(axiosGetStub.calledOnce).to.equal(true);
    const [, options] = axiosGetStub.firstCall.args;
    expect(options.params.key).to.equal('test-server-key');
  });

  it('falls back to GOOGLE_MAPS_API_KEY when GOOGLE_MAPS_SERVER_KEY is unset', async function () {
    delete process.env.GOOGLE_MAPS_SERVER_KEY;
    process.env.GOOGLE_MAPS_API_KEY = 'fallback-api-key';

    axiosGetStub.resolves({
      data: {
        status: 'OK',
        routes: [
          {
            overview_polyline: { points: 'encoded-poly' },
            legs: [
              {
                distance: { text: '100 km', value: 100000 },
                duration: { text: '2 hours', value: 7200 }
              }
            ]
          }
        ]
      }
    });

    const result = await LocationService.roadDistance(MUMBAI, SURAT);

    expect(result.source).to.equal('google-directions');
    const [, options] = axiosGetStub.firstCall.args;
    expect(options.params.key).to.equal('fallback-api-key');
  });

  it('falls back to Haversine when neither Google Maps key is configured', async function () {
    delete process.env.GOOGLE_MAPS_SERVER_KEY;
    delete process.env.GOOGLE_MAPS_API_KEY;

    const result = await LocationService.roadDistance(MUMBAI, SURAT);
    const expectedKm = LocationService.calculateDistance(MUMBAI.latitude, MUMBAI.longitude, SURAT.latitude, SURAT.longitude) * ROAD_DISTANCE_FACTOR;

    expect(axiosGetStub.called).to.equal(false);
    expect(result.source).to.equal('haversine-approx');
    expect(result.durationMinutes).to.equal(null);
    expect(result.distanceKm).to.be.closeTo(expectedKm, 0.001);
  });

  it('falls back to Haversine and logs REQUEST_DENIED warning only once across multiple requests', async function () {
    axiosGetStub.resolves({
      data: {
        status: 'REQUEST_DENIED',
        error_message: 'API keys with referer restrictions cannot be used with this API.'
      }
    });

    const expectedKm = LocationService.calculateDistance(MUMBAI.latitude, MUMBAI.longitude, SURAT.latitude, SURAT.longitude) * ROAD_DISTANCE_FACTOR;

    const first = await LocationService.roadDistance(MUMBAI, SURAT);
    const second = await LocationService.roadDistance(MUMBAI, SURAT);

    expect(first.source).to.equal('haversine-approx');
    expect(first.durationMinutes).to.equal(null);
    expect(first.distanceKm).to.be.closeTo(expectedKm, 0.001);

    expect(second.source).to.equal('haversine-approx');
    expect(second.durationMinutes).to.equal(null);
    expect(warnStub.callCount).to.equal(1);
  });

  it('falls back to Haversine when Directions API throws a network/HTTP error', async function () {
    axiosGetStub.rejects(new Error('Network error'));

    const expectedKm = LocationService.calculateDistance(MUMBAI.latitude, MUMBAI.longitude, SURAT.latitude, SURAT.longitude) * ROAD_DISTANCE_FACTOR;
    const result = await LocationService.roadDistance(MUMBAI, SURAT);

    expect(result.source).to.equal('haversine-approx');
    expect(result.durationMinutes).to.equal(null);
    expect(result.distanceKm).to.be.closeTo(expectedKm, 0.001);
    expect(errorStub.calledOnce).to.equal(true);
  });
});
