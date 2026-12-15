import { expect } from 'chai';
import { startTestDB, stopTestDB } from './setup.js';
import MasterData from '../src/models/masterData.model.js';
import { TRUCK_SPECS, seedTruckSpecs } from '../src/scripts/seed-truck-specs.js';

describe('Truck spec seed', function () {
  before(async function () {
    await startTestDB();
  });

  after(async function () {
    await stopTestDB();
  });

  beforeEach(async function () {
    await MasterData.deleteMany({});
  });

  it('has a complete, well-formed spec table', function () {
    expect(TRUCK_SPECS).to.have.length(14);
    for (const spec of TRUCK_SPECS) {
      expect(spec).to.include.keys('key', 'capacityKg', 'lengthFt', 'bodyType');
      expect(['open', 'closed', 'container']).to.include(spec.bodyType);
    }
  });

  it('sets only the spec fields and keeps other metadata, and is idempotent', async function () {
    await MasterData.create({
      category: 'truck-type',
      key: 'tata-ace',
      displayName: 'Tata Ace',
      metadata: { foo: 'bar' }
    });

    await seedTruckSpecs();
    const { updated, skipped } = await seedTruckSpecs();

    const ace = await MasterData.findOne({ category: 'truck-type', key: 'tata-ace' }).lean();
    expect(ace.metadata).to.deep.include({ foo: 'bar', capacityKg: 750, lengthFt: 7, bodyType: 'open' });
    expect(updated).to.deep.equal(['tata-ace']);
    expect(skipped).to.include('pickup-8ft');
  });
});
