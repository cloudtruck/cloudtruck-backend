import connectDB from '../config/database.js';
import mongoose from 'mongoose';
import User, { USER_PHONE_ROLE_INDEX, USER_EMAIL_ROLE_INDEX } from '../models/user.model.js';
import logger from '../utils/logger.js';

// Usage: node src/scripts/migrate-user-phone-role-index.js [--dry-run (default) | --apply]
const apply = process.argv.includes('--apply');

const findDuplicates = (field) =>
  User.aggregate([
    { $match: { isDeleted: false, [field]: { $type: 'string' } } },
    { $group: { _id: { [field]: `$${field}`, role: '$role' }, count: { $sum: 1 }, ids: { $push: '$_id' } } },
    { $match: { count: { $gt: 1 } } }
  ]);

const main = async () => {
  await connectDB();
  const coll = User.collection;

  const [phoneDups, emailDups] = await Promise.all([findDuplicates('phone'), findDuplicates('email')]);
  logger.info(`Duplicate (phone, role) groups: ${phoneDups.length}; (email, role) groups: ${emailDups.length}`);
  if (phoneDups.length || emailDups.length) {
    console.dir({ phoneDups, emailDups }, { depth: 5 });
    if (apply) {
      logger.error('Aborting --apply: resolve duplicates first');
      await mongoose.connection.close();
      process.exit(1);
    }
  }

  const existing = new Set((await coll.indexes()).map((i) => i.name));
  for (const n of ['phone_1', 'email_1']) {
    logger.info(`Old index ${n}: ${existing.has(n) ? 'present (will drop)' : 'not present (skip)'}`);
  }
  const toDrop = ['phone_1', 'email_1'].filter((n) => existing.has(n));
  const toCreate = [USER_PHONE_ROLE_INDEX, USER_EMAIL_ROLE_INDEX].filter(
    (i) => !existing.has(Object.entries(i.key).map(([k, v]) => `${k}_${v}`).join('_'))
  );

  logger.info(`Indexes to drop: ${toDrop.join(', ') || 'none'}`);
  logger.info(`Indexes to create: ${toCreate.map((i) => JSON.stringify(i.key)).join(', ') || 'none'}`);

  if (!apply) {
    logger.info('Dry run only. Re-run with --apply to make changes.');
  } else {
    for (const name of toDrop) {
      await coll.dropIndex(name);
      logger.info(`Dropped index ${name}`);
    }
    for (const { key, options } of toCreate) {
      await coll.createIndex(key, options);
      logger.info(`Created index ${JSON.stringify(key)}`);
    }
  }

  await mongoose.connection.close();
  process.exit(0);
};

main().catch((err) => {
  logger.error('Migration failed:', err);
  process.exit(1);
});
