import { expect } from 'chai';
import request from 'supertest';
import { startTestDB, stopTestDB, makeAuthHeaderForRole, app } from './setup.js';
import User from '../src/models/user.model.js';
import Customer from '../src/models/customer.model.js';
import Supplier from '../src/models/supplier.model.js';
import OrganizationSettings from '../src/models/organizationSettings.model.js';

const PAN = 'ABCDE1234F';
const GST = '27XYZPQ5678R1Z5'; // chars 3-12 = XYZPQ5678R

describe('Customer PAN field', function () {
  let n = 0;
  const makeCustomer = async (gst) => {
    n += 1;
    const user = await User.create({ phone: `+1555880000${n}`, role: 'customer', status: 'active' });
    const customer = await Customer.create({ user: user._id, companyName: 'Acme', gst });
    return { customer, auth: `Bearer ${user.generateAccessToken()}` };
  };
  const save = (auth, pan) => request(app).patch('/api/v1/customers/my-pan').set('Authorization', auth).send({ pan });
  const reload = (c) => Customer.findById(c._id);

  before(startTestDB);
  after(stopTestDB);

  it('lets a customer save their PAN, uppercased', async function () {
    const { customer, auth } = await makeCustomer();
    const res = await save(auth, ' abcde1234f ').expect(200);
    expect(res.body.data.pan).to.equal(PAN);
    expect((await reload(customer)).pan).to.equal(PAN);
  });

  it('rejects a malformed PAN and a missing one', async function () {
    const { auth } = await makeCustomer();
    await save(auth, 'ABC123').expect(400);
    await save(auth, undefined).expect(400);
  });

  it('keeps a removed PAN removed, even with a GSTIN on file', async function () {
    const { customer, auth } = await makeCustomer(GST);
    await save(auth, '').expect(200);
    expect((await reload(customer)).pan).to.equal('');
    const later = await reload(customer);
    later.companyName = 'Renamed';
    await later.save();
    expect((await reload(customer)).pan).to.equal('');
  });

  it('never fills the PAN from a GSTIN by itself, for customers, suppliers or the organization', async function () {
    const { customer } = await makeCustomer(GST);
    expect((await reload(customer)).pan).to.be.undefined;

    const supplier = await Supplier.create({ user: customer.user, supplierType: 'company', displayName: 'S', phone: '+15558800099', gstin: GST });
    expect(supplier.panNumber).to.be.null;

    const org = await OrganizationSettings.create({ companyName: 'Org', gstNumber: GST, addresses: [{ name: 'HQ', address: '1 Road', city: 'Pune', state: 'MH', pincode: '411001', gstin: GST }] });
    expect(org.panNumber).to.not.equal('XYZPQ5678R');
    expect(org.addresses[0].pan).to.not.equal('XYZPQ5678R');
  });

  it('saves the PAN that staff enter', async function () {
    const { customer } = await makeCustomer();
    const staff = await makeAuthHeaderForRole('staff');
    await request(app).patch(`/api/v1/customers/${customer._id}`).set('Authorization', staff).send({ pan: PAN }).expect(200);
    expect((await reload(customer)).pan).to.equal(PAN);
  });
});
