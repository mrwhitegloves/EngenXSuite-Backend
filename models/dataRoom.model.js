import mongoose from 'mongoose';

// The investor data room (decision 0018, docs/DATA_ROOM.md). Level 1 (teaser) for now; every
// section, file and investor carries a `level`, so Level 2 (due diligence) needs no data change.
// Schema only: no methods (decision 0005).

const { ObjectId } = mongoose.Schema.Types;

// Which room a file belongs to when customer names are switched on or off.
//   none      : no customer names inside; always shown
//   named     : shows customer names; shown only while the names switch is ON
//   anonymous : the version without names; shown only while the switch is OFF
export const CUSTOMER_NAME_MODES = ['none', 'named', 'anonymous'];
export const ROOM_LEVELS = [1, 2];

// A folder of the room, shown in this order.
const sectionSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true, maxlength: 120 },
    description: { type: String, trim: true, maxlength: 1000, default: '' },
    order: { type: Number, required: true },
    level: { type: Number, enum: ROOM_LEVELS, default: 1 },
    hidden: { type: Boolean, default: false },
  },
  { timestamps: true, versionKey: false },
);
sectionSchema.index({ order: 1 });

// One file of a section. Always a PDF in storage (a picture is turned into one at upload), so
// one viewer and one watermark path serve everything.
const fileSchema = new mongoose.Schema(
  {
    sectionId: { type: ObjectId, required: true },
    title: { type: String, required: true, trim: true, maxlength: 160 },
    description: { type: String, trim: true, maxlength: 1000, default: '' },
    // The S3 key (private bucket, under data-room/files/). Never sent to a browser.
    storageKey: { type: String, required: true },
    originalName: { type: String, trim: true, maxlength: 255, default: '' },
    size: { type: Number, required: true },
    pageCount: { type: Number, required: true },
    order: { type: Number, required: true },
    level: { type: Number, enum: ROOM_LEVELS, default: 1 },
    hidden: { type: Boolean, default: false },
    customerNames: { type: String, enum: CUSTOMER_NAME_MODES, default: 'none' },
    uploadedBy: { type: ObjectId, ref: 'User' },
  },
  { timestamps: true, versionKey: false },
);
fileSchema.index({ sectionId: 1, order: 1 });

// A customer shown in the room. Two faces: the masked one (names switch OFF) and the real one
// (ON). A customer contact's phone or email is never stored here and never shown.
const customerSchema = new mongoose.Schema(
  {
    // A CRM company: its current name is the real name (one source of truth).
    accountId: { type: ObjectId, ref: 'Account', default: null },
    // The real name when no CRM company is linked.
    realName: { type: String, trim: true, maxlength: 160, default: '' },
    // Shown while names are OFF, e.g. "A leading cement manufacturer, Gujarat".
    maskedName: { type: String, required: true, trim: true, maxlength: 160 },
    // Shown in both modes.
    industry: { type: String, trim: true, maxlength: 80, default: '' },
    region: { type: String, trim: true, maxlength: 80, default: '' },
    results: { type: String, trim: true, maxlength: 2000, default: '' },
    // Shown only while names are ON.
    city: { type: String, trim: true, maxlength: 80, default: '' },
    plants: { type: String, trim: true, maxlength: 300, default: '' },
    contactName: { type: String, trim: true, maxlength: 120, default: '' },
    contactDesignation: { type: String, trim: true, maxlength: 120, default: '' },
    projectValuePaise: { type: Number, min: 0, default: null },
    namedDetails: { type: String, trim: true, maxlength: 2000, default: '' },
    order: { type: Number, required: true },
    hidden: { type: Boolean, default: false },
  },
  { timestamps: true, versionKey: false },
);
customerSchema.index({ order: 1 });

