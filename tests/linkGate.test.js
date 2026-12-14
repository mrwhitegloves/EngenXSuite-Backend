import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

// The login of our software links (docs/LINK_LOGIN.md): the admin side under /api/links and the
// public side the software calls. The address lookup is replaced by a fake.
Object.assign(process.env, {
  ENCRYPTION_KEY: randomBytes(32).toString('base64'),
  API_PUBLIC_URL: 'https://api.example.test',
});
const locateIp = vi.fn(async () => ({ city: 'Pune', region: 'Maharashtra', country: 'India' }));
vi.mock('../infra/ipLocation.js', () => ({ locateIp: (...args) => locateIp(...args) }));

const { createApp } = await import('../app.js');
const { createLinkLoginLimiters } = await import('../middleware/rateLimit.js');
const { createSessionMiddleware } = await import('../middleware/session.js');
const { errorHandler } = await import('../middleware/errorHandler.js');
const { AuditLog } = await import('../models/auditLog.model.js');
const { Link } = await import('../models/link.model.js');
const { LinkAccess, LinkVisit } = await import('../models/linkAccess.model.js');
const { Role } = await import('../models/role.model.js');
const { User } = await import('../models/user.model.js');
const { runSeed } = await import('../seeds/seed.js');
const migration = await import('../migrations/20261213090000-add-link-login-keys.js');
const { clearTestDb, startTestDb, stopTestDb } = await import('./helpers/testDb.js');
const mongoose = (await import('mongoose')).default;

const PASSWORD = 'correct-horse-battery';
const GATE = '/api/public/link-gate/plant-traceability';
const ACME = { name: 'Acme Steel', kind: 'client', loginId: 'Acme', password: 'acme-demo-1' };
// How a browser marks a request from a page of another website.
const OTHER_SITE = { Origin: 'https://plant.example.com', 'Sec-Fetch-Site': 'cross-site' };

let app;
let admin;
let agent;
let link;

async function signedInAs(user) {
  const client = request.agent(app);
  await client.post('/api/auth/login').send({ email: user.email, password: PASSWORD });
  return client;
}

const post = (path, body, ip = '49.36.1.1') =>
  request(app).post(`${GATE}${path}`).set(OTHER_SITE).set('X-Forwarded-For', ip).send(body);
const requireLogin = (loginRequired = true) =>
  Link.updateOne({ _id: link._id }, { $set: { loginRequired } });
const addAccess = async (data = ACME) =>
  (await admin.post(`/api/links/${link._id}/accesses`).send(data)).body.data;
const passOf = async ({ loginId, password } = ACME) =>
  (await post('/login', { loginId, password })).body.data.token;

beforeAll(async () => {
  await startTestDb();
  app = createApp({ sessionMiddleware: createSessionMiddleware() });
});
afterAll(stopTestDb);

beforeEach(async () => {
  locateIp.mockClear();
  await clearTestDb();
  await runSeed({ productName: 'P', companyName: 'C', workspaceDomain: 'engenx.in' });
  const roles = Object.fromEntries((await Role.find()).map((role) => [role.name, role]));
  const make = (email, role) =>
    User.create({
      email,
      name: email,
      roleId: roles[role]._id,
      status: 'active',
      password: PASSWORD,
    });
  admin = await signedInAs(await make('ceo@engenx.in', 'CEO'));
  agent = await signedInAs(await make('agent@engenx.in', 'Sales Agent'));
  link = await Link.create({
    name: 'Plant Traceability',
    url: 'https://plant.example.com',
    gateKey: 'plant-traceability',
  });
});

