import { writeAudit } from '../lib/audit.js';
import { conflict, createAppError, forbidden, notFound } from '../lib/errors.js';
import {
  DataRoomFile,
  DataRoomInvestor,
  DataRoomPageView,
  DataRoomSection,
  DataRoomVisit,
} from '../models/dataRoom.model.js';
import { InvestorStatus } from '../models/statusLists.model.js';
import {
  announceRoomActivity,
  customersForInvestors,
  ndaTextOf,
  readRoomSettings,
  watermarkedPdf,
} from './dataRoom.service.js';
import {
  LIVE_WINDOW_MS,
  hashCode,
  linkState,
  notifyRoomWatchers,
} from './dataRoomInvestors.service.js';
import { getBranding } from './settings.service.js';

// What an investor sees through their personal link (no sign-in; decision 0018).
// Rules:
// - the code in the link is the only key: unknown → 404, switched off / ended / room closed → 410;
// - before the CURRENT NDA version is signed, nothing of the room is sent (not even section
//   names); only the NDA text;
// - files are sent only through fileForInvestor(): checked on every request, watermarked with
//   the investor's name, never a storage link;
// - the customer-name switch decides which customer face and which file versions are sent.

const CLOSED_MESSAGES = {
  closed: 'This data room is closed at the moment.',
  revoked: 'This link has been switched off.',
  expired: 'This link has expired.',
};
const MAX_BEAT_SECONDS = 30;

async function linkClosedError(state) {
  const { companyName } = await getBranding();
  return createAppError(
    'LINK_CLOSED',
    410,
    `${CLOSED_MESSAGES[state]} Please contact ${companyName} for access.`,
    { state },
  );
}

/** The investor of a code, with the room settings. Throws unless the link works now. */
async function resolve(code) {
  const investor = await DataRoomInvestor.findOne({ codeHash: hashCode(code) }).lean();
  if (!investor) {
    throw notFound('This link does not work. Check it, or ask the person who sent it to you.');
  }
  const settings = await readRoomSettings();
  const state = linkState(investor, settings);
  if (state !== 'ok') throw await linkClosedError(state);
  return { investor, settings };
}

const ndaIsSigned = (investor, settings) =>
  Boolean(investor.nda?.acceptedAt) && investor.nda.version === settings.ndaVersion;

/** Like resolve(), and the current NDA must be signed. */
async function resolveSigned(code) {
  const found = await resolve(code);
  if (!ndaIsSigned(found.investor, found.settings)) {
    throw forbidden('Please read and accept the confidentiality agreement first.');
  }
  return found;
}

/** A first opening moves an investor who is still "Invited" to "Opened". */
async function markFirstOpen(investor) {
  const now = new Date();
  const updated = await DataRoomInvestor.findOneAndUpdate(
    { _id: investor._id, firstOpenedAt: null },
    { $set: { firstOpenedAt: now } },
    { returnDocument: 'after' },
  ).lean();
  if (!updated) return; // opened before
  const [invited, opened] = await Promise.all([
    InvestorStatus.findOne({ key: 'invited' }).select('_id').lean(),
    InvestorStatus.findOne({ key: 'opened', isActive: true }).select('_id').lean(),
  ]);
  if (invited && opened && String(updated.statusId) === String(invited._id)) {
    await DataRoomInvestor.updateOne({ _id: investor._id }, { $set: { statusId: opened._id } });
  }
  announceRoomActivity();
  await notifyRoomWatchers(updated, {
    type: 'data_room_opened',
    title: `${investor.name} opened the data room link`,
    body: investor.firm || undefined,
  });
}

/**
 * The first answer for a link: who it is for and, when needed, the NDA to sign.
 * A link that does not work answers with the reason (404 / 410).
 */
export async function openRoom(code) {
  const { investor, settings } = await resolve(code);
  await markFirstOpen(investor);
  const { companyName } = await getBranding();
  const signed = ndaIsSigned(investor, settings);
  return {
    companyName,
    investorName: investor.name,
    firm: investor.firm ?? '',
    ndaSigned: signed,
    nda: signed ? null : { version: settings.ndaVersion, text: await ndaTextOf(settings) },
  };
}

/**
 * The investor agrees to the NDA: name typed, box ticked. The text they saw is kept with the
 * record. A newer NDA than the one on their screen is refused (they must read it again).
 */
export async function acceptNda(code, { name, version }, meta) {
  const { investor, settings } = await resolve(code);
  if (version !== settings.ndaVersion) {
    throw conflict('The agreement was changed a moment ago. Please read it again.');
  }
  const nda = {
    version,
    text: await ndaTextOf(settings),
    name,
    acceptedAt: new Date(),
    ip: meta.ip?.slice(0, 64),
    userAgent: meta.userAgent?.slice(0, 400),
  };
  await DataRoomInvestor.updateOne({ _id: investor._id }, { $set: { nda } });
  await writeAudit({
    actor: null,
    action: 'data_room.nda_signed',
    entityType: 'data_room_investors',
    entityId: investor._id,
    newValue: { name, version, ip: nda.ip },
  });
  announceRoomActivity();
  await notifyRoomWatchers(investor, {
    type: 'data_room_nda_signed',
    title: `${investor.name} signed the data room NDA`,
    body: `Signed as "${name}"${investor.firm ? `, ${investor.firm}` : ''}.`,
  });
  return { ndaSigned: true };
}

