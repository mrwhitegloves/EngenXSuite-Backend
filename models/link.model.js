import mongoose from 'mongoose';

// Links (founder, 2026-10-30): the team's useful web addresses with a name, a description,
// credentials as key/value pairs ("Email ID" = …) and a thumbnail picture.
// Credential values are sealed with lib/secretBox.js; only links.service opens them.
// The thumbnail is an S3 address (private bucket); answers carry a signed link.
// Schema only: no methods (decision 0005).

const credentialSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, trim: true, maxlength: 60 },
    valueSealed: { type: String, default: '' },
  },
  { _id: false },
);

const linkSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    url: { type: String, required: true, trim: true, maxlength: 2000 },
    description: { type: String, default: '', maxlength: 1000 },
    credentials: { type: [credentialSchema], default: [] },
    thumbnailUrl: { type: String, default: null },
    // The login of our own software (docs/LINK_LOGIN.md). `gateKey` is the name written in the
    // software's code; a link without one is an ordinary web address.
    gateKey: { type: String, trim: true, lowercase: true, maxlength: 60 },
    loginRequired: { type: Boolean, default: false },
    gateSeenAt: { type: Date, default: null }, // when the software last asked this server
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true, versionKey: false },
);
linkSchema.index({ name: 1 });
linkSchema.index({ gateKey: 1 }, { unique: true, sparse: true });

export const Link = mongoose.models.Link ?? mongoose.model('Link', linkSchema);
