import { expect } from 'chai';
import { startTestDB, stopTestDB } from './setup.js';
import Customer from '../src/models/customer.model.js';

describe('Customer gst index', function () {
  before(startTestDB);
  after(stopTestDB);

  it('is actually created in MongoDB (partial filter must be a supported expression)', async function () {
    await Customer.init();
    const idx = (await Customer.collection.indexes()).find((i) => i.name === 'gst_1');
    expect(idx, 'gst_1 index missing').to.exist;
    expect(idx.partialFilterExpression).to.exist;
  });
});
