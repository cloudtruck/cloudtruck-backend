import { expect } from 'chai';
import sinon from 'sinon';
import axios from 'axios';
import VehicleVerificationService from '../src/services/vehicleVerification.service.js';
import { DHBOSS_CONFIG } from '../src/config/dhboss.config.js';

describe('VehicleVerificationService (DH BOSS)', function () {
  let postStub;
  const original = { ...DHBOSS_CONFIG };

  const enable = (overrides = {}) => {
    Object.assign(DHBOSS_CONFIG, original, {
      enabled: true,
      apiKey: 'test-key',
      billerId: 'SBIB00000NAT25'
    }, overrides);
  };

  beforeEach(function () {
    Object.assign(DHBOSS_CONFIG, original);
    postStub = sinon.stub(axios, 'post');
  });

  afterEach(function () {
    postStub.restore();
    Object.assign(DHBOSS_CONFIG, original);
  });

  it('skips without calling the API when verification is disabled', async function () {
    DHBOSS_CONFIG.enabled = false;

    const result = await VehicleVerificationService.fetchRc('MH12AB1234');

    expect(result.ok).to.be.false;
    expect(result.skipped).to.be.true;
    expect(postStub.called).to.be.false;
  });

  it('fails without calling the API when the key is missing', async function () {
    enable({ apiKey: undefined });

    const result = await VehicleVerificationService.fetchRc('MH12AB1234');

    expect(result.ok).to.be.false;
    expect(result.error).to.equal('RC lookup is not configured');
    expect(postStub.called).to.be.false;
  });

  it('does not spend a paid FASTag hit when no biller id is configured', async function () {
    enable({ billerId: undefined });

    const result = await VehicleVerificationService.fetchFastag('MH12AB1234');

    expect(result.ok).to.be.false;
    expect(result.error).to.equal('FASTag lookup is not configured');
    expect(postStub.called).to.be.false;
  });

  it('passes the vendor payload through untouched on success', async function () {
    enable();
    const payload = { respCode: '000', owner: 'ACME LOGISTICS' };
    postStub.callsFake(() => Promise.resolve({ data: payload }));

    const result = await VehicleVerificationService.fetchRc('MH12AB1234');

    expect(result.ok).to.be.true;
    expect(result.data).to.deep.equal(payload);
    expect(postStub.firstCall.args[0]).to.equal('https://api.dhboss.com/apicall/rto_vehicle_info/');
    expect(postStub.firstCall.args[1]).to.deep.equal({
      vehicleId: 'MH12AB1234',
      apikeyfill: 'test-key'
    });
  });

  it('maps an auth failure to a friendly error', async function () {
    enable();
    postStub.callsFake(() => Promise.reject({ response: { status: 401, data: {} } }));

    const result = await VehicleVerificationService.fetchRc('MH12AB1234');

    expect(result.ok).to.be.false;
    expect(result.error).to.equal('API authentication failed');
  });

  it('maps a rate limit to a friendly error', async function () {
    enable();
    postStub.callsFake(() => Promise.reject({ response: { status: 429, data: {} } }));

    const result = await VehicleVerificationService.fetchRc('MH12AB1234');

    expect(result.ok).to.be.false;
    expect(result.error).to.equal('API rate limit exceeded');
  });

  it('maps a network failure to a friendly error', async function () {
    enable();
    postStub.callsFake(() => Promise.reject({ request: {} }));

    const result = await VehicleVerificationService.fetchRc('MH12AB1234');

    expect(result.ok).to.be.false;
    expect(result.error).to.equal('Network error while contacting RC lookup service');
  });

  it('rejects a non-object vendor response instead of storing it', async function () {
    enable();
    postStub.callsFake(() => Promise.resolve({ data: null }));

    const result = await VehicleVerificationService.fetchRc('MH12AB1234');

    expect(result.ok).to.be.false;
    expect(result.error).to.equal('RC lookup returned an unexpected response');
  });

  it('uses the vehicle\'s own FASTag biller id over the configured default', async function () {
    enable();
    postStub.callsFake(() => Promise.resolve({ data: { respCode: '000' } }));

    await VehicleVerificationService.fetchFastag('MH12AB1234', 'HDFC00000NAT5K');

    expect(postStub.firstCall.args[1].billerid).to.equal('HDFC00000NAT5K');
  });

  it('falls back to the configured FASTag biller id', async function () {
    enable();
    postStub.callsFake(() => Promise.resolve({ data: { respCode: '000' } }));

    await VehicleVerificationService.fetchFastag('MH12AB1234');

    expect(postStub.firstCall.args[1].billerid).to.equal('SBIB00000NAT25');
  });

  it('fetches RC and FASTag together', async function () {
    enable();
    postStub.callsFake(() => Promise.resolve({ data: { respCode: '000' } }));

    const result = await VehicleVerificationService.fetchVehicleData('MH12AB1234');

    expect(result.rc.ok).to.be.true;
    expect(result.fastag.ok).to.be.true;
    expect(postStub.callCount).to.equal(2);
  });
});
