import { expect } from 'chai';
import http from 'http';
import { Server } from 'socket.io';
import { io as Client } from 'socket.io-client';
import { startTestDB, stopTestDB, app } from './setup.js';
import User from '../src/models/user.model.js';
import Booking from '../src/models/booking.model.js';
import Customer from '../src/models/customer.model.js';
import Driver from '../src/models/driver.model.js';
import Permission from '../src/models/permission.model.js';
import Staff from '../src/models/staff.model.js';
import trackingSocketHandler from '../src/sockets/tracking.socket.js';

const uniq = () => `${Date.now()}${Math.floor(Math.random() * 100000)}`;
const phone = () => `+1555${uniq().slice(-7)}`;

// Resolve with the first of `names` the socket receives, plus its payload.
const nextEvent = (socket, names, ms = 5000) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      names.forEach((n) => socket.off(n, handlers[n]));
      reject(new Error(`Timed out waiting for ${names.join('|')}`));
    }, ms);
    const handlers = {};
    names.forEach((n) => {
      handlers[n] = (payload) => {
        clearTimeout(timer);
        names.forEach((other) => socket.off(other, handlers[other]));
        resolve({ event: n, payload });
      };
      socket.on(n, handlers[n]);
    });
  });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

describe('Tracking WebSocket access control (C7)', function () {
  this.timeout(20000);

  let httpServer;
  let io;
  let port;
  let booking;
  let unassignedDriverId;
  let sockets = {};
  const url = () => `http://localhost:${port}/tracking`;

  const connect = (token) =>
    new Promise((resolve, reject) => {
      const socket = Client(url(), { auth: { token }, forceNew: true });
      socket.once('connect', () => resolve(socket));
      socket.once('connect_error', (err) => {
        socket.close();
        reject(err);
      });
    });

  before(async function () {
    await startTestDB();

    const readPerm = await Permission.findOneAndUpdate(
      { key: 'tracking.read' },
      { key: 'tracking.read', name: 'tracking.read', resource: 'tracking', action: 'read', isActive: true },
      { upsert: true, new: true }
    );

    // Assigned driver
    const assignedUser = await User.create({ phone: phone(), role: 'driver', status: 'active' });
    const assignedDriver = await Driver.create({
      user: assignedUser._id,
      name: 'Assigned Driver',
      phone: assignedUser.phone,
      licenseNumber: `DL${uniq()}`,
      isVerified: true
    });

    // Driver with a profile who is NOT assigned to the booking
    const unassignedUser = await User.create({ phone: phone(), role: 'driver', status: 'active' });
    const unassignedDriver = await Driver.create({
      user: unassignedUser._id,
      name: 'Unassigned Driver',
      phone: unassignedUser.phone,
      licenseNumber: `DL${uniq()}`,
      isVerified: true
    });
    unassignedDriverId = unassignedDriver._id.toString();

    // Owning customer
    const ownerUser = await User.create({ phone: phone(), role: 'customer', status: 'active' });
    const ownerCustomer = await Customer.create({ user: ownerUser._id, companyName: 'Owner Co' });

    // Unrelated customer
    const strangerUser = await User.create({ phone: phone(), role: 'customer', status: 'active' });
    await Customer.create({ user: strangerUser._id, companyName: 'Stranger Co' });

    // Staff with tracking.read
    const staffReadUser = await User.create({ role: 'staff', status: 'active' });
    await Staff.create({ user: staffReadUser._id, name: `Tracker ${uniq()}`, permissions: [readPerm._id] });

    // Staff without tracking.read
    const staffNoReadUser = await User.create({ role: 'staff', status: 'active' });
    await Staff.create({ user: staffNoReadUser._id, name: `NoTrack ${uniq()}`, permissions: [] });

    booking = await Booking.create({
      bookingId: `BKTRK${uniq()}`,
      customer: ownerCustomer._id,
      driver: assignedDriver._id,
      status: 'in-transit',
      pickup: { address: 'Origin', location: { type: 'Point', coordinates: [0, 0] } },
      drop: { address: 'Dest', location: { type: 'Point', coordinates: [0, 0] } },
      materialType: 'general-cargo',
      weight: { value: 10, unit: 'tons' },
      truckTypeNeeded: 'Taurus',
      bodyType: 'open',
      loadDate: new Date(),
      loadTime: '10:00 AM',
      advanceRequired: 0
    });

    httpServer = http.createServer(app);
    io = new Server(httpServer);
    trackingSocketHandler(io.of('/tracking'));
    await new Promise((resolve) => {
      httpServer.listen(() => {
        port = httpServer.address().port;
        resolve();
      });
    });

    sockets = {
      assignedDriver: await connect(assignedUser.generateAccessToken()),
      unassignedDriver: await connect(unassignedUser.generateAccessToken()),
      owner: await connect(ownerUser.generateAccessToken()),
      stranger: await connect(strangerUser.generateAccessToken()),
      staffRead: await connect(staffReadUser.generateAccessToken()),
      staffNoRead: await connect(staffNoReadUser.generateAccessToken())
    };

    // Room watcher used to observe broadcasts (staff with tracking.read).
    sockets.staffRead.emit('watcher:join', { bookingId: booking._id.toString(), role: 'staff' });
    await nextEvent(sockets.staffRead, ['watcher:joined', 'location:error']);
  });

  after(async function () {
    Object.values(sockets).forEach((s) => s.close());
    if (io) io.close();
    if (httpServer) httpServer.close();
    await stopTestDB();
  });

  const bookingId = () => booking._id.toString();

  // --- location:update: only the assigned driver may broadcast ---

  it('does not broadcast and errors when an unassigned driver sends location:update', async function () {
    let broadcast = false;
    const onBroadcast = () => { broadcast = true; };
    sockets.staffRead.on('location:updated', onBroadcast);

    const errored = nextEvent(sockets.unassignedDriver, ['location:error', 'location:acknowledged']);
    sockets.unassignedDriver.emit('location:update', {
      bookingId: bookingId(),
      latitude: 1.23,
      longitude: 4.56,
      accuracy: 5
    });

    const { event } = await errored;
    await sleep(300);
    sockets.staffRead.off('location:updated', onBroadcast);

    expect(event).to.equal('location:error');
    expect(broadcast).to.be.false;
  });

  it('broadcasts location:update from the assigned driver', async function () {
    const broadcast = nextEvent(sockets.staffRead, ['location:updated']);
    const ack = nextEvent(sockets.assignedDriver, ['location:acknowledged', 'location:error']);

    sockets.assignedDriver.emit('location:update', {
      bookingId: bookingId(),
      latitude: 12.34,
      longitude: 56.78,
      accuracy: 10,
      speed: 40,
      heading: 90
    });

    const { payload } = await broadcast;
    expect(payload.bookingId).to.equal(bookingId());
    expect(payload.location.latitude).to.equal(12.34);

    const { event } = await ack;
    expect(event).to.equal('location:acknowledged');
  });

  // --- driver:join: only the assigned driver may join as driver ---

  it('refuses driver:join from a driver who is not assigned to the booking', async function () {
    const joinOutcome = nextEvent(sockets.unassignedDriver, ['driver:joined', 'location:error']);
    sockets.unassignedDriver.emit('driver:join', {
      driverId: unassignedDriverId,
      bookingId: bookingId()
    });

    const { event } = await joinOutcome;
    expect(event).to.equal('location:error');
  });

  it('refuses driver:join when the assigned driver names another driver id', async function () {
    const joinOutcome = nextEvent(sockets.assignedDriver, ['driver:joined', 'location:error']);
    sockets.assignedDriver.emit('driver:join', {
      driverId: unassignedDriverId,
      bookingId: bookingId()
    });

    const { event } = await joinOutcome;
    expect(event).to.equal('location:error');
  });

  // --- watcher:join: canViewTracking gates the room ---

  it('refuses watcher:join from an unrelated customer', async function () {
    const outcome = nextEvent(sockets.stranger, ['watcher:joined', 'location:error']);
    sockets.stranger.emit('watcher:join', { bookingId: bookingId(), role: 'customer' });

    const { event, payload } = await outcome;
    expect(event).to.equal('location:error');
    expect(payload.message).to.include('Unauthorized');
  });

  it('accepts watcher:join from the owning customer', async function () {
    const outcome = nextEvent(sockets.owner, ['watcher:joined', 'location:error']);
    sockets.owner.emit('watcher:join', { bookingId: bookingId(), role: 'customer' });

    const { event, payload } = await outcome;
    expect(event).to.equal('watcher:joined');
    expect(payload.bookingId).to.equal(bookingId());
  });

  it('accepts watcher:join from staff with tracking.read', async function () {
    const outcome = nextEvent(sockets.staffRead, ['watcher:joined', 'location:error']);
    sockets.staffRead.emit('watcher:join', { bookingId: bookingId(), role: 'staff' });

    const { event } = await outcome;
    expect(event).to.equal('watcher:joined');
  });

  it('refuses watcher:join from staff without tracking.read', async function () {
    const outcome = nextEvent(sockets.staffNoRead, ['watcher:joined', 'location:error']);
    sockets.staffNoRead.emit('watcher:join', { bookingId: bookingId(), role: 'staff' });

    const { event } = await outcome;
    expect(event).to.equal('location:error');
  });

  // --- location:request: canViewTracking gates the last-known location ---

  it('refuses location:request from an unrelated customer', async function () {
    const outcome = nextEvent(sockets.stranger, ['location:response']);
    sockets.stranger.emit('location:request', { bookingId: bookingId() });

    const { payload } = await outcome;
    expect(payload.success).to.be.false;
    expect(payload.message).to.include('Unauthorized');
  });

  it('answers location:request from the owning customer', async function () {
    const outcome = nextEvent(sockets.owner, ['location:response']);
    sockets.owner.emit('location:request', { bookingId: bookingId() });

    const { payload } = await outcome;
    expect(payload.success).to.be.true;
  });
});
