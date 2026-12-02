import { randomBytes } from 'node:crypto';
import { SOCKET_EVENTS } from '../constants/socketEvents.js';
import { emitToAll } from '../infra/realtime.js';
import { deleteObject, isStorageConfigured, readObject, uploadObject } from '../infra/storage.js';
import { diffFields, writeAudit } from '../lib/audit.js';
import { badRequest, conflict, createAppError, notFound } from '../lib/errors.js';
import { stampWatermark, toStoredPdf } from '../lib/pdfTools.js';
import { Account } from '../models/account.model.js';
import {
  DataRoomCustomer,
  DataRoomFile,
  DataRoomPageView,
  DataRoomSection,
  DataRoomSettings,
} from '../models/dataRoom.model.js';
import { getBranding } from './settings.service.js';

// The investor data room: its settings, sections, files and customers (decision 0018,
// docs/DATA_ROOM.md). Investors and their links: dataRoomInvestors.service.js. What an investor
// sees through their link: dataRoomPublic.service.js.
// Rules:
// - every change an open investor page must redraw for raises `settings.version` (touchRoom());
// - files are stored as PDF under data-room/files/ in the private bucket and are only ever sent
//   through the server, watermarked; never as a signed S3 link;
// - the customer-name switch is its own permission ("approve") and always audited.

const ENTITY = 'data_room';

// {company} is replaced with the company name (Settings → Branding) when the NDA is shown.
export const DEFAULT_NDA_TEXT = `CONFIDENTIALITY AGREEMENT (NON-DISCLOSURE)

By clicking "I agree" you ("the Recipient") accept the following terms with {company} ("the Company").

1. Confidential Information. Everything shown in this data room, including documents, numbers, plans, customer information, technology and any discussion about it, is confidential information of the Company.

2. Purpose. The Recipient will use the confidential information only to evaluate a possible investment in the Company, and for no other purpose.

3. No disclosure. The Recipient will not share, copy, forward, photograph, record or publish the confidential information, in whole or in part, except to their own partners and advisers who need it for the same purpose and who are bound by the same duty of confidentiality.

4. No contact. The Recipient will not contact the Company's customers, employees or partners named in this data room without the Company's written permission.

5. Return and deletion. On the Company's request the Recipient will delete any notes or copies made from the confidential information.

6. Duration. These obligations last for three (3) years from the date of acceptance, whether or not an investment is made.

7. No obligation. Nothing here obliges either side to make or accept an investment.

8. Law. This agreement is governed by the laws of India. The courts of the Company's registered office have jurisdiction.

The Recipient's name, the time of acceptance and the device used are recorded.`;

const SETTINGS_DEFAULTS = { key: 'main', ndaText: DEFAULT_NDA_TEXT };

/** The room's settings document, made with the defaults the first time it is needed. */
export async function readRoomSettings() {
  const found = await DataRoomSettings.findOne({ key: 'main' }).lean();
  if (found) return found;
  try {
    return (await DataRoomSettings.create(SETTINGS_DEFAULTS)).toObject();
  } catch (error) {
    if (error?.code === 11000) return DataRoomSettings.findOne({ key: 'main' }).lean();
    throw error;
  }
}

/** Something investors may see changed: raise the version and tell the admin screens. */
export async function touchRoom() {
  await readRoomSettings();
  await DataRoomSettings.updateOne({ key: 'main' }, { $inc: { version: 1 } });
  emitToAll(SOCKET_EVENTS.dataRoomChanged);
}

/** Tell the admin screens only (an investor read something; nothing for investors to redraw). */
export function announceRoomActivity() {
  emitToAll(SOCKET_EVENTS.dataRoomChanged);
}

/** The NDA as shown: {company} filled in. */
export async function ndaTextOf(settings) {
  const { companyName } = await getBranding();
  return (settings.ndaText || DEFAULT_NDA_TEXT).replaceAll('{company}', companyName);
}

function settingsView(settings) {
  return {
    open: settings.open,
    showCustomerNames: settings.showCustomerNames,
    namesChangedAt: settings.namesChangedAt ?? null,
    ndaText: settings.ndaText || DEFAULT_NDA_TEXT,
    ndaVersion: settings.ndaVersion,
    welcomeNote: settings.welcomeNote ?? '',
    highlights: settings.highlights ?? [],
    videoLinks: settings.videoLinks ?? [],
    defaultLinkDays: settings.defaultLinkDays,
    watermarkText: settings.watermarkText,
    version: settings.version,
    updatedAt: settings.updatedAt,
  };
}

