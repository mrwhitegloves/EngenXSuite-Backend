import { z } from 'zod';
import { CUSTOMER_NAME_MODES } from '../models/dataRoom.model.js';
import { dateRange, objectId, pagination, sortBy } from './common.js';

// Input rules of the investor data room: /api/data-room (signed in) and /api/public/room (the
// investor's link).

const text = (max) => z.string().trim().max(max);
const atLeastOne = (value) => Object.keys(value).length > 0;
const NOTHING = 'Nothing to change';

const webUrl = z
  .string()
  .trim()
  .max(500)
  .refine((value) => {
    try {
      return new URL(value).protocol === 'https:';
    } catch {
      return false;
    }
  }, 'Enter a full web address that starts with https://');

// ------------------------------------------------------------ settings

export const updateRoomSettingsBody = z
  .strictObject({
    open: z.boolean().optional(),
    ndaText: text(20000).min(50, 'The agreement is too short').optional(),
    welcomeNote: text(4000).optional(),
    highlights: z
      .array(
        z.strictObject({
          label: text(60).min(1, 'Enter a label'),
          value: text(40).min(1, 'Enter a value'),
        }),
      )
      .max(8, 'At most 8 numbers')
      .optional(),
    videoLinks: z
      .array(z.strictObject({ title: text(120).min(1, 'Enter a title'), url: webUrl }))
      .max(5, 'At most 5 videos')
      .optional(),
    defaultLinkDays: z.number().int().min(0).max(365).optional(),
    watermarkText: text(60).min(1, 'Enter the watermark word').optional(),
  })
  .refine(atLeastOne, NOTHING);

export const customerNamesBody = z.strictObject({ show: z.boolean() });

// ------------------------------------------------------------ sections and files

export const createSectionBody = z.strictObject({
  title: text(120).min(1, 'Enter a title'),
  description: text(1000).default(''),
});

export const updateSectionBody = z
  .strictObject({
    title: text(120).min(1, 'Enter a title').optional(),
    description: text(1000).optional(),
    hidden: z.boolean().optional(),
  })
  .refine(atLeastOne, NOTHING);

export const reorderBody = z.strictObject({ ids: z.array(objectId).max(500) });

// Multipart form fields arrive as text.
export const uploadFileBody = z.object({
  sectionId: objectId,
  title: text(160).optional(),
  description: text(1000).optional(),
  customerNames: z.enum(CUSTOMER_NAME_MODES).default('none'),
});

export const updateFileBody = z
  .strictObject({
    title: text(160).min(1, 'Enter a title').optional(),
    description: text(1000).optional(),
    sectionId: objectId.optional(),
    customerNames: z.enum(CUSTOMER_NAME_MODES).optional(),
    hidden: z.boolean().optional(),
  })
  .refine(atLeastOne, NOTHING);

// ------------------------------------------------------------ customers

const customerFields = {
  accountId: objectId.nullable(),
  realName: text(160),
  maskedName: text(160).min(1, 'Enter the name shown while names are hidden'),
  industry: text(80),
  region: text(80),
  results: text(2000),
  city: text(80),
  plants: text(300),
  contactName: text(120),
  contactDesignation: text(120),
  projectValuePaise: z.number().int().min(0).max(1e15).nullable(),
  namedDetails: text(2000),
  hidden: z.boolean(),
};

export const createCustomerBody = z
  .strictObject({
    ...Object.fromEntries(
      Object.entries(customerFields).map(([key, rule]) => [key, rule.optional()]),
    ),
    maskedName: customerFields.maskedName,
  })
  .refine(
    (value) => Boolean(value.accountId || value.realName),
    'Choose the company from Accounts or type its real name',
  );

export const updateCustomerBody = z
  .strictObject(
    Object.fromEntries(Object.entries(customerFields).map(([key, rule]) => [key, rule.optional()])),
  )
  .refine(atLeastOne, NOTHING);

// ------------------------------------------------------------ investors

const investorFields = {
  name: text(120).min(1, 'Enter the investor’s name'),
  firm: text(160),
  email: z.union([z.literal(''), z.email('Enter a valid email address').max(254)]),
  phone_number: text(30),
  statusId: objectId,
  ownerUserId: objectId.nullable(),
  notes: text(4000),
  expiresAt: z.coerce.date().nullable(),
};

export const createInvestorBody = z.strictObject({
  ...Object.fromEntries(
    Object.entries(investorFields).map(([key, rule]) => [key, rule.optional()]),
  ),
  name: investorFields.name,
});

export const updateInvestorBody = z
  .strictObject(
    Object.fromEntries(Object.entries(investorFields).map(([key, rule]) => [key, rule.optional()])),
  )
  .refine(atLeastOne, NOTHING);

export const listInvestorsQuery = z.object({
  search: text(100).optional(),
  statusId: objectId.optional(),
  opened: z.enum(['yes', 'no']).optional(),
  nda: z.enum(['yes', 'no']).optional(),
  ...dateRange,
  sort: sortBy(['name', 'firm', 'createdAt', 'lastSeenAt', 'totalSeconds']),
  ...pagination,
});

export const linkOffBody = z.strictObject({ off: z.boolean() });

// ------------------------------------------------------------ the investor's link

// 32 random bytes in base64url: 43 characters.
export const roomCodeParams = z.object({
  code: z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'This link does not work.'),
});

export const roomFileParams = roomCodeParams.extend({ fileId: objectId });

export const acceptNdaBody = z.strictObject({
  name: text(120).min(2, 'Type your full name'),
  version: z.number().int().min(1),
  agree: z.literal(true, { error: 'Tick the box to agree' }),
});

export const beatBody = z.strictObject({
  visitId: objectId,
  fileId: objectId.optional(),
  page: z.number().int().min(1).max(10000).optional(),
  seconds: z.number().min(0).max(60),
});
