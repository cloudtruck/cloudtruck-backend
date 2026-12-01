import { expect } from 'chai';
import sinon from 'sinon';
import axios from 'axios';
import { sendOTP, verifyOTP } from '../src/services/otp.service.js';

describe('OTP 1234 dev bypass is limited to NODE_ENV=development', function () {
  const originalEnv = process.env.NODE_ENV;
  const networkError = () => Object.assign(new Error('boom'), { request: {} });

  afterEach(function () {
    sinon.restore();
    process.env.NODE_ENV = originalEnv;
  });

  describe('outside development (production / test / unset), even when MSG91 is down or unconfigured', function () {
    ['production', 'test', 'staging', undefined].forEach((env) => {
      it(`does not accept 1234 when NODE_ENV=${env}`, async function () {
        if (env === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = env;
        sinon.stub(axios, 'request').rejects(networkError());

        let result;
        try {
          result = await verifyOTP('919876543210', '1234');
        } catch (err) {
          result = { success: false, error: err };
        }
        expect(result.success).to.equal(false);
      });

      it(`does not fake a successful send when NODE_ENV=${env} and MSG91 fails`, async function () {
        if (env === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = env;
        sinon.stub(axios, 'request').rejects(networkError());

        let threw = false;
        try {
          const result = await sendOTP('919876543210');
          expect(result.sessionId).to.not.equal('dev-session-id');
        } catch (err) {
          threw = true;
        }
        expect(threw, 'send must fail loudly instead of faking success').to.equal(true);
      });
    });

    it('still accepts a real OTP that MSG91 confirms', async function () {
      process.env.NODE_ENV = 'production';
      sinon.stub(axios, 'request').resolves({ data: { type: 'success', message: 'ok' } });
      const result = await verifyOTP('919876543210', '482913');
      expect(result.success).to.equal(true);
    });
  });

  describe('in development', function () {
    it('accepts 1234 when MSG91 fails', async function () {
      process.env.NODE_ENV = 'development';
      sinon.stub(axios, 'request').rejects(networkError());
      const result = await verifyOTP('919876543210', '1234');
      expect(result.success).to.equal(true);
    });

    it('fakes a successful send when MSG91 fails', async function () {
      process.env.NODE_ENV = 'development';
      sinon.stub(axios, 'request').rejects(networkError());
      const result = await sendOTP('919876543210');
      expect(result.success).to.equal(true);
      expect(result.sessionId).to.equal('dev-session-id');
    });
  });
});
