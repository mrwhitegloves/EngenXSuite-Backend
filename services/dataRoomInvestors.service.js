import { createHash, randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import { env } from '../config/env.js';
import { writeAudit } from '../lib/audit.js';
import { badRequest, notFound } from '../lib/errors.js';
import { normalizePhone } from '../lib/phone.js';
import { buildFilter, buildSort, runListQuery } from '../lib/queryBuilder.js';
import { isSecretBoxReady, open, seal } from '../lib/secretBox.js';
import {
  DataRoomFile,
  DataRoomInvestor,
  DataRoomPageView,
  DataRoomVisit,
} from '../models/dataRoom.model.js';
import { Role } from '../models/role.model.js';
import { InvestorStatus } from '../models/statusLists.model.js';
import { User } from '../models/user.model.js';
import { announceRoomActivity, readRoomSettings } from './dataRoom.service.js';
import { notify } from './notifications.service.js';

// Investors of the data room and their personal links (decision 0018), the tracking of what
// they read, and the Overview numbers.
// Rules:
// - a link's code is 32 random bytes; the database keeps its SHA-256 hash (to find the
//   investor) and a sealed copy (so the founder can copy the link again), never the plain code;
// - a new link, a renewed or switched-off link and a deleted investor are audited;
// - viewing an investor's reading is not audited (it is our own data about our own room).

const ENTITY = 'data_room_investors';
const DAY_MS = 24 * 60 * 60 * 1000;
// "Viewing now": a heartbeat within this time.
export const LIVE_WINDOW_MS = 60 * 1000;

const SORTS = {
  name: 'name',
  firm: 'firm',
  createdAt: 'createdAt',
  lastSeenAt: 'lastSeenAt',
  totalSeconds: 'totalSeconds',
};

export const hashCode = (code) => createHash('sha256').update(code).digest('hex');
const newCode = () => randomBytes(32).toString('base64url');
export const roomLinkOf = (code) => `${env.APP_URL.replace(/\/$/, '')}/room/${code}`;
const toId = (value) => new mongoose.Types.ObjectId(String(value));

/**
 * Whether a link works now.
 * @returns {'ok' | 'closed' | 'revoked' | 'expired'}
 */
export function linkState(investor, settings, now = new Date()) {
  if (!settings.open) return 'closed';
  if (investor.revokedAt) return 'revoked';
  if (investor.expiresAt && investor.expiresAt <= now) return 'expired';
  return 'ok';
}

function sealedLink(code) {
  return isSecretBoxReady() ? seal(code) : null;
}

/** The link again, from its sealed copy; null when it cannot be opened (no ENCRYPTION_KEY). */
function linkFromSealed(sealed) {
  if (!sealed) return null;
  try {
    return roomLinkOf(open(sealed));
  } catch {
    return null;
  }
}

async function statusMap() {
  const statuses = await InvestorStatus.find().sort({ order: 1 }).lean();
  return new Map(statuses.map((status) => [String(status._id), status]));
}

async function userNames(ids) {
  const list = ids.filter(Boolean);
  if (list.length === 0) return new Map();
  const users = await User.find({ _id: { $in: list } })
    .select('name email')
    .lean();
  return new Map(users.map((user) => [String(user._id), user.name || user.email]));
}

function investorView(investor, { statuses, users, settings, now = new Date() }) {
  const status = statuses.get(String(investor.statusId));
  return {
    id: String(investor._id),
    name: investor.name,
    firm: investor.firm ?? '',
    email: investor.email ?? '',
    phone_number: investor.phone_number ?? '',
    statusId: String(investor.statusId),
    statusName: status?.name ?? '',
    statusColor: status?.color ?? null,
    ownerUserId: investor.ownerUserId ? String(investor.ownerUserId) : null,
    ownerName: investor.ownerUserId ? (users.get(String(investor.ownerUserId)) ?? null) : null,
    notes: investor.notes ?? '',
    level: investor.level,
    linkState: linkState(investor, settings, now),
    linkCreatedAt: investor.linkCreatedAt,
    expiresAt: investor.expiresAt ?? null,
    revokedAt: investor.revokedAt ?? null,
    ndaSignedAt: investor.nda?.acceptedAt ?? null,
    ndaVersion: investor.nda?.version ?? null,
    ndaCurrent: Boolean(investor.nda?.acceptedAt) && investor.nda.version === settings.ndaVersion,
    firstOpenedAt: investor.firstOpenedAt ?? null,
    lastSeenAt: investor.lastSeenAt ?? null,
    isViewingNow: Boolean(
      investor.lastSeenAt && now - new Date(investor.lastSeenAt) < LIVE_WINDOW_MS,
    ),
    totalSeconds: investor.totalSeconds ?? 0,
    visitCount: investor.visitCount ?? 0,
    createdAt: investor.createdAt,
  };
}

async function viewContext(investors) {
  const [statuses, users, settings] = await Promise.all([
    statusMap(),
    userNames([
      ...new Set(
        investors
          .map((investor) => investor.ownerUserId)
          .filter(Boolean)
          .map(String),
      ),
    ]),
    readRoomSettings(),
  ]);
  return { statuses, users, settings };
}

async function assertStatus(statusId) {
  if (statusId && !(await InvestorStatus.exists({ _id: statusId }))) {
    throw badRequest('Choose a status from the list.');
  }
}

async function assertUser(userId) {
  if (userId && !(await User.exists({ _id: userId, status: 'active' }))) {
    throw badRequest('Choose an active person of the team.');
  }
}

function cleanContact(data) {
  const result = { ...data };
  if (data.phone_number !== undefined) {
    const phone = data.phone_number ? normalizePhone(data.phone_number) : '';
    if (data.phone_number && !phone) throw badRequest('Enter a valid phone number.');
    result.phone_number = phone;
  }
  return result;
}

/**
 * @param {object} query  Validated: search, statusId, opened, nda, range/from/to (last seen),
 *                        sort, page, pageSize
 */
export async function listInvestors(query) {
  const extra = [];
  if (query.opened === 'yes') extra.push({ firstOpenedAt: { $ne: null } });
  if (query.opened === 'no') extra.push({ firstOpenedAt: null });
  if (query.nda === 'yes') extra.push({ 'nda.acceptedAt': { $exists: true } });
  if (query.nda === 'no') extra.push({ 'nda.acceptedAt': { $exists: false } });
  const filter = buildFilter({
    equals: { statusId: query.statusId ? toId(query.statusId) : undefined },
    search: { text: query.search, fields: ['name', 'firm', 'email'] },
    dates: { field: 'lastSeenAt', query },
    extra,
  });
  const { rows, pagination } = await runListQuery(DataRoomInvestor, {
    filter,
    sort: buildSort(query.sort, SORTS, '-createdAt'),
    page: query.page,
    pageSize: query.pageSize,
  });
  const context = await viewContext(rows);
  return { items: rows.map((row) => investorView(row, context)), pagination };
}

export async function createInvestor(actor, data, context = {}) {
  const fields = cleanContact(data);
  await assertStatus(fields.statusId);
  await assertUser(fields.ownerUserId);
  const settings = await readRoomSettings();
  const statusId =
    fields.statusId ??
    (await InvestorStatus.findOne({ isDefault: true }).select('_id').lean())?._id ??
    (await InvestorStatus.findOne().sort({ order: 1 }).select('_id').lean())?._id;
  if (!statusId) throw badRequest('Add an investor status in Settings → Statuses first.');

  const now = new Date();
  const expiresAt =
    fields.expiresAt !== undefined
      ? fields.expiresAt
      : settings.defaultLinkDays > 0
        ? new Date(now.getTime() + settings.defaultLinkDays * DAY_MS)
        : null;
  const code = newCode();
  const investor = await DataRoomInvestor.create({
    ...fields,
    statusId,
    expiresAt,
    codeHash: hashCode(code),
    codeSealed: sealedLink(code),
    linkCreatedAt: now,
    createdBy: actor._id,
  });
  await writeAudit({
    actor,
    action: 'data_room.investor_created',
    entityType: ENTITY,
    entityId: investor._id,
    newValue: { name: investor.name, firm: investor.firm, expiresAt },
    requestId: context.requestId,
  });
  announceRoomActivity();
  const view = investorView(investor.toObject(), await viewContext([investor]));
  return { ...view, link: roomLinkOf(code) };
}

async function loadInvestor(investorId) {
  const investor = await DataRoomInvestor.findById(investorId).lean();
  if (!investor) throw notFound('Investor not found');
  return investor;
}

export async function updateInvestor(actor, investorId, changes, context = {}) {
  const before = await loadInvestor(investorId);
  const fields = cleanContact(changes);
  await assertStatus(fields.statusId);
  await assertUser(fields.ownerUserId);
  const after = await DataRoomInvestor.findByIdAndUpdate(
    investorId,
    { $set: fields },
    { returnDocument: 'after' },
  ).lean();
  const oldValue = {};
  const newValue = {};
  for (const [key, value] of Object.entries(fields)) {
    const was = before[key] ?? null;
    const plain = (item) => (item instanceof Date ? item.toISOString() : String(item ?? ''));
    if (plain(was) !== plain(value)) {
      // Notes can be long and personal: the audit says only that they changed.
      oldValue[key] = key === 'notes' ? '(notes)' : was;
      newValue[key] = key === 'notes' ? '(notes changed)' : value;
    }
  }
  if (Object.keys(newValue).length) {
    await writeAudit({
      actor,
      action: 'data_room.investor_updated',
      entityType: ENTITY,
      entityId: investorId,
      oldValue,
      newValue,
      requestId: context.requestId,
    });
  }
  announceRoomActivity();
  return investorView(after, await viewContext([after]));
}

/** The investor's link again (to copy it). */
export async function getInvestorLink(investorId) {
  const investor = await loadInvestor(investorId);
  const link = linkFromSealed(investor.codeSealed);
  if (!link) {
    throw badRequest('This link cannot be shown again. Make a new link with "Renew link".');
  }
  return { link };
}

/** A new code: the old link stops working at once. A switched-off link works again. */
export async function renewInvestorLink(actor, investorId, context = {}) {
  const investor = await loadInvestor(investorId);
  const settings = await readRoomSettings();
  const now = new Date();
  const expired = investor.expiresAt && investor.expiresAt <= now;
  const expiresAt = expired
    ? settings.defaultLinkDays > 0
      ? new Date(now.getTime() + settings.defaultLinkDays * DAY_MS)
      : null
    : (investor.expiresAt ?? null);
  const code = newCode();
  const after = await DataRoomInvestor.findByIdAndUpdate(
    investorId,
    {
      $set: {
        codeHash: hashCode(code),
        codeSealed: sealedLink(code),
        linkCreatedAt: now,
        revokedAt: null,
        expiresAt,
      },
    },
    { returnDocument: 'after' },
  ).lean();
  await writeAudit({
    actor,
    action: 'data_room.link_renewed',
    entityType: ENTITY,
    entityId: investorId,
    newValue: { expiresAt },
    requestId: context.requestId,
  });
  announceRoomActivity();
  return { ...investorView(after, await viewContext([after])), link: roomLinkOf(code) };
}

/** Switch the link off (true) or on again (false). */
export async function setInvestorLinkOff(actor, investorId, off, context = {}) {
  await loadInvestor(investorId);
  const after = await DataRoomInvestor.findByIdAndUpdate(
    investorId,
    { $set: { revokedAt: off ? new Date() : null } },
    { returnDocument: 'after' },
  ).lean();
  await writeAudit({
    actor,
    action: off ? 'data_room.link_revoked' : 'data_room.link_restored',
    entityType: ENTITY,
    entityId: investorId,
    requestId: context.requestId,
  });
  announceRoomActivity();
  return investorView(after, await viewContext([after]));
}

export async function deleteInvestor(actor, investorId, context = {}) {
  const investor = await loadInvestor(investorId);
  await Promise.all([
    DataRoomPageView.deleteMany({ investorId: investor._id }),
    DataRoomVisit.deleteMany({ investorId: investor._id }),
  ]);
  await DataRoomInvestor.deleteOne({ _id: investor._id });
  await writeAudit({
    actor,
    action: 'data_room.investor_deleted',
    entityType: ENTITY,
    entityId: investorId,
    oldValue: { name: investor.name, firm: investor.firm, ndaSignedAt: investor.nda?.acceptedAt },
    requestId: context.requestId,
  });
  announceRoomActivity();
  return { id: String(investorId) };
}

/** Reading per file of a set of page views: seconds, pages read, last seen, per-page seconds. */
async function readingByFile(match) {
  const rows = await DataRoomPageView.aggregate([
    { $match: match },
    {
      $group: {
        _id: { fileId: '$fileId', page: '$page' },
        seconds: { $sum: '$seconds' },
        lastSeenAt: { $max: '$lastSeenAt' },
      },
    },
    { $sort: { '_id.page': 1 } },
    {
      $group: {
        _id: '$_id.fileId',
        seconds: { $sum: '$seconds' },
        lastSeenAt: { $max: '$lastSeenAt' },
        pages: { $push: { page: '$_id.page', seconds: '$seconds' } },
      },
    },
    { $sort: { seconds: -1 } },
  ]);
  const files = await DataRoomFile.find({ _id: { $in: rows.map((row) => row._id) } })
    .select('title pageCount')
    .lean();
  const byId = new Map(files.map((file) => [String(file._id), file]));
  return rows.map((row) => ({
    fileId: String(row._id),
    title: byId.get(String(row._id))?.title ?? 'Deleted file',
    pageCount: byId.get(String(row._id))?.pageCount ?? null,
    seconds: row.seconds,
    pagesRead: row.pages.filter((page) => page.seconds > 0).length,
    lastSeenAt: row.lastSeenAt ?? null,
    pages: row.pages,
  }));
}

/** One investor with the NDA record, visits and reading per file and page. */
export async function getInvestor(investorId) {
  const investor = await loadInvestor(investorId);
  const [context, visits, files] = await Promise.all([
    viewContext([investor]),
    DataRoomVisit.find({ investorId: investor._id }).sort({ startedAt: -1 }).limit(50).lean(),
    readingByFile({ investorId: investor._id }),
  ]);
  return {
    ...investorView(investor, context),
    nda: investor.nda?.acceptedAt
      ? {
          version: investor.nda.version,
          name: investor.nda.name,
          acceptedAt: investor.nda.acceptedAt,
          ip: investor.nda.ip ?? '',
          userAgent: investor.nda.userAgent ?? '',
          text: investor.nda.text ?? '',
        }
      : null,
    visits: visits.map((visit) => ({
      id: String(visit._id),
      startedAt: visit.startedAt,
      lastSeenAt: visit.lastSeenAt,
      seconds: visit.seconds ?? 0,
      ip: visit.ip ?? '',
      userAgent: visit.userAgent ?? '',
    })),
    files,
  };
}

/** Active people of the team, to choose who looks after an investor (names only). */
export async function listTeamPeople() {
  const users = await User.find({ status: 'active' }).select('name email').sort({ name: 1 }).lean();
  return users.map((user) => ({ id: String(user._id), name: user.name || user.email }));
}

/** The numbers of the Overview tab. */
export async function getOverview(now = new Date()) {
  const weekAgo = new Date(now.getTime() - 7 * DAY_MS);
  const liveSince = new Date(now.getTime() - LIVE_WINDOW_MS);
  const [counts] = await DataRoomInvestor.aggregate([
    {
      $group: {
        _id: null,
        invited: { $sum: 1 },
        opened: { $sum: { $cond: [{ $ifNull: ['$firstOpenedAt', false] }, 1, 0] } },
        ndaSigned: { $sum: { $cond: [{ $ifNull: ['$nda.acceptedAt', false] }, 1, 0] } },
        activeThisWeek: { $sum: { $cond: [{ $gte: ['$lastSeenAt', weekAgo] }, 1, 0] } },
        totalSeconds: { $sum: '$totalSeconds' },
      },
    },
  ]);
  const totals = counts ?? {
    invited: 0,
    opened: 0,
    ndaSigned: 0,
    activeThisWeek: 0,
    totalSeconds: 0,
  };

  const [statuses, byStatus, live, hot, topFiles, recent] = await Promise.all([
    InvestorStatus.find().sort({ order: 1 }).lean(),
    DataRoomInvestor.aggregate([{ $group: { _id: '$statusId', count: { $sum: 1 } } }]),
    DataRoomInvestor.find({ lastSeenAt: { $gte: liveSince } })
      .select('name firm')
      .sort({ lastSeenAt: -1 })
      .limit(20)
      .lean(),
    DataRoomVisit.aggregate([
      { $match: { startedAt: { $gte: weekAgo } } },
      { $group: { _id: '$investorId', seconds: { $sum: '$seconds' }, visits: { $sum: 1 } } },
      { $match: { seconds: { $gt: 0 } } },
      { $sort: { seconds: -1 } },
      { $limit: 5 },
    ]),
    DataRoomPageView.aggregate([
      {
        $group: {
          _id: '$fileId',
          seconds: { $sum: '$seconds' },
          investors: { $addToSet: '$investorId' },
        },
      },
      { $sort: { seconds: -1 } },
      { $limit: 5 },
    ]),
    DataRoomVisit.find().sort({ startedAt: -1 }).limit(10).lean(),
  ]);

  const investorIds = [...hot.map((row) => row._id), ...recent.map((visit) => visit.investorId)];
  const [investors, files] = await Promise.all([
    DataRoomInvestor.find({ _id: { $in: investorIds } })
      .select('name firm')
      .lean(),
    DataRoomFile.find({ _id: { $in: topFiles.map((row) => row._id) } })
      .select('title')
      .lean(),
  ]);
  const investorById = new Map(investors.map((investor) => [String(investor._id), investor]));
  const fileById = new Map(files.map((file) => [String(file._id), file]));
  const counted = new Map(byStatus.map((row) => [String(row._id), row.count]));
  const who = (id) => ({
    investorId: String(id),
    name: investorById.get(String(id))?.name ?? 'Deleted investor',
    firm: investorById.get(String(id))?.firm ?? '',
  });

  return {
    invited: totals.invited,
    opened: totals.opened,
    ndaSigned: totals.ndaSigned,
    activeThisWeek: totals.activeThisWeek,
    totalSeconds: totals.totalSeconds,
    averageSeconds: totals.opened ? Math.round(totals.totalSeconds / totals.opened) : 0,
    viewingNow: live.map((investor) => ({
      investorId: String(investor._id),
      name: investor.name,
      firm: investor.firm ?? '',
    })),
    funnel: statuses.map((status) => ({
      statusId: String(status._id),
      name: status.name,
      color: status.color ?? null,
      count: counted.get(String(status._id)) ?? 0,
    })),
    hotInvestors: hot.map((row) => ({ ...who(row._id), seconds: row.seconds, visits: row.visits })),
    topFiles: topFiles.map((row) => ({
      fileId: String(row._id),
      title: fileById.get(String(row._id))?.title ?? 'Deleted file',
      seconds: row.seconds,
      investors: row.investors.length,
    })),
    recentVisits: recent.map((visit) => ({
      id: String(visit._id),
      ...who(visit.investorId),
      startedAt: visit.startedAt,
      seconds: visit.seconds ?? 0,
    })),
  };
}

/**
 * Tell the people who look after the room (everyone with data_room "view") and the investor's
 * own person. Once per investor and kind (dedupeKey).
 */
export async function notifyRoomWatchers(investor, { type, title, body }) {
  const roles = await Role.find({
    grants: { $elemMatch: { feature: 'data_room', action: 'view' } },
  })
    .select('_id')
    .lean();
  const users = await User.find({
    roleId: { $in: roles.map((role) => role._id) },
    status: 'active',
  })
    .select('_id')
    .lean();
  const ids = new Set(users.map((user) => String(user._id)));
  if (investor.ownerUserId) ids.add(String(investor.ownerUserId));
  for (const userId of ids) {
    await notify({
      userId,
      type,
      title,
      body,
      link: `/data-room/investors/${investor._id}`,
      dedupeKey: `${type}:${investor._id}:${investor.linkCreatedAt?.getTime?.() ?? ''}`,
    });
  }
}
