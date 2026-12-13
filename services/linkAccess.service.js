import { Link } from '../models/link.model.js';
import { LinkAccess, LinkVisit } from '../models/linkAccess.model.js';
import { writeAudit } from '../lib/audit.js';
import { conflict, createAppError, notFound } from '../lib/errors.js';
import { buildFilter, buildSort, runListQuery } from '../lib/queryBuilder.js';
import { isSecretBoxReady, open, seal } from '../lib/secretBox.js';

// The login ids of our software links, managed on the Links screen (docs/LINK_LOGIN.md).
// Rules:
// - a login id belongs to ONE link and one named partner or client;
// - the password is sealed when saved; the team sees it here to send it to the partner;
// - passwords never go into the audit log.
// The software's side (checking a login, recording a visit) is linkGate.service.js.

const ACCESS_SORTS = {
  name: 'name',
  createdAt: 'createdAt',
  lastOpenedAt: 'lastOpenedAt',
  openCount: 'openCount',
};

function sealPassword(password) {
  if (!isSecretBoxReady()) {
    throw createAppError(
      'NOT_CONFIGURED',
      503,
      'Secure storage for passwords is not set up (ENCRYPTION_KEY).',
    );
  }
  return seal(password);
}

/** The saved password, or '' when it was sealed with another key. */
export function openPassword(access) {
  try {
    return open(access.passwordSealed);
  } catch {
    return '';
  }
}

const toAccessView = (access) => ({
  id: String(access._id),
  name: access.name,
  kind: access.kind,
  loginId: access.loginId,
  password: openPassword(access),
  isActive: access.isActive,
  openCount: access.openCount,
  lastOpenedAt: access.lastOpenedAt,
  createdAt: access.createdAt,
});

const toVisitView = (visit) => ({
  id: String(visit._id),
  accessId: visit.accessId ? String(visit.accessId) : null,
  name: visit.name,
  loginId: visit.loginId,
  result: visit.result,
  ip: visit.ip,
  place: visit.place,
  userAgent: visit.userAgent,
  times: visit.times,
  firstAt: visit.createdAt,
  lastAt: visit.lastSeenAt,
});

async function checkLink(linkId) {
  if (!(await Link.exists({ _id: linkId }))) throw notFound('Link not found');
}

async function checkLoginIdIsFree(linkId, loginId, exceptId) {
  const taken = await LinkAccess.findOne({ linkId, loginId }).select('_id').lean();
  if (taken && String(taken._id) !== String(exceptId)) {
    throw conflict('This login ID is already used for this link.');
  }
}

export async function listAccesses(linkId, query) {
  await checkLink(linkId);
  const { rows, pagination } = await runListQuery(LinkAccess, {
    filter: buildFilter({
      scope: { linkId },
      search: { text: query.search, fields: ['name', 'loginId'] },
    }),
    sort: buildSort(query.sort, ACCESS_SORTS, 'name'),
    page: query.page,
    pageSize: query.pageSize,
  });
  return { items: rows.map(toAccessView), pagination };
}

export async function createAccess(actor, linkId, { password, ...data }, context = {}) {
  await checkLink(linkId);
  await checkLoginIdIsFree(linkId, data.loginId);
  const access = await LinkAccess.create({
    ...data,
    linkId,
    passwordSealed: sealPassword(password),
    createdBy: actor._id,
    updatedBy: actor._id,
  });
  await writeAudit({
    actor,
    action: 'link_access.created',
    entityType: 'link_accesses',
    entityId: access._id,
    newValue: { linkId, ...data },
    requestId: context.requestId,
  });
  return toAccessView(access.toObject());
}

export async function updateAccess(actor, { linkId, accessId }, changes, context = {}) {
  const before = await LinkAccess.findOne({ _id: accessId, linkId }).lean();
  if (!before) throw notFound('Login not found');
  const { password, ...fields } = changes;
  if (fields.loginId) await checkLoginIdIsFree(linkId, fields.loginId, accessId);
  const set = { ...fields, updatedBy: actor._id };
  // A new seal signs out everybody who uses this login, so only a really new password gets one.
  const isNewPassword = password !== undefined && password !== openPassword(before);
  if (isNewPassword) set.passwordSealed = sealPassword(password);
  const after = await LinkAccess.findByIdAndUpdate(
    accessId,
    { $set: set },
    { returnDocument: 'after' },
  ).lean();
  await writeAudit({
    actor,
    action: 'link_access.updated',
    entityType: 'link_accesses',
    entityId: accessId,
    oldValue: Object.fromEntries(Object.keys(fields).map((key) => [key, before[key]])),
    newValue: { ...fields, ...(isNewPassword ? { passwordChanged: true } : {}) },
    requestId: context.requestId,
  });
  return toAccessView(after);
}

/** Remove a login. What it opened stays in the visits, under the name it had. */
export async function deleteAccess(actor, { linkId, accessId }, context = {}) {
  const access = await LinkAccess.findOneAndDelete({ _id: accessId, linkId }).lean();
  if (!access) throw notFound('Login not found');
  await writeAudit({
    actor,
    action: 'link_access.deleted',
    entityType: 'link_accesses',
    entityId: accessId,
    oldValue: { linkId, name: access.name, loginId: access.loginId },
    requestId: context.requestId,
  });
  return { id: accessId };
}

/** Who opened ONE link, newest first. */
export async function listVisits(linkId, query) {
  await checkLink(linkId);
  const { rows, pagination } = await runListQuery(LinkVisit, {
    filter: buildFilter({
      scope: { linkId },
      equals: { accessId: query.accessId, result: query.result },
      search: {
        text: query.search,
        fields: ['name', 'loginId', 'ip', 'place.city', 'place.region', 'place.country'],
      },
      dates: { field: 'lastSeenAt', query },
    }),
    sort: { lastSeenAt: -1, _id: 1 },
    page: query.page,
    pageSize: query.pageSize,
  });
  return { items: rows.map(toVisitView), pagination };
}
