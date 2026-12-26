import { expect } from 'chai';
import truckImageUrl from '../src/utils/truckImageUrl.js';

const TRANSFORM = 'e_trim:10/c_fit,w_720,h_480/c_lpad,w_800,h_600,b_white';

describe('truckImageUrl', function () {
  it('inserts the framing transform into a Cloudinary upload URL', function () {
    expect(truckImageUrl('https://res.cloudinary.com/demo/image/upload/v1/trucks/ace.png')).to.equal(
      `https://res.cloudinary.com/demo/image/upload/${TRANSFORM}/v1/trucks/ace.png`
    );
  });

  it('leaves every other URL unchanged, including lookalikes', function () {
    for (const url of [
      'https://cdn.example.com/ace.png',
      'https://evil.example.com/res.cloudinary.com/demo/image/upload/ace.png',
      'https://evil.example.com/a.png?u=https://res.cloudinary.com/demo/image/upload/ace.png',
      'https://res.cloudinary.com.evil.example.com/demo/image/upload/ace.png',
      'https://res.cloudinary.com/demo/raw/upload/ace.pdf',
      'not a url/image/upload/'
    ]) {
      expect(truckImageUrl(url)).to.equal(url);
    }
  });

  it('returns empty values as they are', function () {
    expect(truckImageUrl(null)).to.equal(null);
    expect(truckImageUrl(undefined)).to.equal(undefined);
    expect(truckImageUrl('')).to.equal('');
  });
});
