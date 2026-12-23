import { expect } from 'chai';
import request from 'supertest';
import sinon from 'sinon';
import axios from 'axios';
import { startTestDB, stopTestDB, app } from './setup.js';
import Booking from '../src/models/booking.model.js';
import Customer from '../src/models/customer.model.js';
import Driver from '../src/models/driver.model.js';
import User from '../src/models/user.model.js';
import Vehicle from '../src/models/vehicle.model.js';

// The real dispatch path: the driver's phone lives on the linked User, not on Driver.
describe('FreightTiger trip registration on driver-en-route', function () {
  let previousToken;

  before(async function () {
    previousToken = process.env.FREIGHTTIGER_API_TOKEN;
    process.env.FREIGHTTIGER_API_TOKEN = 'test-token';
    await startTestDB();
  });

  after(async function () {
    sinon.restore();
    process.env.FREIGHTTIGER_API_TOKEN = previousToken ?? '';
    await stopTestDB();
  });

  it("sends the driver's phone and stores the FreightTiger trip", async function () {
    const post = sinon.stub(axios, 'post').resolves({
      data: { status: true, result: { id: 77, feed_unique_id: 'feed', shareUrl: 'https://s/77' } },
    });

    const driverUser = await User.create({ role: 'driver', status: 'active', phone: '919812345670' });
    const driver = await Driver.create({ user: driverUser._id, name: 'Ravi', licenseNumber: `PENDING_${driverUser._id}` });
    const vehicle = await Vehicle.create({
      vehicleNumber: 'MH12FT1234', truckType: '17ft', bodyType: 'open',
      capacity: { value: 5, unit: 'tons' }, owner: driver._id, ownerModel: 'Driver',
      length: { value: 17, unit: 'ft' }, expiryDates: { insurance: new Date('2030-01-01') },
    });
    const customerUser = await User.create({ role: 'customer', status: 'active', phone: '919812345671' });
    const customer = await Customer.create({ user: customerUser._id, companyName: 'Cust' });
    const booking = await Booking.create({
      bookingId: `BKFT${Date.now()}`,
      customer: customer._id,
      driver: driver._id,
      vehicle: vehicle._id,
      pickup: { city: 'CityA', location: { type: 'Point', coordinates: [77.5946, 12.9716] } },
      drop: { city: 'CityB', location: { type: 'Point', coordinates: [77.7046, 12.9716] } },
      materialType: 'FMCG', weight: { value: 1, unit: 'tons' }, truckTypeNeeded: '17ft', bodyType: 'open',
      advanceRequired: 0, loadDate: new Date(), loadTime: '10:00', status: 'assigned',
    });

    const res = await request(app)
      .patch(`/api/v1/bookings/${booking._id}/status`)
      .set('Authorization', `Bearer ${driverUser.generateAccessToken()}`)
      .send({ status: 'driver-en-route' });

    expect(res.status, JSON.stringify(res.body)).to.equal(200);
    const payload = post.firstCall.args[1];
    expect(payload.driverNumbers).to.deep.equal(['9812345670']);
    expect(payload.driverName).to.equal('Ravi');
    expect(payload.vehicleNumber).to.equal('MH12FT1234');
    expect((await Booking.findById(booking._id).lean()).ftIntegration.tripId).to.equal(77);
  });
});
