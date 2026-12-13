import mongoose from 'mongoose';

// Login ids for our own software on the Links screen, and who opened it (docs/LINK_LOGIN.md).
//   link_accesses  one login id + password of one business partner or client, for ONE link
//   link_visits    one opening of the software (or one wrong password), with address and place
// Schema only: no methods (decision 0005).

const { ObjectId } = mongoose.Schema.Types;

export const LINK_ACCESS_KINDS = ['partner', 'client', 'other'];

const linkAccessSchema = new mongoose.Schema(
  {
    linkId: { type: ObjectId, ref: 'Link', required: true },
    name: { type: String, required: true, trim: true, maxlength: 160 },
    kind: { type: String, enum: LINK_ACCESS_KINDS, default: 'client' },
    loginId: { type: String, required: true, trim: true, lowercase: true, maxlength: 80 },
    // Sealed with lib/secretBox.js, like the other credentials of a link.
    passwordSealed: { type: String, required: true },
    isActive: { type: Boolean, default: true },
    openCount: { type: Number, default: 0 },
    lastOpenedAt: { type: Date, default: null },
    createdBy: { type: ObjectId, ref: 'User' },
    updatedBy: { type: ObjectId, ref: 'User' },
  },
  { timestamps: true, versionKey: false, collection: 'link_accesses' },
);
linkAccessSchema.index({ linkId: 1, loginId: 1 }, { unique: true });

const placeSchema = new mongoose.Schema(
  { city: String, region: String, country: String, network: String },
  { _id: false },
);

const linkVisitSchema = new mongoose.Schema(
  {
    linkId: { type: ObjectId, ref: 'Link', required: true },
    // null: opened while the login was off, or a wrong login id was typed.
    accessId: { type: ObjectId, ref: 'LinkAccess', default: null },
    // Kept as they were at that moment, so the history survives a deleted login.
    name: { type: String, default: '' },
    loginId: { type: String, default: '' },
    result: { type: String, enum: ['opened', 'failed'], required: true },
    ip: { type: String, default: '' },
    place: { type: placeSchema, default: null },
    userAgent: { type: String, default: '' },
    times: { type: Number, default: 1 }, // openings joined into this one visit
    lastSeenAt: { type: Date, required: true },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
    versionKey: false,
    collection: 'link_visits',
  },
);
linkVisitSchema.index({ linkId: 1, lastSeenAt: -1 });
linkVisitSchema.index({ ip: 1, createdAt: -1 });

export const LinkAccess =
  mongoose.models.LinkAccess ?? mongoose.model('LinkAccess', linkAccessSchema);
export const LinkVisit = mongoose.models.LinkVisit ?? mongoose.model('LinkVisit', linkVisitSchema);
