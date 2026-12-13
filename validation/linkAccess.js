import { z } from 'zod';
import { LINK_ACCESS_KINDS } from '../models/linkAccess.model.js';
import { dateRange, newPassword, objectId, pagination, sortBy } from './common.js';
import { gateKey } from './links.js';

// Input rules of the login ids of a link, its visits, and the login itself (docs/LINK_LOGIN.md).

const access = {
  name: z.string().trim().min(1, 'Enter the name of the partner or client').max(160),
  kind: z.enum(LINK_ACCESS_KINDS),
  // Any word or an email address: it is typed by hand, so no spaces.
  loginId: z
    .string()
    .trim()
    .toLowerCase()
    .min(3, 'Use at least 3 characters')
    .max(80)
    .regex(/^\S+$/, 'No spaces in a login ID'),
  password: newPassword,
  isActive: z.boolean(),
};

export const createAccessBody = z.strictObject({
  ...access,
  kind: access.kind.default('client'),
  isActive: access.isActive.default(true),
});

export const updateAccessBody = z
  .strictObject(access)
  .partial()
  .refine((value) => Object.keys(value).length > 0, 'Nothing to change');

export const accessParams = z.object({ id: objectId, accessId: objectId });

export const listAccessesQuery = z.object({
  search: z.string().trim().max(100).optional(),
  sort: sortBy(['name', 'createdAt', 'lastOpenedAt', 'openCount']),
  ...pagination,
});

export const listVisitsQuery = z.object({
  search: z.string().trim().max(100).optional(),
  accessId: objectId.optional(),
  result: z.enum(['opened', 'failed']).optional(),
  ...dateRange,
  ...pagination,
});

export const loginForAllBody = z.strictObject({ loginRequired: z.boolean() });

// The public side, called by the software itself.
export const gateParams = z.object({ key: gateKey });
export const gateLoginBody = z.strictObject({
  loginId: z.string().trim().toLowerCase().min(1).max(80),
  password: z.string().min(1).max(200),
});
export const gateOpenBody = z.strictObject({ token: z.string().max(300).nullish() });