export async function getRoomSettings() {
  return settingsView(await readRoomSettings());
}

/**
 * Change the room's settings (not the names switch: setCustomerNames()). A changed NDA text is a
 * new NDA version: every investor must agree again.
 */
export async function updateRoomSettings(actor, changes, context = {}) {
  const before = await readRoomSettings();
  const set = { ...changes };
  const ndaChanged =
    changes.ndaText !== undefined && changes.ndaText !== (before.ndaText || DEFAULT_NDA_TEXT);
  if (ndaChanged) set.ndaVersion = (before.ndaVersion ?? 1) + 1;
  else delete set.ndaText;

  const after = await DataRoomSettings.findOneAndUpdate(
    { key: 'main' },
    { $set: set, $inc: { version: 1 } },
    { returnDocument: 'after' },
  ).lean();

  const compare = (value) => (Array.isArray(value) ? JSON.stringify(value) : value);
  const { oldValue, newValue, changed } = diffFields(
    Object.fromEntries(Object.keys(changes).map((key) => [key, compare(before[key])])),
    Object.fromEntries(Object.entries(changes).map(([key, value]) => [key, compare(value)])),
  );
  if (changed) {
    // The NDA text itself is long: the audit keeps the version numbers.
    if ('ndaText' in newValue) {
      oldValue.ndaText = `version ${before.ndaVersion ?? 1}`;
      newValue.ndaText = ndaChanged ? `version ${after.ndaVersion}` : oldValue.ndaText;
    }
    await writeAudit({
      actor,
      action: 'data_room.settings_changed',
      entityType: ENTITY,
      entityId: after._id,
      oldValue,
      newValue,
      requestId: context.requestId,
    });
  }
  emitToAll(SOCKET_EVENTS.dataRoomChanged);
  return settingsView(after);
}

/** The customer-name switch. Open investor pages show the change within seconds. */
export async function setCustomerNames(actor, show, context = {}) {
  const before = await readRoomSettings();
  const after = await DataRoomSettings.findOneAndUpdate(
    { key: 'main' },
    {
      $set: { showCustomerNames: show, namesChangedAt: new Date(), namesChangedBy: actor._id },
      $inc: { version: 1 },
    },
    { returnDocument: 'after' },
  ).lean();
  await writeAudit({
    actor,
    action: show ? 'data_room.customer_names_shown' : 'data_room.customer_names_hidden',
    entityType: ENTITY,
    entityId: after._id,
    oldValue: { showCustomerNames: before.showCustomerNames },
    newValue: { showCustomerNames: show },
    requestId: context.requestId,
  });
  emitToAll(SOCKET_EVENTS.dataRoomChanged);
  return settingsView(after);
}

// ---------------------------------------------------------------- sections and files

function fileView(file) {
  return {
    id: String(file._id),
    sectionId: String(file.sectionId),
    title: file.title,
    description: file.description ?? '',
    originalName: file.originalName ?? '',
    size: file.size,
    pageCount: file.pageCount,
    order: file.order,
    level: file.level,
    hidden: file.hidden,
    customerNames: file.customerNames,
    createdAt: file.createdAt,
    updatedAt: file.updatedAt,
  };
}

const sectionView = (section, files = []) => ({
  id: String(section._id),
  title: section.title,
  description: section.description ?? '',
  order: section.order,
  level: section.level,
  hidden: section.hidden,
  files: files.map(fileView),
});

/** Every section in order with its files in order (the Content tab). */
export async function listSections() {
  const [sections, files] = await Promise.all([
    DataRoomSection.find().sort({ order: 1, _id: 1 }).lean(),
    DataRoomFile.find().sort({ order: 1, _id: 1 }).lean(),
  ]);
  return sections.map((section) =>
    sectionView(
      section,
      files.filter((file) => String(file.sectionId) === String(section._id)),
    ),
  );
}

const nextOrder = async (model, filter = {}) => {
  const last = await model.findOne(filter).sort({ order: -1 }).select('order').lean();
  return (last?.order ?? 0) + 10;
};

