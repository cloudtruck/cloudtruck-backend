import { expect } from 'chai';
import sinon from 'sinon';
import request from 'supertest';
import { startTestDB, stopTestDB, app } from './setup.js';
import MasterData from '../src/models/masterData.model.js';
import VehicleRate from '../src/models/vehicleRate.model.js';
import CityDistance from '../src/models/cityDistance.model.js';
import LocationService from '../src/services/location.service.js';
import cityIndex from '../src/utils/cityIndex.js';

const MUMBAI = { key: 'mumbai|maharashtra', name: 'Mumbai', state: 'Maharashtra', lat: 19.076, lng: 72.8777 };
const DELHI = { key: 'delhi|delhi', name: 'Delhi', state: 'Delhi', lat: 28.7041, lng: 77.1025 };

const PAIR_KEY = [MUMBAI.key, DELHI.key].sort().join('::');

const stubCities = () => {
  sinon.stub(cityIndex, 'resolve').callsFake((input) => {
    const lowered = String(input).toLowerCase();
    if (lowered.startsWith('mumbai')) return MUMBAI;
    if (lowered.startsWith('delhi')) return DELHI;
    return MUMBAI;
  });
};

describe('City index', function () {
  afterEach(() => sinon.restore());

  it('maps Google spellings onto the names we hold', function () {
    expect(cityIndex.resolve('Bengaluru').name).to.equal('Bangalore');
    expect(cityIndex.resolve('Bombay').name).to.equal('Mumbai');
  });

  it('asks for the state when a name exists in two states', function () {
    expect(() => cityIndex.resolve('Aurangabad')).to.throw(/Ambiguous city/);
    expect(cityIndex.resolve('Aurangabad, Bihar').state).to.equal('Bihar');
  });

  it('returns a deduped city list', function () {
    const cities = cityIndex.list();
    const keys = new Set(cities.map((city) => `${city.name}|${city.state}`));
    expect(keys.size).to.equal(cities.length);
  });
});

