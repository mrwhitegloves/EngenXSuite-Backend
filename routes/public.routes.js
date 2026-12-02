import { Router } from 'express';
import { getPublicStopPage, postPublicStop } from '../controllers/campaigns.controller.js';
import {
  getPublicPage,
  getPublicSlots,
  postPublicBooking,
} from '../controllers/meetingTypes.controller.js';
import {
  getContentHandler,
  getFileHandler,
  getRoomHandler,
  getStateHandler,
  postBeatHandler,
  postNdaHandler,
  postVisitHandler,
} from '../controllers/dataRoomPublic.controller.js';
import { getPublicBranding, getPublicConfig } from '../controllers/public.controller.js';
import {
  createBookingLimiter,
  createRoomNdaLimiter,
  createStopMailLimiter,
} from '../middleware/rateLimit.js';
import { validate } from '../middleware/validate.js';
import { stopTokenParams } from '../validation/campaigns.js';
import { acceptNdaBody, beatBody, roomCodeParams, roomFileParams } from '../validation/dataRoom.js';
import { bookSlotBody, bookingSlugParams, slotsQuery } from '../validation/meetings.js';

// Routes that need no sign-in. Keep this list short: every route here is reachable by anyone.
const router = Router();

router.get('/branding', getPublicBranding);
router.get('/config', getPublicConfig);

// The public booking page of one person. Free times only: never what a calendar holds.
router.get('/booking/:slug', validate({ params: bookingSlugParams }), getPublicPage);
router.get(
  '/booking/:slug/slots',
  validate({ params: bookingSlugParams, query: slotsQuery }),
  getPublicSlots,
);
router.post(
  '/booking/:slug/book',
  createBookingLimiter(),
  validate({ params: bookingSlugParams, body: bookSlotBody }),
  postPublicBooking,
);

// The link at the foot of a bulk mail: the customer stops such mails to their own address.
// The link is signed, so it works only for the address it was sent to.
router.get('/stop-mail/:token', validate({ params: stopTokenParams }), getPublicStopPage);
router.post(
  '/stop-mail/:token',
  createStopMailLimiter(),
  validate({ params: stopTokenParams }),
  postPublicStop,
);

// An investor's personal data-room link (decision 0018). The 43-character code is the only key;
// nothing of the room is answered before the current NDA is signed (dataRoomPublic.service.js).
const room = validate({ params: roomCodeParams });
router.get('/room/:code', room, getRoomHandler);
router.post(
  '/room/:code/nda',
  createRoomNdaLimiter(),
  validate({ params: roomCodeParams, body: acceptNdaBody }),
  postNdaHandler,
);
router.post('/room/:code/visit', room, postVisitHandler);
router.get('/room/:code/content', room, getContentHandler);
router.get('/room/:code/state', room, getStateHandler);
router.get('/room/:code/files/:fileId', validate({ params: roomFileParams }), getFileHandler);
router.post(
  '/room/:code/beat',
  validate({ params: roomCodeParams, body: beatBody }),
  postBeatHandler,
);

export default router;
