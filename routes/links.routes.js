import { Router } from 'express';
import {
  deleteAccessHandler,
  getAccessesHandler,
  getVisitsHandler,
  patchAccessHandler,
  postAccessHandler,
} from '../controllers/linkAccess.controller.js';
import {
  deleteThumbnail,
  getLinks,
  getOneLink,
  patchLink,
  postLink,
  postThumbnail,
  putLoginForAll,
  removeLink,
} from '../controllers/links.controller.js';
import { authorize } from '../middleware/authorize.js';
import { requireAuth } from '../middleware/requireAuth.js';
import { validate } from '../middleware/validate.js';
import { MAX_AVATAR_BYTES, singleFileUpload } from '../middleware/upload.js';
import { idParams } from '../validation/common.js';
import {
  accessParams,
  createAccessBody,
  listAccessesQuery,
  listVisitsQuery,
  loginForAllBody,
  updateAccessBody,
} from '../validation/linkAccess.js';
import { createLinkBody, listLinksQuery, updateLinkBody } from '../validation/links.js';

// /api/links: the Links screen (feature "links": CEO by default; others via Settings → Roles).
const FEATURE = 'links';

const router = Router();
router.use(requireAuth);
router.get('/', authorize(FEATURE, 'view'), validate({ query: listLinksQuery }), getLinks);
router.post('/', authorize(FEATURE, 'create'), validate({ body: createLinkBody }), postLink);
router.put(
  '/login-required',
  authorize(FEATURE, 'edit'),
  validate({ body: loginForAllBody }),
  putLoginForAll,
);
router.get('/:id', authorize(FEATURE, 'view'), validate({ params: idParams }), getOneLink);
router.patch(
  '/:id',
  authorize(FEATURE, 'edit'),
  validate({ params: idParams, body: updateLinkBody }),
  patchLink,
);
router.delete('/:id', authorize(FEATURE, 'delete'), validate({ params: idParams }), removeLink);
router.post(
  '/:id/thumbnail',
  authorize(FEATURE, 'edit'),
  validate({ params: idParams }),
  singleFileUpload({ maxBytes: MAX_AVATAR_BYTES }),
  postThumbnail,
);
router.delete(
  '/:id/thumbnail',
  authorize(FEATURE, 'edit'),
  validate({ params: idParams }),
  deleteThumbnail,
);

// The login ids of one software and who opened it (docs/LINK_LOGIN.md).
router.get(
  '/:id/accesses',
  authorize(FEATURE, 'view'),
  validate({ params: idParams, query: listAccessesQuery }),
  getAccessesHandler,
);
router.post(
  '/:id/accesses',
  authorize(FEATURE, 'edit'),
  validate({ params: idParams, body: createAccessBody }),
  postAccessHandler,
);
router.patch(
  '/:id/accesses/:accessId',
  authorize(FEATURE, 'edit'),
  validate({ params: accessParams, body: updateAccessBody }),
  patchAccessHandler,
);
router.delete(
  '/:id/accesses/:accessId',
  authorize(FEATURE, 'edit'),
  validate({ params: accessParams }),
  deleteAccessHandler,
);
router.get(
  '/:id/visits',
  authorize(FEATURE, 'view'),
  validate({ params: idParams, query: listVisitsQuery }),
  getVisitsHandler,
);

export default router;
