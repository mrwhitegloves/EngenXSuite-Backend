import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { PDFDocument } from 'pdf-lib';

// The investor data room (decision 0018): the admin screen (/api/data-room) and the investor's
// link (/api/public/room/:code). S3 is replaced by an in-memory fake that keeps the bytes.
Object.assign(process.env, { ENCRYPTION_KEY: randomBytes(32).toString('base64') });

const BUCKET_URL = 'https://test-bucket.s3.ap-south-1.amazonaws.com/';
const stored = new Map();
vi.mock('../infra/storage.js', () => ({
  isStorageConfigured: () => true,
  objectUrl: (key) => `${BUCKET_URL}${key}`,
  keyFromUrl: (url) => (url?.startsWith(BUCKET_URL) ? url.slice(BUCKET_URL.length) : null),
  uploadObject: async ({ key, body, contentType }) => {
    stored.set(key, { body, contentType });
    return `${BUCKET_URL}${key}`;
  },
  readObject: async (key) => stored.get(key)?.body ?? null,
  deleteObject: async (key) => {
    stored.delete(key);
  },
  toReadableUrl: async (url) => (url ? `${url}?X-Amz-Signature=test` : null),
}));

const { createApp } = await import('../app.js');
const { createSessionMiddleware } = await import('../middleware/session.js');
const { AuditLog } = await import('../models/auditLog.model.js');
const { Account } = await import('../models/account.model.js');
const { DataRoomInvestor, DataRoomPageView } = await import('../models/dataRoom.model.js');
const { Notification } = await import('../models/notification.model.js');
const { Role } = await import('../models/role.model.js');
const { InvestorStatus } = await import('../models/statusLists.model.js');
const { User } = await import('../models/user.model.js');
const { runSeed, seedInvestorStatuses, seedStatusLists } = await import('../seeds/seed.js');
const migration = await import('../migrations/20261202054604-add-data-room.js');
const { clearTestDb, startTestDb, stopTestDb } = await import('./helpers/testDb.js');
const mongoose = (await import('mongoose')).default;

const PASSWORD = 'correct-horse-battery';
const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

let app;
let ceo;
let manager;
let agent;
let pdfTwoPages;

async function makePdf(pages) {
  const doc = await PDFDocument.create();
  for (let index = 0; index < pages; index += 1) doc.addPage([595, 842]);
  return Buffer.from(await doc.save());
}

async function signedInAs(user) {
  const client = request.agent(app);
  await client.post('/api/auth/login').send({ email: user.email, password: PASSWORD });
  return client;
}

const codeOf = (link) => link.split('/room/')[1];
const room = (code, path = '') => `/api/public/room/${code}${path}`;

beforeAll(async () => {
  await startTestDb();
  app = createApp({ sessionMiddleware: createSessionMiddleware() });
  pdfTwoPages = await makePdf(2);
});
afterAll(stopTestDb);

beforeEach(async () => {
  stored.clear();
  await clearTestDb();
  await runSeed({ productName: 'P', companyName: 'Acme Industrial', workspaceDomain: 'engenx.in' });
  await seedStatusLists();
  await seedInvestorStatuses();
  const roles = Object.fromEntries((await Role.find()).map((role) => [role.name, role]));
  const make = (email, role) =>
    User.create({
      email,
      name: email,
      roleId: roles[role]._id,
      status: 'active',
      password: PASSWORD,
    });
  ceo = await make('ceo@engenx.in', 'CEO');
  manager = await make('manager@engenx.in', 'Sales Manager');
  agent = await make('agent@engenx.in', 'Sales Agent');
});