export async function createSection(actor, data, context = {}) {
  const section = await DataRoomSection.create({
    ...data,
    order: await nextOrder(DataRoomSection),
  });
  await writeAudit({
    actor,
    action: 'data_room.section_created',
    entityType: ENTITY,
    entityId: section._id,
    newValue: data,
    requestId: context.requestId,
  });
  await touchRoom();
  return sectionView(section.toObject());
}

export async function updateSection(actor, sectionId, changes, context = {}) {
  const before = await DataRoomSection.findById(sectionId).lean();
  if (!before) throw notFound('Section not found');
  const after = await DataRoomSection.findByIdAndUpdate(
    sectionId,
    { $set: changes },
    { returnDocument: 'after' },
  ).lean();
  const { oldValue, newValue, changed } = diffFields(before, changes);
  if (changed) {
    await writeAudit({
      actor,
      action: 'data_room.section_updated',
      entityType: ENTITY,
      entityId: sectionId,
      oldValue,
      newValue,
      requestId: context.requestId,
    });
  }
  await touchRoom();
  return sectionView(after);
}

export async function deleteSection(actor, sectionId, context = {}) {
  const section = await DataRoomSection.findById(sectionId).lean();
  if (!section) throw notFound('Section not found');
  if (await DataRoomFile.exists({ sectionId })) {
    throw conflict('This section still has files. Move or delete them first.');
  }
  await DataRoomSection.deleteOne({ _id: sectionId });
  await writeAudit({
    actor,
    action: 'data_room.section_deleted',
    entityType: ENTITY,
    entityId: sectionId,
    oldValue: { title: section.title },
    requestId: context.requestId,
  });
  await touchRoom();
  return { id: String(sectionId) };
}

/** Put records in the given order. `ids` must be exactly the records of the list. */
async function reorder(model, filter, ids) {
  const existing = await model.find(filter).select('_id').lean();
  const known = new Set(existing.map((row) => String(row._id)));
  if (
    ids.length !== known.size ||
    ids.some((id) => !known.has(id)) ||
    new Set(ids).size !== ids.length
  ) {
    throw badRequest('The list has changed. Reload the page and try again.');
  }
  await model.bulkWrite(
    ids.map((id, index) => ({
      updateOne: { filter: { _id: id }, update: { $set: { order: (index + 1) * 10 } } },
    })),
  );
}

export async function reorderSections(actor, ids, context = {}) {
  await reorder(DataRoomSection, {}, ids);
  await writeAudit({
    actor,
    action: 'data_room.sections_reordered',
    entityType: ENTITY,
    entityId: (await readRoomSettings())._id,
    requestId: context.requestId,
  });
  await touchRoom();
  return listSections();
}

export async function reorderFiles(actor, sectionId, ids, context = {}) {
  if (!(await DataRoomSection.exists({ _id: sectionId }))) throw notFound('Section not found');
  await reorder(DataRoomFile, { sectionId }, ids);
  await writeAudit({
    actor,
    action: 'data_room.files_reordered',
    entityType: ENTITY,
    entityId: sectionId,
    requestId: context.requestId,
  });
  await touchRoom();
  return listSections();
}

/** A new file (PDF, PNG or JPG; a picture becomes a PDF). */
export async function uploadFile(actor, file, data, context = {}) {
  if (!isStorageConfigured()) {
    throw createAppError('NOT_CONFIGURED', 503, 'File storage is not set up yet.');
  }
  if (!(await DataRoomSection.exists({ _id: data.sectionId }))) {
    throw badRequest('Choose a section for the file.');
  }
  const { pdf, pageCount } = await toStoredPdf(file.buffer);
  const key = `data-room/files/${randomBytes(16).toString('hex')}.pdf`;
  await uploadObject({ key, body: pdf, contentType: 'application/pdf' });
  const originalName = (file.originalname ?? '').slice(0, 255);
  const title = data.title || originalName.replace(/\.[^.]+$/, '') || 'Untitled';
  const created = await DataRoomFile.create({
    sectionId: data.sectionId,
    title: title.slice(0, 160),
    description: data.description ?? '',
    customerNames: data.customerNames ?? 'none',
    storageKey: key,
    originalName,
    size: pdf.length,
    pageCount,
    order: await nextOrder(DataRoomFile, { sectionId: data.sectionId }),
    uploadedBy: actor._id,
  });
  await writeAudit({
    actor,
    action: 'data_room.file_uploaded',
    entityType: ENTITY,
    entityId: created._id,
    newValue: {
      title: created.title,
      sectionId: String(data.sectionId),
      customerNames: created.customerNames,
      pageCount,
    },
    requestId: context.requestId,
  });
  await touchRoom();
  return fileView(created.toObject());
}

