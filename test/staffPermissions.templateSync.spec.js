import { expect } from 'chai';
import { startTestDB, stopTestDB } from './setup.js';
import User from '../src/models/user.model.js';
import Staff from '../src/models/staff.model.js';
import Permission from '../src/models/permission.model.js';
import RoleTemplate from '../src/models/roleTemplate.model.js';
import { staffHasPermission, grantTemplatePermissionsToStaff } from '../src/utils/staffPermissions.js';

const uniq = () => `${Date.now()}${Math.floor(Math.random() * 100000)}`;

const makePermission = (resource, action) =>
  Permission.create({ key: `${resource}.${action}`, name: `${resource}.${action}`, resource, action, isActive: true });

const makeStaff = async (name, { roleTemplate = null, permissions = [], isDeleted = false } = {}) => {
  const user = await User.create({ role: 'staff', status: 'active', phone: `+1560${uniq().slice(-9)}` });
  return Staff.create({ user: user._id, name, roleTemplate, permissions, isDeleted });
};

describe('grantTemplatePermissionsToStaff', function () {
  before(startTestDB);
  after(stopTestDB);

  afterEach(async function () {
    await Promise.all([
      User.deleteMany({}),
      Staff.deleteMany({}),
      Permission.deleteMany({}),
      RoleTemplate.deleteMany({}),
    ]);
  });

  it('adds template permissions missing from staff on that template', async function () {
    const existing = await makePermission('booking', 'read');
    const added = await makePermission('master-data', 'read');
    const template = await RoleTemplate.create({
      templateName: `Ops ${uniq()}`,
      description: 'Ops',
      permissions: [existing._id, added._id],
    });
    const staff = await makeStaff('Ops Staff', { roleTemplate: template._id, permissions: [existing._id] });

    const modified = await grantTemplatePermissionsToStaff(template._id, template.permissions);

    const refreshed = await Staff.findById(staff._id).lean();
    expect(modified).to.equal(1);
    expect(refreshed.permissions.map(String)).to.have.members([String(existing._id), String(added._id)]);
  });

  it('preserves permissions that were assigned manually to staff', async function () {
    const templatePerm = await makePermission('booking', 'read');
    const manualPerm = await makePermission('driver', 'approve');
    const template = await RoleTemplate.create({
      templateName: `Sales ${uniq()}`,
      description: 'Sales',
      permissions: [templatePerm._id],
    });
    const staff = await makeStaff('Sales Staff', { roleTemplate: template._id, permissions: [manualPerm._id] });

    await grantTemplatePermissionsToStaff(template._id, template.permissions);

    const refreshed = await Staff.findById(staff._id).lean();
    expect(refreshed.permissions.map(String)).to.have.members([String(manualPerm._id), String(templatePerm._id)]);
  });

  it('leaves staff on other templates and soft-deleted staff on the same template untouched', async function () {
    const templatePerm = await makePermission('master-data', 'read');
    const template = await RoleTemplate.create({
      templateName: `Target ${uniq()}`,
      description: 'Target',
      permissions: [templatePerm._id],
    });
    const otherTemplate = await RoleTemplate.create({
      templateName: `Other ${uniq()}`,
      description: 'Other',
      permissions: [],
    });
    const otherStaff = await makeStaff('Other Template Staff', { roleTemplate: otherTemplate._id });
    const deletedStaff = await makeStaff('Deleted Staff', { roleTemplate: template._id, isDeleted: true });

    await grantTemplatePermissionsToStaff(template._id, template.permissions);

    const refreshedOther = await Staff.findById(otherStaff._id).lean();
    const refreshedDeleted = await Staff.findById(deletedStaff._id).lean();
    expect(refreshedOther.permissions).to.have.length(0);
    expect(refreshedDeleted.permissions).to.have.length(0);
  });

  it('does not duplicate permissions when run twice', async function () {
    const templatePerm = await makePermission('master-data', 'read');
    const template = await RoleTemplate.create({
      templateName: `Idem ${uniq()}`,
      description: 'Idempotent',
      permissions: [templatePerm._id],
    });
    const staff = await makeStaff('Repeat Staff', { roleTemplate: template._id });

    await grantTemplatePermissionsToStaff(template._id, template.permissions);
    const secondModified = await grantTemplatePermissionsToStaff(template._id, template.permissions);

    const refreshed = await Staff.findById(staff._id).lean();
    expect(refreshed.permissions).to.have.length(1);
    expect(secondModified).to.equal(0);
  });

  it('makes staffHasPermission return true for the granted permission', async function () {
    const templatePerm = await makePermission('master-data', 'read');
    const template = await RoleTemplate.create({
      templateName: `Access ${uniq()}`,
      description: 'Access',
      permissions: [templatePerm._id],
    });
    const staff = await makeStaff('Access Staff', { roleTemplate: template._id });
    expect(await staffHasPermission(staff.user, 'master-data', 'read')).to.equal(false);

    await grantTemplatePermissionsToStaff(template._id, template.permissions);

    expect(await staffHasPermission(staff.user, 'master-data', 'read')).to.equal(true);
  });

  it('returns 0 without writing when the permission list is empty', async function () {
    const template = await RoleTemplate.create({
      templateName: `Empty ${uniq()}`,
      description: 'Empty',
      permissions: [],
    });
    await makeStaff('Empty Staff', { roleTemplate: template._id });

    expect(await grantTemplatePermissionsToStaff(template._id, [])).to.equal(0);
  });
});
