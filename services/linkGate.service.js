import { createHmac, timingSafeEqual } from 'node:crypto';
import { env } from '../config/env.js';
import { locateIp } from '../infra/ipLocation.js';
import { logger } from '../infra/logger.js';
import { passwordsMatch } from '../infra/password.js';
import { forbidden, notFound, unauthorized } from '../lib/errors.js';
import { linkGate } from '../lib/linkGateScript.js';
import { Link } from '../models/link.model.js';
import { LinkAccess, LinkVisit } from '../models/linkAccess.model.js';
import { openPassword } from './linkAccess.service.js';
import { getBranding } from './settings.service.js';

// What our own software (the demos on the Links screen) asks this server, without a CRM sign-in
// (docs/LINK_LOGIN.md): its login script, "is this login right", and "I was opened".
// Rules:
// - the script shows the login only while the link's login is switched on;
// - a pass is signed and lasts 7 days; a changed password, a switched-off or a deleted login
//   ends it at the next opening;
// - openings by one person from one place within half an hour are one visit.

const PASS_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
const SAME_VISIT_MS = 30 * 60 * 1000;
const SEEN_EVERY_MS = 60 * 60 * 1000;
const PLACE_IS_GOOD_FOR_MS = 30 * 24 * 60 * 60 * 1000;

// The sealed password is part of what is signed: a new password makes old passes worthless.
const sign = (access, expiresAt) =>
  createHmac('sha256', env.SESSION_SECRET)
    .update(`link-gate:${access._id}.${expiresAt}:${access.passwordSealed}`)
    .digest('base64url');

function createPass(access) {
  const expiresAt = Date.now() + PASS_LIFETIME_MS;
  return `${access._id}.${expiresAt}.${sign(access, expiresAt)}`;
}

/** The login a pass belongs to, or null when the pass is not good (any more) for this link. */
async function accessOfPass(link, pass) {
  const parts = /^([0-9a-f]{24})\.(\d{1,16})\.([\w-]+)$/.exec(pass ?? '');
  if (!parts || Number(parts[2]) <= Date.now()) return null;
  const access = await LinkAccess.findOne({
    _id: parts[1],
    linkId: link._id,
    isActive: true,
  }).lean();
  if (!access) return null;
  const expected = Buffer.from(sign(access, parts[2]));
  const given = Buffer.from(parts[3]);
  return expected.length === given.length && timingSafeEqual(expected, given) ? access : null;
}

async function linkOfKey(gateKey) {
  const link = await Link.findOne({ gateKey }).lean();
  if (!link) throw notFound('Link not found');
  return link;
}

/** The script a software loads. An unknown key gives a script that does nothing. */
export async function gateScript(gateKey) {
  const link = await Link.findOne({ gateKey }).lean();
  if (!link) return '/* This software is not set up on the Links screen. */';
  if (!link.gateSeenAt || Date.now() - link.gateSeenAt > SEEN_EVERY_MS) {
    // Not an edit of the link, so its "updatedAt" stays.
    await Link.updateOne(
      { _id: link._id },
      { $set: { gateSeenAt: new Date() } },
      { timestamps: false },
    );
  }
  const { companyName } = await getBranding();
  const config = { required: Boolean(link.loginRequired), name: link.name, companyName };
  return `(${linkGate})(${JSON.stringify(config)});`;
}

/** Note an opening or a wrong password; the place of the address is filled in afterwards. */
async function recordVisit(link, { access, loginId, result }, { ip, userAgent }) {
  const now = new Date();
  const who = {
    linkId: link._id,
    accessId: access?._id ?? null,
    loginId: access?.loginId ?? loginId ?? '',
    result,
    ip: String(ip ?? '').slice(0, 64),
    userAgent: String(userAgent ?? '').slice(0, 400),
  };
  const joined = await LinkVisit.updateOne(
    { ...who, lastSeenAt: { $gte: new Date(now.getTime() - SAME_VISIT_MS) } },
    { $set: { lastSeenAt: now }, $inc: { times: 1 } },
  );
  if (joined.matchedCount) return;
  const visit = await LinkVisit.create({ ...who, name: access?.name ?? '', lastSeenAt: now });
  // The software does not wait for this.
  fillPlace(visit).catch((error) => logger.warn({ err: error }, 'Place of a visit not saved'));
}

async function fillPlace(visit) {
  const known = await LinkVisit.findOne({
    ip: visit.ip,
    place: { $ne: null },
    createdAt: { $gte: new Date(Date.now() - PLACE_IS_GOOD_FOR_MS) },
  }).lean();
  const place = known?.place ?? (await locateIp(visit.ip));
  if (place) await LinkVisit.updateOne({ _id: visit._id }, { $set: { place } });
}

/** A login id and password typed on the software's login page. Answers with a pass. */
export async function gateLogin(gateKey, { loginId, password }, meta) {
  const link = await linkOfKey(gateKey);
  const access = await LinkAccess.findOne({ linkId: link._id, loginId }).lean();
  if (!access || !passwordsMatch(password, openPassword(access))) {
    await recordVisit(link, { access, loginId, result: 'failed' }, meta);
    throw unauthorized('The login ID or password is not correct.');
  }
  if (!access.isActive) {
    const { companyName } = await getBranding();
    throw forbidden(`This login has been switched off. Please contact ${companyName}.`);
  }
  return { token: createPass(access) };
}

/**
 * Asked by a software's own server (Plant Traceability): may this visitor come in? The same
 * answer as gateOpen(), but nothing is recorded: the visitor's browser has reported the opening.
 */
export async function gateCheck(gateKey, { token }) {
  const link = await linkOfKey(gateKey);
  if (link.loginRequired && !(await accessOfPass(link, token))) {
    throw unauthorized('Please sign in.');
  }
  return { ok: true };
}

/** The software was opened. Refused when a login is needed and the pass is not good. */
export async function gateOpen(gateKey, { token }, meta) {
  const link = await linkOfKey(gateKey);
  const access = await accessOfPass(link, token);
  if (!access && link.loginRequired) throw unauthorized('Please sign in.');
  await recordVisit(link, { access, result: 'opened' }, meta);
  if (access) {
    await LinkAccess.updateOne(
      { _id: access._id },
      { $set: { lastOpenedAt: new Date() }, $inc: { openCount: 1 } },
      { timestamps: false },
    );
  }
  return { ok: true };
}
