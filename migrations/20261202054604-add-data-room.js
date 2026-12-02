// The investor data room (decision 0018) is the new permission feature "data_room". The CEO role
// gets every action on it; other roles get it only when the CEO gives it (Settings → Roles).
// The starting investor statuses go into the new `investor_statuses` list, only when it is empty.
// Rules: safe on any amount of data, "down" undoes "up", plain driver only.

const FEATURE = 'data_room';
const ACTIONS = ['view', 'create', 'edit', 'delete', 'export', 'assign', 'approve'];
const STATUSES = ['Invited', 'Opened', 'In talks', 'Meeting', 'Term sheet', 'Invested', 'Passed'];
const keyOf = (name) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');

/** @param {import('mongodb').Db} db */
export async function up(db) {
  const roles = db.collection('roles');
  const ceo = await roles.findOne({ name: 'CEO' });
  if (ceo) {
    const has = new Set(
      (ceo.grants ?? []).filter((grant) => grant.feature === FEATURE).map((grant) => grant.action),
    );
    const missing = ACTIONS.filter((action) => !has.has(action)).map((action) => ({
      feature: FEATURE,
      action,
      scope: 'all',
    }));
    if (missing.length) {
      await roles.updateOne({ _id: ceo._id }, { $push: { grants: { $each: missing } } });
    }
  }

  const statuses = db.collection('investor_statuses');
  if ((await statuses.countDocuments()) === 0) {
    const now = new Date();
    await statuses.insertMany(
      STATUSES.map((name, index) => ({
        name,
        key: keyOf(name),
        order: (index + 1) * 10,
        isActive: true,
        isDefault: index === 0,
        createdAt: now,
        updatedAt: now,
      })),
    );
  }
}

/** @param {import('mongodb').Db} db */
export async function down(db) {
  await db.collection('roles').updateMany({}, { $pull: { grants: { feature: FEATURE } } });
  // The list is removed only while no investor exists that would lose its status.
  if ((await db.collection('data_room_investors').countDocuments()) === 0) {
    await db.collection('investor_statuses').deleteMany({});
  }
}
