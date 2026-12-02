import { sendOk } from '../lib/respond.js';
import {
  acceptNda,
  fileForInvestor,
  getRoomContent,
  getRoomState,
  openRoom,
  recordBeat,
  startVisit,
} from '../services/dataRoomPublic.service.js';
import { sendInlinePdf } from './dataRoom.controller.js';

// The investor's link (/api/public/room/:code). No sign-in: the code is the key. Every answer
// is private to this investor and never cached or indexed.

const code = (req) => req.validated.params.code;
const meta = (req) => ({ ip: req.ip, userAgent: req.get('user-agent') ?? '' });

function noStore(res) {
  res.set({ 'Cache-Control': 'no-store, private', 'X-Robots-Tag': 'noindex, nofollow' });
}

export async function getRoomHandler(req, res) {
  noStore(res);
  sendOk(res, await openRoom(code(req)));
}

export async function postNdaHandler(req, res) {
  noStore(res);
  sendOk(res, await acceptNda(code(req), req.validated.body, meta(req)));
}

export async function postVisitHandler(req, res) {
  noStore(res);
  sendOk(res, await startVisit(code(req), meta(req)));
}

export async function getContentHandler(req, res) {
  noStore(res);
  sendOk(res, await getRoomContent(code(req)));
}

export async function getStateHandler(req, res) {
  noStore(res);
  sendOk(res, await getRoomState(code(req)));
}

export async function getFileHandler(req, res) {
  sendInlinePdf(res, await fileForInvestor(code(req), req.validated.params.fileId));
}

export async function postBeatHandler(req, res) {
  noStore(res);
  sendOk(res, await recordBeat(code(req), req.validated.body));
}
