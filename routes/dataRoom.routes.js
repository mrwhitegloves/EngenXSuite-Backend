import { Router } from 'express';
import {
  deleteCustomerHandler,
  deleteFileHandler,
  deleteInvestorHandler,
  deleteSectionHandler,
  getCustomersHandler,
  getFilePreviewHandler,
  getInvestorHandler,
  getInvestorLinkHandler,
  getInvestorsHandler,
  getOverviewHandler,
  getPeopleHandler,
  getSectionsHandler,
  getSettingsHandler,
  patchCustomerHandler,
  patchFileHandler,
  patchInvestorHandler,
  patchSectionHandler,
  patchSettingsHandler,
  postCustomerHandler,
  postFileHandler,
  postInvestorHandler,
  postRenewLinkHandler,
  postSectionHandler,
  putCustomerNamesHandler,
  putCustomerOrderHandler,
  putFileOrderHandler,
  putLinkOffHandler,
  putSectionOrderHandler,
} from '../controllers/dataRoom.controller.js';
import { authorize } from '../middleware/authorize.js';
import { requireAuth } from '../middleware/requireAuth.js';
import { singleFileUpload } from '../middleware/upload.js';
import { validate } from '../middleware/validate.js';
import { idParams } from '../validation/common.js';
import {
  createCustomerBody,
  createInvestorBody,
  createSectionBody,
  customerNamesBody,
  linkOffBody,
  listInvestorsQuery,
  reorderBody,
  updateCustomerBody,
  updateFileBody,
  updateInvestorBody,
  updateRoomSettingsBody,
  updateSectionBody,
  uploadFileBody,
} from '../validation/dataRoom.js';

// /api/data-room: the investor data room screen (decision 0018). Feature "data_room": the CEO
// by default; others only when the CEO gives it (Settings → Roles and permissions).
// "approve" is the customer-name switch, so the room can be managed without revealing names.
const FEATURE = 'data_room';
const MAX_FILE_BYTES = 25 * 1024 * 1024;

const can = (action) => authorize(FEATURE, action);
const byId = validate({ params: idParams });

const router = Router();
router.use(requireAuth);

router.get('/overview', can('view'), getOverviewHandler);
// Who may look after an investor: names of active people only.
router.get('/people', can('view'), getPeopleHandler);

router.get('/settings', can('view'), getSettingsHandler);
router.patch(
  '/settings',
  can('edit'),
  validate({ body: updateRoomSettingsBody }),
  patchSettingsHandler,
);
router.put(
  '/settings/customer-names',
  can('approve'),
  validate({ body: customerNamesBody }),
  putCustomerNamesHandler,
);

router.get('/sections', can('view'), getSectionsHandler);
router.post('/sections', can('create'), validate({ body: createSectionBody }), postSectionHandler);
router.put('/sections/order', can('edit'), validate({ body: reorderBody }), putSectionOrderHandler);
router.patch(
  '/sections/:id',
  can('edit'),
  validate({ params: idParams, body: updateSectionBody }),
  patchSectionHandler,
);
router.delete('/sections/:id', can('delete'), byId, deleteSectionHandler);
router.put(
  '/sections/:id/file-order',
  can('edit'),
  validate({ params: idParams, body: reorderBody }),
  putFileOrderHandler,
);

router.post(
  '/files',
  can('create'),
  singleFileUpload({ maxBytes: MAX_FILE_BYTES }),
  validate({ body: uploadFileBody }),
  postFileHandler,
);
router.patch(
  '/files/:id',
  can('edit'),
  validate({ params: idParams, body: updateFileBody }),
  patchFileHandler,
);
router.delete('/files/:id', can('delete'), byId, deleteFileHandler);
router.get('/files/:id/preview', can('view'), byId, getFilePreviewHandler);

router.get('/customers', can('view'), getCustomersHandler);
router.post(
  '/customers',
  can('create'),
  validate({ body: createCustomerBody }),
  postCustomerHandler,
);
router.put(
  '/customers/order',
  can('edit'),
  validate({ body: reorderBody }),
  putCustomerOrderHandler,
);
router.patch(
  '/customers/:id',
  can('edit'),
  validate({ params: idParams, body: updateCustomerBody }),
  patchCustomerHandler,
);
router.delete('/customers/:id', can('delete'), byId, deleteCustomerHandler);

router.get('/investors', can('view'), validate({ query: listInvestorsQuery }), getInvestorsHandler);
router.post(
  '/investors',
  can('create'),
  validate({ body: createInvestorBody }),
  postInvestorHandler,
);
router.get('/investors/:id', can('view'), byId, getInvestorHandler);
router.patch(
  '/investors/:id',
  can('edit'),
  validate({ params: idParams, body: updateInvestorBody }),
  patchInvestorHandler,
);
router.delete('/investors/:id', can('delete'), byId, deleteInvestorHandler);
router.get('/investors/:id/link', can('view'), byId, getInvestorLinkHandler);
router.post('/investors/:id/renew-link', can('edit'), byId, postRenewLinkHandler);
router.put(
  '/investors/:id/link-off',
  can('edit'),
  validate({ params: idParams, body: linkOffBody }),
  putLinkOffHandler,
);

export default router;