/** A section with a plain file, a file with names and its anonymous version. */
async function fillRoom(client) {
  const section = await client
    .post('/api/data-room/sections')
    .send({ title: 'Traction', description: 'Customers and pilots' });
  expect(section.status).toBe(201);
  const sectionId = section.body.data.id;
  const upload = (name, buffer, fields) =>
    client
      .post('/api/data-room/files')
      .field({ sectionId, ...fields })
      .attach('file', buffer, name);
  const plain = await upload('deck.pdf', pdfTwoPages, { title: 'Pitch deck' });
  const named = await upload('case.pdf', pdfTwoPages, {
    title: 'Case study (named)',
    customerNames: 'named',
  });
  const anonymous = await upload('case-anon.png', PNG_1PX, {
    title: 'Case study',
    customerNames: 'anonymous',
  });
  for (const answer of [plain, named, anonymous]) expect(answer.status).toBe(201);
  return {
    sectionId,
    plain: plain.body.data,
    named: named.body.data,
    anonymous: anonymous.body.data,
  };
}

async function newInvestor(client, body = {}) {
  const answer = await client
    .post('/api/data-room/investors')
    .send({ name: 'Riya Shah', firm: 'Blue Fund', ...body });
  expect(answer.status).toBe(201);
  return { investor: answer.body.data, code: codeOf(answer.body.data.link) };
}

async function signNda(code) {
  const opened = await request(app).get(room(code));
  expect(opened.status).toBe(200);
  const signed = await request(app)
    .post(room(code, '/nda'))
    .send({ name: 'Riya Shah', version: opened.body.data.nda.version, agree: true });
  expect(signed.status).toBe(200);
}

describe('permissions', () => {
  it('only people with the data_room feature reach the screen; the CEO has it', async () => {
    const owner = await signedInAs(ceo);
    expect((await owner.get('/api/data-room/overview')).status).toBe(200);
    const people = await owner.get('/api/data-room/people');
    expect(people.body.data.map((person) => person.name)).toContain('agent@engenx.in');
    expect(JSON.stringify(people.body.data)).not.toContain('password');
    for (const user of [manager, agent]) {
      const client = await signedInAs(user);
      expect((await client.get('/api/data-room/overview')).status).toBe(403);
      expect((await client.get('/api/data-room/investors')).status).toBe(403);
    }
    expect((await request(app).get('/api/data-room/overview')).status).toBe(401);
  });

  it('the customer-name switch needs "approve", not only "edit"', async () => {
    const role = await Role.findOne({ name: 'Sales Manager' });
    role.grants.push(
      ...['view', 'edit'].map((action) => ({ feature: 'data_room', action, scope: 'all' })),
    );
    await role.save();
    const client = await signedInAs(manager);
    expect((await client.patch('/api/data-room/settings').send({ welcomeNote: 'Hi' })).status).toBe(
      200,
    );
    const answer = await client.put('/api/data-room/settings/customer-names').send({ show: true });
    expect(answer.status).toBe(403);
  });
});

describe('content', () => {
  it('stores PDFs and pictures as PDFs with their page count', async () => {
    const client = await signedInAs(ceo);
    const { plain, anonymous } = await fillRoom(client);
    expect(plain.pageCount).toBe(2);
    expect(anonymous.pageCount).toBe(1);
    for (const { body, contentType } of stored.values()) {
      expect(contentType).toBe('application/pdf');
      expect(body.subarray(0, 5).toString()).toBe('%PDF-');
    }
    const sections = await client.get('/api/data-room/sections');
    expect(sections.body.data[0].files.map((file) => file.title)).toEqual([
      'Pitch deck',
      'Case study (named)',
      'Case study',
    ]);
  });

  it('refuses files that are not PDF, PNG or JPG, and a section that still has files', async () => {
    const client = await signedInAs(ceo);
    const { sectionId } = await fillRoom(client);
    const wrong = await client
      .post('/api/data-room/files')
      .field({ sectionId })
      .attach('file', Buffer.from('name,value\nA,1\n'), 'sheet.csv');
    expect(wrong.status).toBe(400);
    expect((await client.delete(`/api/data-room/sections/${sectionId}`)).status).toBe(409);
  });

  it('shows the founder a watermarked preview', async () => {
    const client = await signedInAs(ceo);
    const { plain } = await fillRoom(client);
    const preview = await client
      .get(`/api/data-room/files/${plain.id}/preview`)
      .buffer(true)
      .parse((res, done) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      });
    expect(preview.status).toBe(200);
    expect(preview.headers['content-type']).toContain('application/pdf');
    expect(preview.headers['cache-control']).toContain('no-store');
    const doc = await PDFDocument.load(preview.body);
    expect(doc.getPageCount()).toBe(2);
    expect(preview.body.length).toBeGreaterThan(pdfTwoPages.length);
  });
});