/** A new sitting in the room; its id goes with every heartbeat. */
export async function startVisit(code, meta) {
  const { investor } = await resolveSigned(code);
  const now = new Date();
  const visit = await DataRoomVisit.create({
    investorId: investor._id,
    startedAt: now,
    lastSeenAt: now,
    ip: meta.ip?.slice(0, 64),
    userAgent: meta.userAgent?.slice(0, 400),
  });
  await DataRoomInvestor.updateOne(
    { _id: investor._id },
    { $set: { lastSeenAt: now }, $inc: { visitCount: 1 } },
  );
  announceRoomActivity();
  return { visitId: String(visit._id) };
}

/** May this investor see this file now? (Section and file shown, level, names switch.) */
function fileIsVisible(file, sectionsById, investor, settings) {
  const section = sectionsById.get(String(file.sectionId));
  if (!section || section.hidden || section.level > investor.level) return false;
  if (file.hidden || file.level > investor.level) return false;
  if (file.customerNames === 'named') return settings.showCustomerNames;
  if (file.customerNames === 'anonymous') return !settings.showCustomerNames;
  return true;
}

async function visibleSections(investor, settings) {
  const [sections, files] = await Promise.all([
    DataRoomSection.find({ hidden: false, level: { $lte: investor.level } })
      .sort({ order: 1, _id: 1 })
      .lean(),
    DataRoomFile.find({ hidden: false, level: { $lte: investor.level } })
      .sort({ order: 1, _id: 1 })
      .lean(),
  ]);
  const sectionsById = new Map(sections.map((section) => [String(section._id), section]));
  const shown = files.filter((file) => fileIsVisible(file, sectionsById, investor, settings));
  return sections
    .map((section) => ({
      id: String(section._id),
      title: section.title,
      description: section.description ?? '',
      files: shown
        .filter((file) => String(file.sectionId) === String(section._id))
        .map((file) => ({
          id: String(file._id),
          title: file.title,
          description: file.description ?? '',
          pageCount: file.pageCount,
        })),
    }))
    .filter((section) => section.files.length > 0);
}

/** Everything of the room this investor may see now. */
export async function getRoomContent(code) {
  const { investor, settings } = await resolveSigned(code);
  const { companyName } = await getBranding();
  const [sections, customers] = await Promise.all([
    visibleSections(investor, settings),
    customersForInvestors(settings.showCustomerNames),
  ]);
  return {
    version: settings.version,
    companyName,
    investorName: investor.name,
    firm: investor.firm ?? '',
    welcomeNote: settings.welcomeNote ?? '',
    highlights: settings.highlights ?? [],
    videoLinks: settings.videoLinks ?? [],
    watermarkText: settings.watermarkText,
    showCustomerNames: settings.showCustomerNames,
    sections,
    customers,
  };
}

/** Asked every few seconds by an open page: has anything changed? */
export async function getRoomState(code) {
  const { investor, settings } = await resolve(code);
  return { version: settings.version, ndaSigned: ndaIsSigned(investor, settings) };
}

/** The watermarked PDF of one file, for this investor only. */
export async function fileForInvestor(code, fileId) {
  const { investor, settings } = await resolveSigned(code);
  const file = await DataRoomFile.findById(fileId).lean();
  const section = file ? await DataRoomSection.findById(file.sectionId).lean() : null;
  const sectionsById = new Map(section ? [[String(section._id), section]] : []);
  if (!file || !fileIsVisible(file, sectionsById, investor, settings)) {
    throw notFound('This file is not available.');
  }
  return watermarkedPdf(file, {
    name: investor.name,
    firm: investor.firm,
    watermarkText: settings.watermarkText,
  });
}

/**
 * The heartbeat of an open page (every 15 seconds while it is visible): adds the seconds to the
 * visit, the investor and, when a file is open, that page of that file.
 */
export async function recordBeat(code, { visitId, fileId, page, seconds }) {
  const { investor, settings } = await resolveSigned(code);
  const visit = await DataRoomVisit.findOne({ _id: visitId, investorId: investor._id }).lean();
  if (!visit) throw notFound('Visit not found');
  const add = Math.max(0, Math.min(MAX_BEAT_SECONDS, Math.round(seconds)));
  const now = new Date();

  await DataRoomVisit.updateOne(
    { _id: visit._id },
    { $set: { lastSeenAt: now }, $inc: { seconds: add } },
  );
  await DataRoomInvestor.updateOne(
    { _id: investor._id },
    { $set: { lastSeenAt: now }, $inc: { totalSeconds: add } },
  );

  if (fileId && page) {
    const file = await DataRoomFile.findById(fileId).lean();
    const section = file ? await DataRoomSection.findById(file.sectionId).lean() : null;
    const sectionsById = new Map(section ? [[String(section._id), section]] : []);
    if (
      file &&
      page <= file.pageCount &&
      fileIsVisible(file, sectionsById, investor, settings) &&
      add > 0
    ) {
      await DataRoomPageView.updateOne(
        { visitId: visit._id, fileId: file._id, page },
        {
          $setOnInsert: { investorId: investor._id },
          $set: { lastSeenAt: now },
          $inc: { seconds: add },
        },
        { upsert: true },
      );
    }
  }

  // The admin screens refresh when someone starts being "live" again, not on every beat.
  const wasLive = investor.lastSeenAt && now - new Date(investor.lastSeenAt) < LIVE_WINDOW_MS;
  if (!wasLive) announceRoomActivity();
  return { ok: true, version: settings.version };
}
