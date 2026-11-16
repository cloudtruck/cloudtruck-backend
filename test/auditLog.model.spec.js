import { expect } from 'chai';
import mongoose from 'mongoose';
import AuditLog from '../src/models/auditLog.model.js';

const buildLog = (action) =>
  new AuditLog({
    user: new mongoose.Types.ObjectId(),
    action,
    entityType: 'user',
    entityId: new mongoose.Types.ObjectId()
  });

describe('AuditLog model', () => {
  it('accepts DELETE_OWN_ACCOUNT as an action', () => {
    const err = buildLog('DELETE_OWN_ACCOUNT').validateSync();
    expect(err?.errors?.action).to.equal(undefined);
  });

  it('rejects unknown actions', () => {
    const err = buildLog('NOT_A_REAL_ACTION').validateSync();
    expect(err.errors.action).to.exist;
  });
});
