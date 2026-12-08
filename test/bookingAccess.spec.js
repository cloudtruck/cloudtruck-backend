import { expect } from 'chai';
import mongoose from 'mongoose';
import { startTestDB, stopTestDB } from './setup.js';
import Customer from '../src/models/customer.model.js';
import User from '../src/models/user.model.js';
import { assertBookingAccess } from '../src/utils/bookingAccess.js';

describe('assertBookingAccess (unit)', function() {
  let ownerUserId;
  let ownerCustomerId;
  let otherUserId;

  before(async function() {
    await startTestDB();

    const ownerUser = await User.create({ role: 'customer', status: 'active', phone: `+15555${Date.now().toString().slice(-6)}` });
    const owner = await Customer.create({ user: ownerUser._id, companyName: 'OwnerCo' });
    ownerUserId = ownerUser._id;
    ownerCustomerId = owner._id;

    const otherUser = await User.create({ role: 'customer', status: 'active', phone: `+15556${Date.now().toString().slice(-6)}` });
    await Customer.create({ user: otherUser._id, companyName: 'OtherCo' });
    otherUserId = otherUser._id;
  });

  after(async function() {
    await stopTestDB();
  });

  it('passes when the raw customer ObjectId belongs to the user', async function() {
    await assertBookingAccess({ customer: ownerCustomerId }, ownerUserId);
  });

  it('passes when the customer is a populated object', async function() {
    await assertBookingAccess({ customer: { _id: ownerCustomerId } }, ownerUserId);
  });

  it('throws 403 when another customer owns the booking', async function() {
    let caught;
    try {
      await assertBookingAccess({ customer: ownerCustomerId }, otherUserId);
    } catch (err) {
      caught = err;
    }
    expect(caught).to.exist;
    expect(caught.statusCode).to.equal(403);
  });

  it('throws 403 when the user has no customer profile', async function() {
    let caught;
    try {
      await assertBookingAccess({ customer: ownerCustomerId }, new mongoose.Types.ObjectId());
    } catch (err) {
      caught = err;
    }
    expect(caught).to.exist;
    expect(caught.statusCode).to.equal(403);
  });
});
