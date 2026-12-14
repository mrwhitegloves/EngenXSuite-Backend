import { Router } from 'express';
import {
  getGateScript,
  postGateCheck,
  postGateLogin,
  postGateOpen,
} from '../controllers/linkGate.controller.js';
import { createLinkLoginLimiters } from '../middleware/rateLimit.js';
import { validate } from '../middleware/validate.js';
import { gateLoginBody, gateOpenBody, gateParams } from '../validation/linkAccess.js';

// /api/public/link-gate: the login of our software links (docs/LINK_LOGIN.md). No CRM sign-in:
// these are called by the pages of our software, which live on other web addresses.

/** Lets pages of other addresses call these routes. No cookies: the session is never used. */
function fromOtherSites(req, res, next) {
  res.set({
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    'Cross-Origin-Resource-Policy': 'cross-origin',
    'Cache-Control': 'no-store',
  });
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  return next();
}

const router = Router();
router.use(fromOtherSites);
router.get('/:key.js', validate({ params: gateParams }), getGateScript);
router.post(
  '/:key/login',
  createLinkLoginLimiters(),
  validate({ params: gateParams, body: gateLoginBody }),
  postGateLogin,
);
router.post('/:key/open', validate({ params: gateParams, body: gateOpenBody }), postGateOpen);
router.post('/:key/check', validate({ params: gateParams, body: gateOpenBody }), postGateCheck);

export default router;
