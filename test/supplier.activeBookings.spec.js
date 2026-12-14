import { expect } from 'chai';
import mongoose from 'mongoose';
import { startTestDB, stopTestDB } from './setup.js';
import Booking from '../src/models/booking.model.js';
import SupplierService from '../src/services/supplier.service.js';

const uniq = () => `${Date.now()}${Math.floor(Math.random() * 100000)}`;

const baseBooking = (overrides) => ({
  bookingId: `BKACT${uniq()}`,
  customer: new mongoose.Types.ObjectId(),
  pickup: { city: 'CityA', address: 'Addr', location: { type: 'Point', coordinates: [77.5946, 12.9716] } },
  drop: { city: 'CityB', address: 'Addr', location: { type: 'Point', coordinates: [77.7046, 12.9716] } },
  materialType: 'FMCG',
  weight: { value: 1, unit: 'tons' },
  truckTypeNeeded: '17ft',
  bodyType: 'open',
  advanceRequired: 0,
  loadDate: new Date(),
  loadTime: '10:00',
  status: 'created',
  ...overrides,
});

describe('SupplierService.getSupplierBookings status filter', function () {
  let supplierId;
  let assigned;
  let inTransit;
  let delivered;
  let created;

  before(async function () {
    await startTestDB();
    supplierId = new mongoose.Types.ObjectId();
    const otherSupplierId = new mongoose.Types.ObjectId();

    assigned = await Booking.create(baseBooking({ supplierEntity: supplierId, status: 'assigned' }));
    inTransit = await Booking.create(baseBooking({ supplierEntity: supplierId, status: 'in-transit' }));
    delivered = await Booking.create(baseBooking({ supplierEntity: supplierId, status: 'delivered' }));
    created = await Booking.create(baseBooking({ supplierEntity: supplierId, status: 'created' }));
    await Booking.create(baseBooking({ supplierEntity: otherSupplierId, status: 'in-transit' }));
  });

  after(async function () {
    await Booking.deleteMany({});
    await stopTestDB();
  });

  it("maps status 'active' to the in-progress statuses", async function () {
    const result = await SupplierService.getSupplierBookings(supplierId, { status: 'active' }, {});
    const ids = result.data.map((b) => String(b._id)).sort();
    expect(ids).to.deep.equal([String(assigned._id), String(inTransit._id)].sort());
  });

  it('keeps exact-status filtering for concrete statuses', async function () {
    const result = await SupplierService.getSupplierBookings(supplierId, { status: 'delivered' }, {});
    expect(result.data.map((b) => String(b._id))).to.deep.equal([String(delivered._id)]);
  });

  it('returns all supplier bookings when no status is given', async function () {
    const result = await SupplierService.getSupplierBookings(supplierId, {}, {});
    expect(result.data).to.have.length(4);
    expect(result.data.map((b) => String(b._id))).to.include(String(created._id));
  });
});
