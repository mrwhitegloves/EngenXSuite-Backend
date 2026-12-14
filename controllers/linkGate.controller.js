import { sendOk } from '../lib/respond.js';
import { gateCheck, gateLogin, gateOpen, gateScript } from '../services/linkGate.service.js';

// What our own software asks from other web addresses (/api/public/link-gate).

const meta = (req) => ({ ip: req.ip, userAgent: req.get('user-agent') });

// GET /api/public/link-gate/:key.js
export async function getGateScript(req, res) {
  res.type('text/javascript').send(await gateScript(req.validated.params.key));
}

// POST /api/public/link-gate/:key/login
export async function postGateLogin(req, res) {
  const { params, body } = req.validated;
  sendOk(res, await gateLogin(params.key, body, meta(req)));
}

// POST /api/public/link-gate/:key/check
export async function postGateCheck(req, res) {
  const { params, body } = req.validated;
  sendOk(res, await gateCheck(params.key, body));
}

// POST /api/public/link-gate/:key/open
export async function postGateOpen(req, res) {
  const { params, body } = req.validated;
  sendOk(res, await gateOpen(params.key, body, meta(req)));
}
