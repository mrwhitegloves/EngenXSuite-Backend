import { sendCreated, sendList, sendOk } from '../lib/respond.js';
import {
  createAccess,
  deleteAccess,
  listAccesses,
  listVisits,
  updateAccess,
} from '../services/linkAccess.service.js';

// The login ids of one link and who opened it (/api/links/:id/accesses, /visits).

const idsOf = ({ id, accessId }) => ({ linkId: id, accessId });

// GET /api/links/:id/accesses
export async function getAccessesHandler(req, res) {
  const { params, query } = req.validated;
  const { items, pagination } = await listAccesses(params.id, query);
  sendList(res, items, pagination);
}

// POST /api/links/:id/accesses
export async function postAccessHandler(req, res) {
  const { params, body } = req.validated;
  sendCreated(res, await createAccess(req.user, params.id, body, { requestId: req.id }));
}

// PATCH /api/links/:id/accesses/:accessId
export async function patchAccessHandler(req, res) {
  const { params, body } = req.validated;
  sendOk(res, await updateAccess(req.user, idsOf(params), body, { requestId: req.id }));
}

// DELETE /api/links/:id/accesses/:accessId
export async function deleteAccessHandler(req, res) {
  const { params } = req.validated;
  sendOk(res, await deleteAccess(req.user, idsOf(params), { requestId: req.id }));
}

// GET /api/links/:id/visits
export async function getVisitsHandler(req, res) {
  const { params, query } = req.validated;
  const { items, pagination } = await listVisits(params.id, query);
  sendList(res, items, pagination);
}
