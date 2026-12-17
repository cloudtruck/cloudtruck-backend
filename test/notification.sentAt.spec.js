import { expect } from 'chai';
import sinon from 'sinon';
import mongoose from 'mongoose';
import { startTestDB, stopTestDB } from './setup.js';
import Notification from '../src/models/notification.model.js';
import NotificationService from '../src/services/notification.service.js';

describe('notification sentAt', function() {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(function() {
    sinon.stub(NotificationService, 'sendToUser').resolves();
  });
  afterEach(() => sinon.restore());

  const base = { type: 'x', title: 'T', message: 'M', entityType: 'booking', entityId: new mongoose.Types.ObjectId(), channels: ['in-app'] };

  it('sets sentAt for a single recipient', async function() {
    const user = new mongoose.Types.ObjectId();
    await NotificationService.sendNotification({ ...base, recipient: user });
    const doc = await Notification.findOne({ user });
    expect(doc.sentAt).to.be.instanceOf(Date);
  });

  it('sets sentAt for bulk recipients', async function() {
    const users = [new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId()];
    await NotificationService.sendNotification({ ...base, recipients: users });
    const docs = await Notification.find({ user: { $in: users } });
    expect(docs).to.have.length(2);
    docs.forEach((d) => expect(d.sentAt).to.be.instanceOf(Date));
  });
});
