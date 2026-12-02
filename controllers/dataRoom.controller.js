import { sendCreated, sendList, sendOk } from '../lib/respond.js';
import {
  createCustomer,
  createSection,
  deleteCustomer,
  deleteFile,
  deleteSection,
  getRoomSettings,
  listCustomers,
  listSections,
  previewFile,
  reorderCustomers,
  reorderFiles,
  reorderSections,
  setCustomerNames,
  updateCustomer,
  updateFile,
  updateRoomSettings,
  updateSection,
  uploadFile,
} from '../services/dataRoom.service.js';
import {
  createInvestor,
  deleteInvestor,
  getInvestor,
  getInvestorLink,
  getOverview,
  listInvestors,
  listTeamPeople,
  renewInvestorLink,
  setInvestorLinkOff,
  updateInvestor,
} from '../services/dataRoomInvestors.service.js';

// The investor data room, signed-in side (/api/data-room). Each function: read the validated
// request, call one service, respond.

const ctx = (req) => ({ requestId: req.id });
const id = (req) => req.validated.params.id;

/** A PDF shown inside the browser, never cached, never indexed. */
export function sendInlinePdf(res, pdf) {
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': 'inline',
    'Cache-Control': 'no-store, private',
    'X-Robots-Tag': 'noindex, nofollow',
  });
  res.status(200).send(pdf);
}

export async function getOverviewHandler(req, res) {
  sendOk(res, await getOverview());
}

export async function getPeopleHandler(req, res) {
  sendOk(res, await listTeamPeople());
}

export async function getSettingsHandler(req, res) {
  sendOk(res, await getRoomSettings());
}

export async function patchSettingsHandler(req, res) {
  sendOk(res, await updateRoomSettings(req.user, req.validated.body, ctx(req)));
}

export async function putCustomerNamesHandler(req, res) {
  sendOk(res, await setCustomerNames(req.user, req.validated.body.show, ctx(req)));
}

export async function getSectionsHandler(req, res) {
  sendOk(res, await listSections());
}

export async function postSectionHandler(req, res) {
  sendCreated(res, await createSection(req.user, req.validated.body, ctx(req)));
}

export async function patchSectionHandler(req, res) {
  sendOk(res, await updateSection(req.user, id(req), req.validated.body, ctx(req)));
}

export async function deleteSectionHandler(req, res) {
  sendOk(res, await deleteSection(req.user, id(req), ctx(req)));
}

export async function putSectionOrderHandler(req, res) {
  sendOk(res, await reorderSections(req.user, req.validated.body.ids, ctx(req)));
}

export async function putFileOrderHandler(req, res) {
  sendOk(res, await reorderFiles(req.user, id(req), req.validated.body.ids, ctx(req)));
}

export async function postFileHandler(req, res) {
  sendCreated(res, await uploadFile(req.user, req.file, req.validated.body, ctx(req)));
}

export async function patchFileHandler(req, res) {
  sendOk(res, await updateFile(req.user, id(req), req.validated.body, ctx(req)));
}

export async function deleteFileHandler(req, res) {
  sendOk(res, await deleteFile(req.user, id(req), ctx(req)));
}

export async function getFilePreviewHandler(req, res) {
  const { pdf } = await previewFile(req.user, id(req));
  sendInlinePdf(res, pdf);
}

export async function getCustomersHandler(req, res) {
  sendOk(res, await listCustomers());
}

export async function postCustomerHandler(req, res) {
  sendCreated(res, await createCustomer(req.user, req.validated.body, ctx(req)));
}

export async function patchCustomerHandler(req, res) {
  sendOk(res, await updateCustomer(req.user, id(req), req.validated.body, ctx(req)));
}

export async function deleteCustomerHandler(req, res) {
  sendOk(res, await deleteCustomer(req.user, id(req), ctx(req)));
}

export async function putCustomerOrderHandler(req, res) {
  sendOk(res, await reorderCustomers(req.user, req.validated.body.ids, ctx(req)));
}

export async function getInvestorsHandler(req, res) {
  const { items, pagination } = await listInvestors(req.validated.query);
  sendList(res, items, pagination);
}

export async function postInvestorHandler(req, res) {
  sendCreated(res, await createInvestor(req.user, req.validated.body, ctx(req)));
}

export async function getInvestorHandler(req, res) {
  sendOk(res, await getInvestor(id(req)));
}

export async function patchInvestorHandler(req, res) {
  sendOk(res, await updateInvestor(req.user, id(req), req.validated.body, ctx(req)));
}

export async function deleteInvestorHandler(req, res) {
  sendOk(res, await deleteInvestor(req.user, id(req), ctx(req)));
}

export async function getInvestorLinkHandler(req, res) {
  sendOk(res, await getInvestorLink(id(req)));
}

export async function postRenewLinkHandler(req, res) {
  sendOk(res, await renewInvestorLink(req.user, id(req), ctx(req)));
}

export async function putLinkOffHandler(req, res) {
  sendOk(res, await setInvestorLinkOff(req.user, id(req), req.validated.body.off, ctx(req)));
}