// One investor and their personal link. The link's code is kept only as a hash (to find the
// investor) and sealed (lib/secretBox.js) so the founder can copy the link again.
const investorSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    firm: { type: String, trim: true, maxlength: 160, default: '' },
    // For our own records only; never checked when the link is opened.
    email: { type: String, trim: true, lowercase: true, maxlength: 254, default: '' },
    phone_number: { type: String, trim: true, maxlength: 20, default: '' },
    statusId: { type: ObjectId, ref: 'InvestorStatus', required: true },
    // The person of our team who looks after this investor.
    ownerUserId: { type: ObjectId, ref: 'User', default: null },
    notes: { type: String, trim: true, maxlength: 4000, default: '' },
    level: { type: Number, enum: ROOM_LEVELS, default: 1 },
    codeHash: { type: String, required: true, unique: true },
    codeSealed: { type: String, default: null },
    linkCreatedAt: { type: Date, required: true },
    expiresAt: { type: Date, default: null },
    revokedAt: { type: Date, default: null },
    nda: {
      version: { type: Number },
      text: { type: String },
      name: { type: String, trim: true, maxlength: 120 },
      acceptedAt: { type: Date },
      ip: { type: String, maxlength: 64 },
      userAgent: { type: String, maxlength: 400 },
    },
    firstOpenedAt: { type: Date, default: null },
    lastSeenAt: { type: Date, default: null },
    totalSeconds: { type: Number, default: 0 },
    visitCount: { type: Number, default: 0 },
    createdBy: { type: ObjectId, ref: 'User' },
  },
  { timestamps: true, versionKey: false },
);
investorSchema.index({ lastSeenAt: -1 });
investorSchema.index({ statusId: 1 });

// One sitting of an investor in the room (from opening it to the last heartbeat).
const visitSchema = new mongoose.Schema(
  {
    investorId: { type: ObjectId, required: true },
    startedAt: { type: Date, required: true },
    lastSeenAt: { type: Date, required: true },
    seconds: { type: Number, default: 0 },
    ip: { type: String, maxlength: 64 },
    userAgent: { type: String, maxlength: 400 },
  },
  { versionKey: false },
);
visitSchema.index({ investorId: 1, startedAt: -1 });
visitSchema.index({ startedAt: -1 });

// Reading time of one page of one file in one visit (raised by the heartbeat).
const pageViewSchema = new mongoose.Schema(
  {
    investorId: { type: ObjectId, required: true },
    visitId: { type: ObjectId, required: true },
    fileId: { type: ObjectId, required: true },
    page: { type: Number, required: true },
    seconds: { type: Number, default: 0 },
    lastSeenAt: { type: Date },
  },
  { versionKey: false },
);
pageViewSchema.index({ visitId: 1, fileId: 1, page: 1 }, { unique: true });
pageViewSchema.index({ investorId: 1, fileId: 1 });
pageViewSchema.index({ fileId: 1 });

// The room's own settings: one document, key "main".
const settingsSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true, default: 'main' },
    // Off: every investor link answers "closed".
    open: { type: Boolean, default: true },
    showCustomerNames: { type: Boolean, default: false },
    namesChangedAt: { type: Date, default: null },
    namesChangedBy: { type: ObjectId, ref: 'User', default: null },
    ndaText: { type: String, maxlength: 20000 },
    ndaVersion: { type: Number, default: 1 },
    welcomeNote: { type: String, maxlength: 4000, default: '' },
    highlights: {
      type: [
        {
          _id: false,
          label: { type: String, trim: true, maxlength: 60 },
          value: { type: String, trim: true, maxlength: 40 },
        },
      ],
      default: [],
    },
    videoLinks: {
      type: [
        {
          _id: false,
          title: { type: String, trim: true, maxlength: 120 },
          url: { type: String, trim: true, maxlength: 500 },
        },
      ],
      default: [],
    },
    // A new link ends after this many days; 0 = no end date.
    defaultLinkDays: { type: Number, min: 0, max: 365, default: 30 },
    watermarkText: { type: String, trim: true, maxlength: 60, default: 'Confidential' },
    // Raised on every change an open investor page must redraw for.
    version: { type: Number, default: 1 },
  },
  { timestamps: true, versionKey: false },
);

const model = (name, schema, collection) =>
  mongoose.models[name] ?? mongoose.model(name, schema, collection);

export const DataRoomSection = model('DataRoomSection', sectionSchema, 'data_room_sections');
export const DataRoomFile = model('DataRoomFile', fileSchema, 'data_room_files');
export const DataRoomCustomer = model('DataRoomCustomer', customerSchema, 'data_room_customers');
export const DataRoomInvestor = model('DataRoomInvestor', investorSchema, 'data_room_investors');
export const DataRoomVisit = model('DataRoomVisit', visitSchema, 'data_room_visits');
export const DataRoomPageView = model('DataRoomPageView', pageViewSchema, 'data_room_page_views');
export const DataRoomSettings = model('DataRoomSettings', settingsSchema, 'data_room_settings');