describe('Rate estimates API (public)', function () {
  before(async function () {
    await startTestDB();
  });

  after(async function () {
    await stopTestDB();
  });

  beforeEach(async function () {
    await Promise.all([MasterData.deleteMany({}), VehicleRate.deleteMany({}), CityDistance.deleteMany({})]);
    await MasterData.create([
      { category: 'truck-type', key: 'tata-ace', displayName: 'Tata Ace', displayOrder: 1 },
      { category: 'truck-type', key: '32ft-mxl', displayName: '32ft MXL', displayOrder: 2 }
    ]);
    await VehicleRate.create([
      { truckType: '32ft-mxl', ratePerKm: 29, minimumFare: 11000 },
      { truckType: 'tata-ace', ratePerKm: 15 }
    ]);
  });

  afterEach(() => sinon.restore());

  it('prices every configured truck type from one distance lookup', async function () {
    stubCities();
    const roadDistance = sinon
      .stub(LocationService, 'roadDistance')
      .resolves({ distanceKm: 1408.34, durationMinutes: 1560, source: 'google-directions' });

    const res = await request(app)
      .get('/api/v1/rate-estimates')
      .query({ fromCity: 'Mumbai, Maharashtra', toCity: 'Delhi, Delhi' });

    expect(res.status).to.equal(200);
    expect(res.body.data.distanceKm).to.equal(1408.3);
    expect(res.body.data.durationMinutes).to.equal(1560);
    expect(res.body.data.distanceSource).to.equal('google-directions');
    expect(res.body.data.estimates).to.have.length(2);

    const big = res.body.data.estimates.find((row) => row.truckType === '32ft-mxl');
    expect(big.displayName).to.equal('32ft MXL');
    expect(big.estimatedFare).to.equal(Math.round(1408.3 * 29));

    // One screen load, one Directions call — not one per truck type.
    expect(roadDistance.calledOnce).to.equal(true);
  });

  it('floors a short haul at the configured minimum instead of underquoting', async function () {
    stubCities();
    sinon.stub(LocationService, 'roadDistance').resolves({
      distanceKm: 150,
      durationMinutes: 210,
      source: 'google-directions'
    });

    // 150 km x ₹29 = ₹4,350, under the ₹11,000 floor.
    const res = await request(app)
      .get('/api/v1/rate-estimates')
      .query({ fromCity: 'Mumbai, Maharashtra', toCity: 'Delhi, Delhi', truckType: '32ft-mxl' });

    expect(res.status).to.equal(200);
    expect(res.body.data.estimates[0].estimatedFare).to.equal(11000);
    expect(res.body.data.estimates[0].minimumFare).to.equal(11000);

    // A type with no floor still prices at distance x rate.
    const ace = await request(app)
      .get('/api/v1/rate-estimates')
      .query({ fromCity: 'Mumbai, Maharashtra', toCity: 'Delhi, Delhi', truckType: 'tata-ace' });

    expect(ace.body.data.estimates[0].estimatedFare).to.equal(Math.round(150 * 15));
  });

  it('serves a cached pair without calling Google again', async function () {
    stubCities();
    await CityDistance.create({
      pairKey: PAIR_KEY,
      fromCity: 'Mumbai',
      toCity: 'Delhi',
      distanceKm: 1408.3,
      durationMinutes: 1560
    });
    const roadDistance = sinon.stub(LocationService, 'roadDistance');

    const res = await request(app)
      .get('/api/v1/rate-estimates')
      .query({ fromCity: 'Mumbai, Maharashtra', toCity: 'Delhi, Delhi' });

    expect(res.status).to.equal(200);
    expect(res.body.data.distanceKm).to.equal(1408.3);
    expect(res.body.data.distanceSource).to.equal('google-directions');
    expect(roadDistance.called).to.equal(false);
  });

  it('stores a Google distance so the next request is cached', async function () {
    stubCities();
    sinon.stub(LocationService, 'roadDistance').resolves({
      distanceKm: 1408.34,
      durationMinutes: 1560,
      source: 'google-directions'
    });

    await request(app)
      .get('/api/v1/rate-estimates')
      .query({ fromCity: 'Mumbai, Maharashtra', toCity: 'Delhi, Delhi' });

    const rows = await CityDistance.find({ pairKey: PAIR_KEY });
    expect(rows).to.have.length(1);
    expect(rows[0].fromCity).to.equal('Mumbai');
  });

  it('labels a Haversine fallback and never caches it', async function () {
    stubCities();
    sinon.stub(LocationService, 'roadDistance').resolves({
      distanceKm: 1600,
      durationMinutes: null,
      source: 'haversine-approx'
    });

    const res = await request(app)
      .get('/api/v1/rate-estimates')
      .query({ fromCity: 'Mumbai, Maharashtra', toCity: 'Delhi, Delhi' });

    expect(res.status).to.equal(200);
    expect(res.body.data.distanceSource).to.equal('haversine-approx');
    expect(res.body.data.durationMinutes).to.equal(null);
    expect(await CityDistance.countDocuments()).to.equal(0);
  });

  it('returns the single requested truck type', async function () {
    stubCities();
    sinon.stub(LocationService, 'roadDistance').resolves({
      distanceKm: 100,
      durationMinutes: 120,
      source: 'google-directions'
    });

    const res = await request(app)
      .get('/api/v1/rate-estimates')
      .query({ fromCity: 'Mumbai, Maharashtra', toCity: 'Delhi, Delhi', truckType: 'tata-ace' });

    expect(res.status).to.equal(200);
    expect(res.body.data.estimates).to.have.length(1);
    expect(res.body.data.estimates[0].truckType).to.equal('tata-ace');
  });

  it('404s a truck type with no rate before spending a Directions call', async function () {
    stubCities();
    const roadDistance = sinon.stub(LocationService, 'roadDistance');

    const res = await request(app)
      .get('/api/v1/rate-estimates')
      .query({ fromCity: 'Mumbai, Maharashtra', toCity: 'Delhi, Delhi', truckType: 'eicher-17ft' });

    expect(res.status).to.equal(404);
    expect(roadDistance.called).to.equal(false);
  });

  it('answers a same pickup and drop city with no fare and no Directions call', async function () {
    stubCities();
    const roadDistance = sinon.stub(LocationService, 'roadDistance');

    const res = await request(app)
      .get('/api/v1/rate-estimates')
      .query({ fromCity: 'Mumbai, Maharashtra', toCity: 'mumbai, maharashtra' });

    expect(res.status).to.equal(200);
    expect(res.body.data).to.include({
      fromCity: 'Mumbai',
      toCity: 'Mumbai',
      distanceKm: null,
      durationMinutes: null,
      distanceSource: null
    });
    expect(res.body.data.estimates).to.deep.equal([]);
    expect(res.body.data.calculatedAt).to.be.a('string');
    // Intracity jobs are quoted by the team, so every active type is listed as "Get quote".
    expect(res.body.data.unpriced.map((row) => row.truckType)).to.deep.equal(['tata-ace', '32ft-mxl']);
    expect(roadDistance.called).to.equal(false);
  });

  it('answers a same-city request for one truck type with 200 and no estimates', async function () {
    stubCities();
    const roadDistance = sinon.stub(LocationService, 'roadDistance');

    const res = await request(app)
      .get('/api/v1/rate-estimates')
      .query({ fromCity: 'Mumbai, Maharashtra', toCity: 'Mumbai, Maharashtra', truckType: 'tata-ace' });

    expect(res.status).to.equal(200);
    expect(res.body.data.estimates).to.deep.equal([]);
    expect(res.body.data.unpriced).to.deep.equal([]);
    expect(roadDistance.called).to.equal(false);
  });

  it('returns an empty estimate instead of a guessed fare when nothing is configured', async function () {
    stubCities();
    await VehicleRate.deleteMany({});
    const roadDistance = sinon.stub(LocationService, 'roadDistance');

    const res = await request(app)
      .get('/api/v1/rate-estimates')
      .query({ fromCity: 'Mumbai, Maharashtra', toCity: 'Delhi, Delhi' });

    expect(res.status).to.equal(200);
    expect(res.body.data.estimates).to.deep.equal([]);
    expect(res.body.data.distanceKm).to.equal(null);
    expect(roadDistance.called).to.equal(false);
  });

  it('requires both cities', async function () {
    const res = await request(app).get('/api/v1/rate-estimates').query({ fromCity: 'Mumbai' });
    expect(res.status).to.equal(400);
  });

  it('lists only truck types that have an active rate', async function () {
    await VehicleRate.updateOne({ truckType: 'tata-ace' }, { isActive: false });

    const res = await request(app).get('/api/v1/rate-estimates/truck-types');

    expect(res.status).to.equal(200);
    expect(res.body.data).to.have.length(1);
    expect(res.body.data[0].key).to.equal('32ft-mxl');
    expect(res.body.data[0].displayName).to.equal('32ft MXL');
    // The picker needs the floor too, so it can show "₹29/km · min ₹11,000".
    expect(res.body.data[0].minimumFare).to.equal(11000);
  });

  it('serves Cloudinary truck images with the framing transform', async function () {
    await MasterData.updateOne(
      { key: '32ft-mxl' },
      { imageUrl: 'https://res.cloudinary.com/demo/image/upload/v1/32ft.png' }
    );

    const res = await request(app).get('/api/v1/rate-estimates/truck-types');

    expect(res.body.data.find((row) => row.key === '32ft-mxl').imageUrl).to.equal(
      'https://res.cloudinary.com/demo/image/upload/e_trim:10/c_fit,w_720,h_480/c_lpad,w_800,h_600,b_white/v1/32ft.png'
    );
  });

  it('lists active truck types without a rate as unpriced, skipping inactive and deleted ones', async function () {
    stubCities();
    sinon.stub(LocationService, 'roadDistance').resolves({ distanceKm: 100, durationMinutes: 120, source: 'google-directions' });
    await MasterData.create([
      {
        category: 'truck-type',
        key: 'eicher-17ft',
        displayName: 'Eicher 17ft',
        displayOrder: 3,
        metadata: { capacityKg: 5000, lengthFt: 17, bodyType: 'closed' }
      },
      { category: 'truck-type', key: 'old-type', displayName: 'Old', displayOrder: 4, isActive: false },
      { category: 'truck-type', key: 'gone-type', displayName: 'Gone', displayOrder: 5, isDeleted: true }
    ]);

    const res = await request(app)
      .get('/api/v1/rate-estimates')
      .query({ fromCity: 'Mumbai, Maharashtra', toCity: 'Delhi, Delhi' });

    expect(res.status).to.equal(200);
    expect(res.body.data.unpriced).to.have.length(1);
    expect(res.body.data.unpriced[0]).to.include({
      truckType: 'eicher-17ft',
      displayName: 'Eicher 17ft',
      capacityKg: 5000,
      lengthFt: 17,
      bodyType: 'closed',
      displayOrder: 3
    });
    expect(res.body.data.unpriced[0]).to.have.property('imageUrl', null);
  });

  it('treats a truck type whose rate is switched off as unpriced', async function () {
    stubCities();
    sinon.stub(LocationService, 'roadDistance').resolves({ distanceKm: 100, durationMinutes: 120, source: 'google-directions' });
    await VehicleRate.updateOne({ truckType: 'tata-ace' }, { isActive: false });

    const res = await request(app)
      .get('/api/v1/rate-estimates')
      .query({ fromCity: 'Mumbai, Maharashtra', toCity: 'Delhi, Delhi' });

    expect(res.body.data.unpriced.map((row) => row.truckType)).to.deep.equal(['tata-ace']);
  });

  it('gives each estimate its image and specs, with null when they are missing', async function () {
    stubCities();
    await MasterData.updateOne(
      { key: '32ft-mxl' },
      {
        imageUrl: 'https://cdn.example.com/32ft-mxl.png',
        'metadata.capacityKg': 15000,
        'metadata.lengthFt': 32,
        'metadata.bodyType': 'container'
      }
    );
    sinon.stub(LocationService, 'roadDistance').resolves({ distanceKm: 1408.34, durationMinutes: 1560, source: 'google-directions' });

    const res = await request(app)
      .get('/api/v1/rate-estimates')
      .query({ fromCity: 'Mumbai, Maharashtra', toCity: 'Delhi, Delhi' });

    const big = res.body.data.estimates.find((row) => row.truckType === '32ft-mxl');
    expect(big).to.include({
      imageUrl: 'https://cdn.example.com/32ft-mxl.png',
      capacityKg: 15000,
      lengthFt: 32,
      bodyType: 'container',
      displayOrder: 2
    });

    const ace = res.body.data.estimates.find((row) => row.truckType === 'tata-ace');
    expect(ace).to.have.property('imageUrl', null);
    expect(ace).to.have.property('capacityKg', null);
    expect(ace).to.have.property('lengthFt', null);
    expect(ace).to.have.property('bodyType', null);
  });

  it('still lists unpriced truck types when nothing is priced, without a Directions call', async function () {
    stubCities();
    await VehicleRate.deleteMany({});
    const roadDistance = sinon.stub(LocationService, 'roadDistance');

    const res = await request(app)
      .get('/api/v1/rate-estimates')
      .query({ fromCity: 'Mumbai, Maharashtra', toCity: 'Delhi, Delhi' });

    expect(res.status).to.equal(200);
    expect(res.body.data.estimates).to.deep.equal([]);
    expect(res.body.data.unpriced.map((row) => row.truckType)).to.deep.equal(['tata-ace', '32ft-mxl']);
    expect(roadDistance.called).to.equal(false);
  });

  it('returns an empty unpriced list when a single truck type is requested', async function () {
    stubCities();
    sinon.stub(LocationService, 'roadDistance').resolves({ distanceKm: 100, durationMinutes: 120, source: 'google-directions' });
    await MasterData.create({ category: 'truck-type', key: 'eicher-17ft', displayName: 'Eicher 17ft', displayOrder: 3 });

    const res = await request(app)
      .get('/api/v1/rate-estimates')
      .query({ fromCity: 'Mumbai, Maharashtra', toCity: 'Delhi, Delhi', truckType: 'tata-ace' });

    expect(res.status).to.equal(200);
    expect(res.body.data.unpriced).to.deep.equal([]);
  });
});
