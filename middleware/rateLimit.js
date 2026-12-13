import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { env } from '../config/env.js';
import { createAppError } from '../lib/errors.js';
import { createRateLimitStore } from '../infra/rateLimitStore.js';

// Rate limits (Master Prompt Section 75). Counters live in Redis when it is connected and fall
// back to this process's memory when it is not (infra/rateLimitStore.js).

const MINUTE_MS = 60 * 1000;

/**
 * Build a limiter that answers 429 in our standard error shape.
 * @param {{ name: string, limit: number, windowMs: number, message: string,
 *           keyGenerator: (req: import('express').Request) => string,
 *           skip?: (req: import('express').Request) => boolean }} options
 */
function createLimiter({ name, limit, windowMs, message, keyGenerator, skip }) {
  return rateLimit({
    windowMs,
    limit,
    store: createRateLimitStore(name),
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    // The automated tests call these routes many times; each limiter has its own test.
    skip: skip ?? (() => env.NODE_ENV === 'test'),
    keyGenerator,
    // express-rate-limit has already set the Retry-After header at this point.
    handler: (req, res, next) => next(createAppError('TOO_MANY_REQUESTS', 429, message)),
  });
}

/**
 * Every API call: 120 per minute per signed-in user, or per address for someone not signed in.
 * It stops a runaway script or a stuck browser tab from loading the server for everyone.
 * Not counted: health checks (the host calls them constantly) and provider webhooks (they are
 * checked by their signature instead).
 * Mounted on /api after the session middleware, so the user id is known.
 */
export function createApiLimiter({ limit = 120, windowMs = MINUTE_MS, skip } = {}) {
  const isOff = skip ?? (() => env.NODE_ENV === 'test');
  return createLimiter({
    limit,
    windowMs,
    name: 'api',
    skip: (req) => isOff() || req.path.startsWith('/health') || req.path.startsWith('/webhooks/'),
    keyGenerator: (req) =>
      req.session?.userId ? `user:${req.session.userId}` : `ip:${ipKeyGenerator(req.ip)}`,
    message: 'Too many requests. Please wait a minute and try again.',
  });
}

// Counted per IP address AND email together, so one person mistyping cannot lock out a
// colleague, and one attacker cannot try many passwords for one account.
const ipAndEmail = (req) => {
  const emailPart = String(req.body?.email ?? '')
    .trim()
    .toLowerCase();
  return `${ipKeyGenerator(req.ip)}|${emailPart}`;
};

/** Sign-in attempts: 5 per 15 minutes per IP address and email. */
export function createLoginLimiter({ limit = 5, windowMs = 15 * MINUTE_MS, skip } = {}) {
  return createLimiter({
    limit,
    windowMs,
    skip,
    name: 'login',
    keyGenerator: ipAndEmail,
    message: 'Too many sign-in attempts. Please wait a few minutes and try again.',
  });
}

/**
 * Sign-in attempts for one email from anywhere: 30 per hour.
 * The limiter above depends on the visitor's address, and an attacker can come from many
 * addresses (or fake the address when calling the server directly). This one does not: it caps
 * password guessing against one account whatever the address. The price: someone hammering a
 * colleague's email can lock that colleague out for up to an hour.
 */
export function createLoginPerEmailLimiter({ limit = 30, windowMs = 60 * MINUTE_MS, skip } = {}) {
  return createLimiter({
    limit,
    windowMs,
    skip,
    name: 'login-email',
    keyGenerator: (req) =>
      `email:${String(req.body?.email ?? '')
        .trim()
        .toLowerCase()}`,
    message: 'Too many sign-in attempts for this account. Please try again in an hour.',
  });
}

/** Password resets from the sign-in page: 5 per 15 minutes per IP address and email. */
export function createPasswordResetLimiter({ limit = 5, windowMs = 15 * MINUTE_MS, skip } = {}) {
  return createLimiter({
    limit,
    windowMs,
    skip,
    name: 'password-reset',
    keyGenerator: ipAndEmail,
    message: 'Too many attempts. Please wait a few minutes and try again.',
  });
}