export async function updateFile(actor, fileId, changes, context = {}) {
  const before = await DataRoomFile.findById(fileId).lean();
  if (!before) throw notFound('File not found');
  if (changes.sectionId && !(await DataRoomSection.exists({ _id: changes.sectionId }))) {
    throw badRequest('Choose a section for the file.');
  }
  const set = { ...changes };
  if (changes.sectionId && String(changes.sectionId) !== String(before.sectionId)) {
    set.order = await nextOrder(DataRoomFile, { sectionId: changes.sectionId });
  }
  const after = await DataRoomFile.findByIdAndUpdate(
    fileId,
    { $set: set },
    { returnDocument: 'after' },
  ).lean();
  const { oldValue, newValue, changed } = diffFields(before, changes);
  if (changed) {
    await writeAudit({
      actor,
      action: 'data_room.file_updated',
      entityType: ENTITY,
      entityId: fileId,
      oldValue,
      newValue,
      requestId: context.requestId,
    });
  }
  await touchRoom();
  return fileView(after);
}

export async function deleteFile(actor, fileId, context = {}) {
  const file = await DataRoomFile.findByIdAndDelete(fileId).lean();
  if (!file) throw notFound('File not found');
  await deleteObject(file.storageKey);
  await DataRoomPageView.deleteMany({ fileId: file._id });
  await writeAudit({
    actor,
    action: 'data_room.file_deleted',
    entityType: ENTITY,
    entityId: fileId,
    oldValue: { title: file.title, customerNames: file.customerNames },
    requestId: context.requestId,
  });
  await touchRoom();
  return { id: String(fileId) };
}

/** The stored PDF of a file, or a clear error when storage is missing or the file is gone. */
export async function readStoredFile(file) {
  if (!isStorageConfigured()) {
    throw createAppError('NOT_CONFIGURED', 503, 'File storage is not set up yet.');
  }
  const pdf = await readObject(file.storageKey);
  if (!pdf) throw notFound('The file is missing from storage. Upload it again.');
  return pdf;
}

const stamp = (date) =>
  new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);

/**
 * The watermarked copy of a file for one reader.
 * @param {object} file
 * @param {{ name: string, firm?: string, watermarkText: string }} reader
 */
export async function watermarkedPdf(file, { name, firm, watermarkText }) {
  const who = firm ? `${name} (${firm})` : name;
  return stampWatermark(await readStoredFile(file), {
    label: `${watermarkText || 'Confidential'}  ${who}`,
    lines: [
      `${watermarkText || 'Confidential'}: shared with ${who}`,
      stamp(new Date()),
      'Do not copy or forward',
    ],
  });
}

/** The founder's own look at a file, marked as an internal preview. */
export async function previewFile(actor, fileId) {
  const file = await DataRoomFile.findById(fileId).lean();
  if (!file) throw notFound('File not found');
  const settings = await readRoomSettings();
  return {
    pdf: await watermarkedPdf(file, {
      name: `Internal preview by ${actor.name ?? actor.email ?? 'team'}`,
      watermarkText: settings.watermarkText,
    }),
    title: file.title,
  };
}

// ---------------------------------------------------------------- customers

async function accountNames(customers) {
  const ids = customers.map((customer) => customer.accountId).filter(Boolean);
  if (ids.length === 0) return new Map();
  const accounts = await Account.find({ _id: { $in: ids } })
    .select('name')
    .lean();
  return new Map(accounts.map((account) => [String(account._id), account.name]));
}

/** The real name of a customer: the linked CRM company's current name, else the typed one. */
const realNameOf = (customer, names) =>
  (customer.accountId && names.get(String(customer.accountId))) || customer.realName || '';

