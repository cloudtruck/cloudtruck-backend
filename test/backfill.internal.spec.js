import { expect } from 'chai';
import { planUserActions } from '../src/scripts/backfill-internal-users.js';

// Migration step 2 of docs/RBAC_FIX_PLAN.md: the planning step of the internal-user backfill.
// The planner is pure, so it is tested without a database.

describe('backfill-internal-users planUserActions', function() {
  const userA = { _id: 'aaaaaaaaaaaaaaaaaaaaaaaa' };
  const userB = { _id: 'bbbbbbbbbbbbbbbbbbbbbbbb' };
  const userC = { _id: 'cccccccccccccccccccccccc' };

  it('plans a Staff record for an internal user with none', function() {
    const plan = planUserActions([userA], new Map());
    expect(plan).to.deep.equal([{ userId: 'aaaaaaaaaaaaaaaaaaaaaaaa', action: 'create-staff' }]);
  });

  it('plans a restore for a soft-deleted Staff record', function() {
    const staffByUser = new Map([[String(userB._id), { user: userB._id, isDeleted: true }]]);
    const plan = planUserActions([userB], staffByUser);
    expect(plan[0].action).to.equal('restore-staff');
  });

  it('plans an update for a live Staff record', function() {
    const staffByUser = new Map([[String(userC._id), { user: userC._id, isDeleted: false }]]);
    const plan = planUserActions([userC], staffByUser);
    expect(plan[0].action).to.equal('update-staff');
  });

  it('returns one action per user, in order', function() {
    const plan = planUserActions([userA, userB, userC], new Map());
    expect(plan.map((p) => p.userId)).to.deep.equal([
      'aaaaaaaaaaaaaaaaaaaaaaaa',
      'bbbbbbbbbbbbbbbbbbbbbbbb',
      'cccccccccccccccccccccccc'
    ]);
  });
});