/** Booking a meeting on a public booking page: 5 per hour per address. */
export function createBookingLimiter({ limit = 5, windowMs = 60 * MINUTE_MS, skip } = {}) {
  return createLimiter({
    limit,
    windowMs,
    skip,
    name: 'booking',
    keyGenerator: (req) => ipKeyGenerator(req.ip),
    message: 'Too many bookings from this address. Please try again in an hour.',
  });
}

/** The "stop these mails" link of a bulk mail: 20 per hour per address of the caller. */
export function createStopMailLimiter({ limit = 20, windowMs = 60 * MINUTE_MS, skip } = {}) {
  return createLimiter({
    limit,
    windowMs,
    skip,
    name: 'stop-mail',
    keyGenerator: (req) => ipKeyGenerator(req.ip),
    message: 'Too many tries from this address. Please try again in an hour.',
  });
}

/** Signing the data-room NDA through an investor's link: 20 per hour per address. */
export function createRoomNdaLimiter({ limit = 20, windowMs = 60 * MINUTE_MS, skip } = {}) {
  return createLimiter({
    limit,
    windowMs,
    skip,
    name: 'room-nda',
    keyGenerator: (req) => ipKeyGenerator(req.ip),
    message: 'Too many tries from this address. Please try again in an hour.',
  });
}

/**
 * Signing in to one of our software links. Two limits together, for the same reason as the CRM's
 * own sign-in above: 10 per 15 minutes per address and login id, 60 per hour per login id.
 */
export function createLinkLoginLimiters({ perAddress = 10, perLogin = 60, skip } = {}) {
  const login = (req) => {
    const loginId = String(req.body?.loginId ?? '')
      .trim()
      .toLowerCase();
    return `${req.params.key}|${loginId}`;
  };
  const message = 'Too many tries. Please wait a few minutes and try again.';
  return [
    createLimiter({
      limit: perAddress,
      windowMs: 15 * MINUTE_MS,
      skip,
      name: 'link-login',
      keyGenerator: (req) => `${ipKeyGenerator(req.ip)}|${login(req)}`,
      message,
    }),
    createLimiter({
      limit: perLogin,
      windowMs: 60 * MINUTE_MS,
      skip,
      name: 'link-login-id',
      keyGenerator: login,
      message,
    }),
  ];
}

/** Exports (data leaving the system): 10 per hour per signed-in user (Section 75). */
export function createExportLimiter({ limit = 10, windowMs = 60 * MINUTE_MS, skip } = {}) {
  return createLimiter({
    limit,
    windowMs,
    skip,
    name: 'export',
    keyGenerator: (req) => `user:${req.user?._id ?? ipKeyGenerator(req.ip)}`,
    message: 'Too many exports. Please try again in an hour.',
  });
}

/** Asking the AI for a new answer: 20 per minute per signed-in user (Section 75). */
export function createAiLimiter({ limit = 20, windowMs = MINUTE_MS, skip } = {}) {
  return createLimiter({
    limit,
    windowMs,
    skip,
    name: 'ai',
    keyGenerator: (req) => `user:${req.user?._id ?? ipKeyGenerator(req.ip)}`,
    message: 'Too many AI requests. Please wait a minute and try again.',
  });
}

/** Viewing passwords on the Users screen: 60 per hour per signed-in user. */
export function createPasswordViewLimiter({ limit = 60, windowMs = 60 * MINUTE_MS, skip } = {}) {
  return createLimiter({
    limit,
    windowMs,
    skip,
    name: 'password-view',
    keyGenerator: (req) => `user:${req.user?._id ?? ipKeyGenerator(req.ip)}`,
    message: 'Too many passwords viewed. Please try again later.',
  });
}