describe('investor links', () => {
  it('gives a unique link that can be copied again; the code itself is not stored', async () => {
    const client = await signedInAs(ceo);
    const { investor, code } = await newInvestor(client);
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(investor.statusName).toBe('Invited');
    expect(investor.expiresAt).not.toBeNull(); // 30 days by default
    const again = await client.get(`/api/data-room/investors/${investor.id}/link`);
    expect(codeOf(again.body.data.link)).toBe(code);
    const saved = await DataRoomInvestor.findById(investor.id).lean();
    expect(JSON.stringify(saved)).not.toContain(code);
    const second = await newInvestor(client, { name: 'Arjun' });
    expect(second.code).not.toBe(code);
  });

  it('a wrong code answers 404; a switched-off, expired or closed room answers 410', async () => {
    const client = await signedInAs(ceo);
    const { investor, code } = await newInvestor(client);
    expect((await request(app).get(room('x'.repeat(43)))).status).toBe(404);
    expect((await request(app).get(room('short'))).status).toBe(400);

    await client.put(`/api/data-room/investors/${investor.id}/link-off`).send({ off: true });
    const off = await request(app).get(room(code));
    expect(off.status).toBe(410);
    expect(off.body.error.message).toContain('Acme Industrial');
    await client.put(`/api/data-room/investors/${investor.id}/link-off`).send({ off: false });
    expect((await request(app).get(room(code))).status).toBe(200);

    await client
      .patch(`/api/data-room/investors/${investor.id}`)
      .send({ expiresAt: new Date(Date.now() - 1000).toISOString() });
    expect((await request(app).get(room(code))).status).toBe(410);
    await client.patch(`/api/data-room/investors/${investor.id}`).send({ expiresAt: null });

    await client.patch('/api/data-room/settings').send({ open: false });
    expect((await request(app).get(room(code))).status).toBe(410);
  });

  it('renewing makes a new link and the old one stops working', async () => {
    const client = await signedInAs(ceo);
    const { investor, code } = await newInvestor(client);
    const renewed = await client.post(`/api/data-room/investors/${investor.id}/renew-link`);
    const fresh = codeOf(renewed.body.data.link);
    expect(fresh).not.toBe(code);
    expect((await request(app).get(room(code))).status).toBe(404);
    expect((await request(app).get(room(fresh))).status).toBe(200);
    const audit = await AuditLog.find({ action: 'data_room.link_renewed' });
    expect(audit).toHaveLength(1);
  });
});