describe('login ids of a link', () => {
  it('adds, lists, edits and deletes a login; the password is sealed and never audited', async () => {
    const created = await admin.post(`/api/links/${link._id}/accesses`).send(ACME);
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({ ...ACME, loginId: 'acme', isActive: true });
    expect(JSON.stringify(await LinkAccess.find().lean())).not.toContain(ACME.password);

    const path = `/api/links/${link._id}/accesses/${created.body.data.id}`;
    const edited = await admin.patch(path).send({ name: 'Acme Ltd', password: 'another-pass-2' });
    expect(edited.body.data).toMatchObject({ name: 'Acme Ltd', password: 'another-pass-2' });

    const list = await admin.get(`/api/links/${link._id}/accesses?search=ltd`);
    expect(list.body.data).toHaveLength(1);
    expect((await admin.get(`/api/links/${link._id}`)).body.data.loginCount).toBe(1);

    const audit = JSON.stringify(await AuditLog.find({ entityType: 'link_accesses' }).lean());
    expect(audit).toContain('Acme Ltd');
    expect(audit).not.toContain(ACME.password);
    expect(audit).not.toContain('another-pass-2');

    expect((await admin.delete(path)).status).toBe(200);
    expect(await LinkAccess.countDocuments()).toBe(0);
  });

  it('refuses the same login id twice on one link, but not on two links', async () => {
    await addAccess();
    const again = await admin
      .post(`/api/links/${link._id}/accesses`)
      .send({ ...ACME, name: 'Other', loginId: 'ACME' });
    expect(again.status).toBe(409);
    const second = await Link.create({ name: 'B', url: 'https://b.example', gateKey: 'b-demo' });
    const other = await admin.post(`/api/links/${second._id}/accesses`).send(ACME);
    expect(other.status).toBe(201);
    // A login is reached only through its own link.
    const wrong = await admin
      .patch(`/api/links/${link._id}/accesses/${other.body.data.id}`)
      .send({ name: 'x' });
    expect(wrong.status).toBe(404);
  });

  it('only people with the links feature reach logins, visits and the switch', async () => {
    const base = `/api/links/${link._id}`;
    expect((await agent.get(base)).status).toBe(403);
    expect((await agent.get(`${base}/accesses`)).status).toBe(403);
    expect((await agent.get(`${base}/visits`)).status).toBe(403);
    expect((await agent.post(`${base}/accesses`).send(ACME)).status).toBe(403);
    const all = await agent.put('/api/links/login-required').send({ loginRequired: true });
    expect(all.status).toBe(403);
    expect((await request(app).get(`${base}/visits`)).status).toBe(401);
  });

  it('switches the login of one link and of all links; ordinary links are left alone', async () => {
    const ordinary = await Link.create({ name: 'Google Ads', url: 'https://ads.google.com' });
    const second = await Link.create({ name: 'B', url: 'https://b.example', gateKey: 'b-demo' });
    const one = await admin.patch(`/api/links/${link._id}`).send({ loginRequired: true });
    expect(one.body.data).toMatchObject({
      loginRequired: true,
      gateScriptUrl: 'https://api.example.test/api/public/link-gate/plant-traceability.js',
    });
    const refused = await admin.patch(`/api/links/${ordinary._id}`).send({ loginRequired: true });
    expect(refused.status).toBe(400);

    const on = await admin.put('/api/links/login-required').send({ loginRequired: true });
    expect(on.body.data.changed).toBe(1); // the first one was on already
    expect((await Link.findById(second._id).lean()).loginRequired).toBe(true);
    expect((await Link.findById(ordinary._id).lean()).loginRequired).toBe(false);
    const off = await admin.put('/api/links/login-required').send({ loginRequired: false });
    expect(off.body.data.changed).toBe(2);
  });

  it('a key belongs to one link', async () => {
    const second = await Link.create({ name: 'B', url: 'https://b.example' });
    const path = `/api/links/${second._id}`;
    expect((await admin.patch(path).send({ gateKey: 'plant-traceability' })).status).toBe(409);
    expect((await admin.patch(path).send({ gateKey: 'Not OK!' })).status).toBe(400);
    expect((await admin.patch(path).send({ gateKey: 'b-demo' })).body.data.gateKey).toBe('b-demo');
  });

  it('deleting a link removes its logins and visits', async () => {
    await addAccess();
    await post('/open', {});
    await admin.delete(`/api/links/${link._id}`);
    expect(await LinkAccess.countDocuments()).toBe(0);
    expect(await LinkVisit.countDocuments()).toBe(0);
  });
});

