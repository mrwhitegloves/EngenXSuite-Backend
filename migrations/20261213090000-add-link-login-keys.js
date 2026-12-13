// The login of our software links (docs/LINK_LOGIN.md): each software's code carries a fixed key.
// This gives the seven links that exist today the key written in their software's code. A link
// is found by its name (letters and digits only, any letter case). One that was renamed is left
// alone: its key is then typed on the Links screen (Login & tracking).
// The login itself stays switched off until someone switches it on.
// Rules: safe on any amount of data, "down" undoes "up", plain driver only.

const KEYS = {
  'Building Management System': 'building-management-system',
  'CCM & Boiler Digital Twin': 'ccm-boiler-digital-twin',
  'CNC FACTORY ANALYTIC': 'cnc-factory-analytic',
  'EV Automobile Intelligence Platform': 'ev-automobile-intelligence-platform',
  'Machine Digital Twin': 'machine-digital-twin',
  'Plant Traceability': 'plant-traceability',
  'Screen Printing Ink Manufacturing Digital Twin':
    'screen-printing-ink-manufacturing-digital-twin',
};

const plain = (text) =>
  String(text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

/** @param {import('mongodb').Db} db */
export async function up(db) {
  const links = db.collection('links');
  const all = await links.find({}, { projection: { name: 1, gateKey: 1 } }).toArray();
  const used = new Set(all.map((link) => link.gateKey).filter(Boolean));
  for (const [name, gateKey] of Object.entries(KEYS)) {
    const link = all.find((item) => !item.gateKey && plain(item.name) === plain(name));
    if (link && !used.has(gateKey)) {
      await links.updateOne({ _id: link._id }, { $set: { gateKey } });
    }
  }
}

/** @param {import('mongodb').Db} db */
export async function down(db) {
  await db
    .collection('links')
    .updateMany({ gateKey: { $in: Object.values(KEYS) } }, { $unset: { gateKey: '' } });
}
