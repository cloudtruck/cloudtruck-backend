import { expect } from 'chai';
import { normalizePhone } from '../src/utils/phone.js';

describe('normalizePhone utility', function () {
  it('normalizes +91 with spaces and dashes to 91XXXXXXXXXX', function () {
    expect(normalizePhone('+91 84597-27003')).to.equal('918459727003');
  });

  it('keeps 91XXXXXXXXXX unchanged', function () {
    expect(normalizePhone('918459727003')).to.equal('918459727003');
  });

  it('prefixes 91 to a bare 10-digit number', function () {
    expect(normalizePhone('8459727003')).to.equal('918459727003');
  });

  it('strips leading + from +918459727003', function () {
    expect(normalizePhone('+918459727003')).to.equal('918459727003');
  });

  it('returns falsy values unchanged', function () {
    expect(normalizePhone(null)).to.equal(null);
    expect(normalizePhone(undefined)).to.equal(undefined);
    expect(normalizePhone('')).to.equal('');
  });
});
