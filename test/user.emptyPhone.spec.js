import { expect } from 'chai';
import { startTestDB, stopTestDB } from './setup.js';
import User from '../src/models/user.model.js';

describe('User model - empty phone is treated as "no phone"', function () {
  before(async function () {
    await startTestDB();
    await User.syncIndexes();
  });

  after(async function () {
    await stopTestDB();
  });

  afterEach(async function () {
    await User.deleteMany({});
  });

  it('does not store an empty or whitespace phone for staff', async function () {
    const empty = await User.create({ email: 'a@example.com', role: 'staff', phone: '' });
    const blank = await User.create({ email: 'b@example.com', role: 'staff', phone: '   ' });

    const stored = await User.collection.find({ _id: { $in: [empty._id, blank._id] } }).toArray();
    expect(stored).to.have.length(2);
    stored.forEach((doc) => expect(doc).to.not.have.property('phone'));
  });

  it('lets several staff users be created without a phone (no duplicate-key collision)', async function () {
    await User.create({ email: 'one@example.com', role: 'staff', phone: '' });
    await User.create({ email: 'two@example.com', role: 'staff', phone: '' });
    await User.create({ email: 'three@example.com', role: 'staff' });

    expect(await User.countDocuments({ role: 'staff' })).to.equal(3);
  });

  it('still requires a phone for driver/customer/supplier even when given an empty string', async function () {
    let error;
    try {
      await User.create({ role: 'driver', phone: '' });
    } catch (err) {
      error = err;
    }
    expect(error, 'expected a validation error').to.exist;
    expect(error.errors).to.have.property('phone');
  });

  it('clears the phone when a staff phone is updated to an empty string', async function () {
    const user = await User.create({ email: 'c@example.com', role: 'staff', phone: '919876543210' });
    user.phone = '';
    await user.save();

    const doc = await User.collection.findOne({ _id: user._id });
    expect(doc).to.not.have.property('phone');
  });
});