describe('the investor side', () => {
  it('shows nothing of the room before the NDA is signed', async () => {
    const client = await signedInAs(ceo);
    await fillRoom(client);
    const { investor, code } = await newInvestor(client);

    const opened = await request(app).get(room(code));
    expect(opened.body.data.ndaSigned).toBe(false);
    expect(opened.body.data.nda.text).toContain('Acme Industrial');
    expect(JSON.stringify(opened.body.data)).not.toContain('Traction');
    expect((await request(app).get(room(code, '/content'))).status).toBe(403);
    expect((await request(app).post(room(code, '/visit'))).status).toBe(403);

    // The first opening moves "Invited" to "Opened" and tells the CEO.
    const saved = await DataRoomInvestor.findById(investor.id).lean();
    expect(saved.firstOpenedAt).not.toBeNull();
    const opener = await InvestorStatus.findOne({ key: 'opened' });
    expect(String(saved.statusId)).toBe(String(opener._id));
    expect(await Notification.countDocuments({ userId: ceo._id, type: 'data_room_opened' })).toBe(
      1,
    );

    // No tick, or an old NDA version, is refused.
    const noTick = await request(app)
      .post(room(code, '/nda'))
      .send({ name: 'Riya Shah', version: 1, agree: false });
    expect(noTick.status).toBe(400);
    const old = await request(app)
      .post(room(code, '/nda'))
      .send({ name: 'Riya Shah', version: 99, agree: true });
    expect(old.status).toBe(409);

    await signNda(code);
    const content = await request(app).get(room(code, '/content'));
    expect(content.status).toBe(200);
    expect(content.body.data.sections[0].title).toBe('Traction');
    const record = await DataRoomInvestor.findById(investor.id).lean();
    expect(record.nda.name).toBe('Riya Shah');
    expect(record.nda.text).toContain('CONFIDENTIALITY');
    expect(await Notification.countDocuments({ type: 'data_room_nda_signed' })).toBe(1);
  });

  it('a changed NDA must be signed again', async () => {
    const client = await signedInAs(ceo);
    const { code } = await newInvestor(client);
    await signNda(code);
    await client
      .patch('/api/data-room/settings')
      .send({ ndaText: 'A new and much longer agreement text that the investor must read again.' });
    expect((await request(app).get(room(code, '/content'))).status).toBe(403);
    const opened = await request(app).get(room(code));
    expect(opened.body.data.nda.version).toBe(2);
  });

  it('the customer-name switch changes customers and file versions at once', async () => {
    const client = await signedInAs(ceo);
    const { plain, named, anonymous } = await fillRoom(client);
    const status = await mongoose.connection.db.collection('account_statuses').findOne({});
    const account = await Account.create({
      name: 'Shree Cement Ltd',
      nameKey: 'shree cement',
      accountCode: 'EGX-10001',
      statusId: status._id,
    });
    await client.post('/api/data-room/customers').send({
      accountId: String(account._id),
      maskedName: 'A leading cement maker, Rajasthan',
      industry: 'Cement',
      results: 'Downtime down 18%',
      city: 'Beawar',
      contactName: 'Mr. Rao',
      contactDesignation: 'Plant head',
    });
    const { code } = await newInvestor(client);
    await signNda(code);

    const hidden = (await request(app).get(room(code, '/content'))).body.data;
    expect(hidden.customers[0]).toEqual({
      id: expect.any(String),
      name: 'A leading cement maker, Rajasthan',
      named: false,
      industry: 'Cement',
      region: '',
      results: 'Downtime down 18%',
    });
    expect(JSON.stringify(hidden)).not.toContain('Shree');
    expect(JSON.stringify(hidden)).not.toContain('Rao');
    const titlesOff = hidden.sections[0].files.map((file) => file.id);
    expect(titlesOff).toEqual([plain.id, anonymous.id]);
    expect((await request(app).get(room(code, `/files/${named.id}`))).status).toBe(404);

    const before = (await request(app).get(room(code, '/state'))).body.data.version;
    await client.put('/api/data-room/settings/customer-names').send({ show: true });
    const after = (await request(app).get(room(code, '/state'))).body.data.version;
    expect(after).toBeGreaterThan(before);

    const shown = (await request(app).get(room(code, '/content'))).body.data;
    expect(shown.customers[0]).toMatchObject({
      name: 'Shree Cement Ltd',
      named: true,
      city: 'Beawar',
      contactName: 'Mr. Rao',
    });
    expect(shown.sections[0].files.map((file) => file.id)).toEqual([plain.id, named.id]);
    expect((await request(app).get(room(code, `/files/${anonymous.id}`))).status).toBe(404);
    expect(await AuditLog.countDocuments({ action: 'data_room.customer_names_shown' })).toBe(1);
  });

  it('sends files only watermarked, inline and uncached', async () => {
    const client = await signedInAs(ceo);
    const { plain } = await fillRoom(client);
    const { code } = await newInvestor(client);
    expect((await request(app).get(room(code, `/files/${plain.id}`))).status).toBe(403);
    await signNda(code);
    const file = await request(app)
      .get(room(code, `/files/${plain.id}`))
      .buffer(true)
      .parse((res, done) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      });
    expect(file.status).toBe(200);
    expect(file.headers['content-disposition']).toBe('inline');
    expect(file.headers['cache-control']).toContain('no-store');
    expect(file.body.equals(pdfTwoPages)).toBe(false);
    expect((await PDFDocument.load(file.body)).getPageCount()).toBe(2);
  });

  it('counts reading time per visit, file and page, and shows it to the founder', async () => {
    const client = await signedInAs(ceo);
    const { plain } = await fillRoom(client);
    const { investor, code } = await newInvestor(client);
    const other = await newInvestor(client, { name: 'Other investor' });
    await signNda(code);
    await signNda(other.code);

    const { visitId } = (await request(app).post(room(code, '/visit'))).body.data;
    const beat = (body) =>
      request(app)
        .post(room(code, '/beat'))
        .send({ visitId, ...body });
    expect((await beat({ fileId: plain.id, page: 1, seconds: 15 })).status).toBe(200);
    await beat({ fileId: plain.id, page: 1, seconds: 15 });
    await beat({ fileId: plain.id, page: 2, seconds: 50 }); // capped at 30
    await beat({ fileId: plain.id, page: 9, seconds: 10 }); // no such page: visit time only
    await beat({ seconds: 5 });

    // Another investor cannot write into this visit.
    const foreign = await request(app)
      .post(room(other.code, '/beat'))
      .send({ visitId, fileId: plain.id, page: 1, seconds: 15 });
    expect(foreign.status).toBe(404);

    const views = await DataRoomPageView.find({ investorId: investor.id }).sort({ page: 1 }).lean();
    expect(views.map((view) => [view.page, view.seconds])).toEqual([
      [1, 30],
      [2, 30],
    ]);

    const detail = (await client.get(`/api/data-room/investors/${investor.id}`)).body.data;
    expect(detail.totalSeconds).toBe(75);
    expect(detail.visitCount).toBe(1);
    expect(detail.isViewingNow).toBe(true);
    expect(detail.nda.name).toBe('Riya Shah');
    expect(detail.files[0]).toMatchObject({ title: 'Pitch deck', seconds: 60, pagesRead: 2 });

    const overview = (await client.get('/api/data-room/overview')).body.data;
    expect(overview).toMatchObject({ invited: 2, opened: 2, ndaSigned: 2, totalSeconds: 75 });
    expect(overview.viewingNow.map((item) => item.name)).toEqual(['Riya Shah']);
    expect(overview.topFiles[0]).toMatchObject({ title: 'Pitch deck', seconds: 60, investors: 1 });
    expect(overview.hotInvestors[0]).toMatchObject({ name: 'Riya Shah', seconds: 75 });

    const list = await client.get('/api/data-room/investors?nda=yes&sort=-totalSeconds');
    expect(list.body.data.map((item) => item.name)).toEqual(['Riya Shah', 'Other investor']);
  });

  it('deleting an investor removes their reading and stops the link', async () => {
    const client = await signedInAs(ceo);
    const { plain } = await fillRoom(client);
    const { investor, code } = await newInvestor(client);
    await signNda(code);
    const { visitId } = (await request(app).post(room(code, '/visit'))).body.data;
    await request(app)
      .post(room(code, '/beat'))
      .send({ visitId, fileId: plain.id, page: 1, seconds: 10 });
    expect((await client.delete(`/api/data-room/investors/${investor.id}`)).status).toBe(200);
    expect(await DataRoomPageView.countDocuments()).toBe(0);
    expect((await request(app).get(room(code))).status).toBe(404);
  });
});

describe('migration', () => {
  it('gives the CEO the feature and adds the investor statuses once', async () => {
    const db = mongoose.connection.db;
    await db
      .collection('roles')
      .updateOne({ name: 'CEO' }, { $pull: { grants: { feature: 'data_room' } } });
    await db.collection('investor_statuses').deleteMany({});
    await migration.up(db);
    await migration.up(db);
    const ceoRole = await db.collection('roles').findOne({ name: 'CEO' });
    expect(ceoRole.grants.filter((grant) => grant.feature === 'data_room')).toHaveLength(7);
    expect(await db.collection('investor_statuses').countDocuments()).toBe(7);
    await migration.down(db);
    const after = await db.collection('roles').findOne({ name: 'CEO' });
    expect(after.grants.some((grant) => grant.feature === 'data_room')).toBe(false);
  });
});