function customerView(customer, names) {
  return {
    id: String(customer._id),
    accountId: customer.accountId ? String(customer.accountId) : null,
    accountName: customer.accountId ? (names.get(String(customer.accountId)) ?? null) : null,
    realName: customer.realName ?? '',
    displayRealName: realNameOf(customer, names),
    maskedName: customer.maskedName,
    industry: customer.industry ?? '',
    region: customer.region ?? '',
    results: customer.results ?? '',
    city: customer.city ?? '',
    plants: customer.plants ?? '',
    contactName: customer.contactName ?? '',
    contactDesignation: customer.contactDesignation ?? '',
    projectValuePaise: customer.projectValuePaise ?? null,
    namedDetails: customer.namedDetails ?? '',
    order: customer.order,
    hidden: customer.hidden,
  };
}

/**
 * What an investor sees of the customers. Names OFF: the masked face only. Names ON: the real
 * face too. A contact's phone or email is never part of either.
 */
export async function customersForInvestors(showNames) {
  const customers = await DataRoomCustomer.find({ hidden: false })
    .sort({ order: 1, _id: 1 })
    .lean();
  const names = showNames ? await accountNames(customers) : new Map();
  return customers.map((customer) => {
    const shared = {
      id: String(customer._id),
      industry: customer.industry ?? '',
      region: customer.region ?? '',
      results: customer.results ?? '',
    };
    if (!showNames) return { ...shared, name: customer.maskedName, named: false };
    return {
      ...shared,
      named: true,
      name: realNameOf(customer, names) || customer.maskedName,
      city: customer.city ?? '',
      plants: customer.plants ?? '',
      contactName: customer.contactName ?? '',
      contactDesignation: customer.contactDesignation ?? '',
      projectValuePaise: customer.projectValuePaise ?? null,
      namedDetails: customer.namedDetails ?? '',
    };
  });
}

export async function listCustomers() {
  const customers = await DataRoomCustomer.find().sort({ order: 1, _id: 1 }).lean();
  const names = await accountNames(customers);
  return customers.map((customer) => customerView(customer, names));
}

async function assertAccount(accountId) {
  if (accountId && !(await Account.exists({ _id: accountId }))) {
    throw badRequest('The chosen company no longer exists.');
  }
}

export async function createCustomer(actor, data, context = {}) {
  await assertAccount(data.accountId);
  const customer = await DataRoomCustomer.create({
    ...data,
    order: await nextOrder(DataRoomCustomer),
  });
  await writeAudit({
    actor,
    action: 'data_room.customer_created',
    entityType: ENTITY,
    entityId: customer._id,
    newValue: { maskedName: data.maskedName, accountId: data.accountId ?? null },
    requestId: context.requestId,
  });
  await touchRoom();
  const names = await accountNames([customer]);
  return customerView(customer.toObject(), names);
}

export async function updateCustomer(actor, customerId, changes, context = {}) {
  const before = await DataRoomCustomer.findById(customerId).lean();
  if (!before) throw notFound('Customer not found');
  await assertAccount(changes.accountId);
  const after = await DataRoomCustomer.findByIdAndUpdate(
    customerId,
    { $set: changes },
    { returnDocument: 'after' },
  ).lean();
  const { oldValue, newValue, changed } = diffFields(before, changes);
  if (changed) {
    await writeAudit({
      actor,
      action: 'data_room.customer_updated',
      entityType: ENTITY,
      entityId: customerId,
      oldValue,
      newValue,
      requestId: context.requestId,
    });
  }
  await touchRoom();
  return customerView(after, await accountNames([after]));
}

export async function deleteCustomer(actor, customerId, context = {}) {
  const customer = await DataRoomCustomer.findByIdAndDelete(customerId).lean();
  if (!customer) throw notFound('Customer not found');
  await writeAudit({
    actor,
    action: 'data_room.customer_deleted',
    entityType: ENTITY,
    entityId: customerId,
    oldValue: { maskedName: customer.maskedName },
    requestId: context.requestId,
  });
  await touchRoom();
  return { id: String(customerId) };
}

export async function reorderCustomers(actor, ids, context = {}) {
  await reorder(DataRoomCustomer, {}, ids);
  await writeAudit({
    actor,
    action: 'data_room.customers_reordered',
    entityType: ENTITY,
    entityId: (await readRoomSettings())._id,
    requestId: context.requestId,
  });
  await touchRoom();
  return listCustomers();
}