describe('the software asks for its login', () => {
  it('gets a script that other websites may load, and says when the login is on', async () => {
    const off = await request(app).get(`${GATE}.js`);
    expect(off.status).toBe(200);
    expect(off.headers['content-type']).toContain('text/javascript');
    expect(off.headers['cross-origin-resource-policy']).toBe('cross-origin');
    expect(off.headers['cache-control']).toBe('no-store');
    expect(off.text).toContain('"required":false');
    expect(() => new Function(off.text)).not.toThrow();
    await requireLogin();
    expect((await request(app).get(`${GATE}.js`)).text).toContain('"required":true');
    expect((await Link.findById(link._id).lean()).gateSeenAt).toBeTruthy();

    const unknown = await request(app).get('/api/public/link-gate/not-there.js');
    expect(unknown.status).toBe(200);
    expect(unknown.text).not.toContain('function');
  });

  it('answers the browser question before a request from another website', async () => {
    const response = await request(app).options(`${GATE}/login`).set(OTHER_SITE);
    expect(response.status).toBe(204);
    expect(response.headers['access-control-allow-origin']).toBe('*');
    expect(response.headers['access-control-allow-credentials']).toBeUndefined();
  });

  it('signs in, opens, and records who, from which address and place', async () => {
    await requireLogin();
    const access = await addAccess();
    expect((await post('/open', {})).status).toBe(401);

    const token = await passOf({ loginId: 'ACME', password: ACME.password });
    expect((await post('/open', { token })).status).toBe(200);
    expect((await post('/open', { token })).status).toBe(200); // a reload: the same visit
    expect((await post('/open', { token }, '8.8.4.4')).status).toBe(200); // another place

    await vi.waitFor(async () => {
      expect(await LinkVisit.countDocuments({ 'place.city': 'Pune' })).toBe(2);
    });
    const visits = (await admin.get(`/api/links/${link._id}/visits`)).body;
    expect(visits.meta.total).toBe(2);
    expect(visits.data[0]).toMatchObject({ ip: '8.8.4.4', times: 1 });
    expect(visits.data[1]).toMatchObject({
      accessId: access.id,
      name: 'Acme Steel',
      loginId: 'acme',
      result: 'opened',
      ip: '49.36.1.1',
      times: 2,
      place: { city: 'Pune', country: 'India' },
    });
    const list = await admin.get(`/api/links/${link._id}/accesses`);
    expect(list.body.data[0].openCount).toBe(3);
    expect(list.body.data[0].lastOpenedAt).toBeTruthy();
  });

  it('refuses a wrong password, a forged pass and a pass of another link', async () => {
    await requireLogin();
    await addAccess();
    const wrong = await post('/login', { loginId: 'acme', password: 'nope' });
    expect(wrong.status).toBe(401);
    expect(wrong.headers['access-control-allow-origin']).toBe('*'); // the page can read why
    const unknown = await post('/login', { loginId: 'nobody', password: 'nope' });
    expect(unknown.body.error.message).toBe(wrong.body.error.message);
    const failed = await admin.get(`/api/links/${link._id}/visits?result=failed`);
    expect(failed.body.data.map((visit) => visit.loginId).sort()).toEqual(['acme', 'nobody']);

    const token = await passOf();
    const [id, expires, signature] = token.split('.');
    expect(
      (await post('/open', { token: `${id}.${Number(expires) + 1}.${signature}` })).status,
    ).toBe(401);
    await Link.create({ name: 'B', url: 'https://b.e', gateKey: 'b-demo', loginRequired: true });
    const elsewhere = await request(app).post('/api/public/link-gate/b-demo/open').send({ token });
    expect(elsewhere.status).toBe(401);
  });

  it('a software server can check a pass without recording a visit', async () => {
    expect((await post('/check', {})).status).toBe(200); // the login is off: everyone may enter
    await requireLogin();
    const { id } = await addAccess();
    const token = await passOf();
    expect((await post('/check', { token })).status).toBe(200);
    expect((await post('/check', {})).status).toBe(401);
    expect((await post('/check', { token: `${token}x` })).status).toBe(401);
    await admin.patch(`/api/links/${link._id}/accesses/${id}`).send({ isActive: false });
    expect((await post('/check', { token })).status).toBe(401);
    expect(await LinkVisit.countDocuments()).toBe(0);
  });

  it('a new password, a switched-off and a deleted login end the pass', async () => {
    await requireLogin();
    const { id } = await addAccess();
    const path = `/api/links/${link._id}/accesses/${id}`;

    const first = await passOf();
    await admin.patch(path).send({ name: 'Acme', password: ACME.password }); // the same password
    expect((await post('/open', { token: first })).status).toBe(200);
    await admin.patch(path).send({ password: 'changed-pass-3' });
    expect((await post('/open', { token: first })).status).toBe(401);

    const second = await passOf({ loginId: 'acme', password: 'changed-pass-3' });
    await admin.patch(path).send({ isActive: false });
    expect((await post('/open', { token: second })).status).toBe(401);
    const refused = await post('/login', { loginId: 'acme', password: 'changed-pass-3' });
    expect(refused.status).toBe(403);

    await admin.patch(path).send({ isActive: true });
    expect((await post('/open', { token: second })).status).toBe(200);
    await admin.delete(path);
    expect((await post('/open', { token: second })).status).toBe(401);
  });

  it('a pass ends after seven days', async () => {
    await requireLogin();
    await addAccess();
    const token = await passOf();
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 8 * 24 * 60 * 60 * 1000);
    const late = await post('/open', { token });
    clock.mockRestore();
    expect(late.status).toBe(401);
  });

  it('with the login off it opens for everyone and is still recorded', async () => {
    expect((await post('/open', { token: null })).status).toBe(200);
    const { data } = (await admin.get(`/api/links/${link._id}/visits`)).body;
    expect(data).toHaveLength(1);
    expect(data[0]).toMatchObject({ accessId: null, name: '', result: 'opened' });
  });

  it('each link shows only its own visits', async () => {
    const second = await Link.create({ name: 'B', url: 'https://b.example', gateKey: 'b-demo' });
    await post('/open', {});
    expect((await admin.get(`/api/links/${second._id}/visits`)).body.data).toHaveLength(0);
  });

  it('limits tries per login id', async () => {
    const small = express();
    small.use(express.json());
    const limiters = createLinkLoginLimiters({ perAddress: 2, skip: () => false });
    small.post('/:key/login', limiters, (req, res) => res.json({}));
    small.use(errorHandler);
    const attempt = (loginId) => request(small).post('/limit-demo/login').send({ loginId });
    expect((await attempt('acme')).status).toBe(200);
    expect((await attempt('ACME ')).status).toBe(200);
    expect((await attempt('acme')).status).toBe(429);
    expect((await attempt('other')).status).toBe(200);
  });
});

describe('migration: keys for the links that exist', () => {
  it('finds links by name, leaves others alone, is safe twice and can be undone', async () => {
    await Link.deleteMany({});
    const links = mongoose.connection.db.collection('links');
    await links.insertMany([
      { name: 'CCM  & Boiler digital twin', url: 'https://a.example' },
      { name: 'Google Ads', url: 'https://ads.google.com' },
    ]);
    await migration.up(mongoose.connection.db);
    await migration.up(mongoose.connection.db);
    const rows = await links.find().sort({ name: 1 }).toArray();
    expect(rows.map((row) => row.gateKey)).toEqual(['ccm-boiler-digital-twin', undefined]);
    await migration.down(mongoose.connection.db);
    expect(await links.countDocuments({ gateKey: { $exists: true } })).toBe(0);
  });
});
