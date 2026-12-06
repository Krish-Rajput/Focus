// Tiny in-memory stand-in for the subset of the MongoDB driver this app uses.
// ONLY used for local development / tests when MONGODB_URI is not set (never in production).

function clone(v) { return v === undefined ? v : structuredClone(v); }
function cmpVal(v) { return v instanceof Date ? v.getTime() : v; }

function getPath(doc, path) {
  return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), doc);
}
function setPath(doc, path, val) {
  const parts = path.split('.');
  let o = doc;
  for (let i = 0; i < parts.length - 1; i++) {
    if (typeof o[parts[i]] !== 'object' || o[parts[i]] === null) o[parts[i]] = {};
    o = o[parts[i]];
  }
  o[parts[parts.length - 1]] = val;
}
function unsetPath(doc, path) {
  const parts = path.split('.');
  let o = doc;
  for (let i = 0; i < parts.length - 1; i++) { o = o && o[parts[i]]; if (!o) return; }
  delete o[parts[parts.length - 1]];
}

function matches(doc, filter) {
  return Object.entries(filter || {}).every(([k, cond]) => {
    const v = getPath(doc, k);
    if (cond && typeof cond === 'object' && !(cond instanceof Date) && !Array.isArray(cond)) {
      return Object.entries(cond).every(([op, arg]) => {
        switch (op) {
          case '$gt': return v != null && cmpVal(v) > cmpVal(arg);
          case '$gte': return v != null && cmpVal(v) >= cmpVal(arg);
          case '$lt': return v != null && cmpVal(v) < cmpVal(arg);
          case '$ne': return cmpVal(v) !== cmpVal(arg);
          case '$in': return arg.map(cmpVal).includes(cmpVal(v));
          case '$exists': return (v !== undefined) === !!arg;
          default: throw new Error('memdb: unsupported operator ' + op);
        }
      });
    }
    return cmpVal(v) === cmpVal(cond);
  });
}

function applyUpdate(doc, update, isInsert) {
  if (update.$set) Object.entries(update.$set).forEach(([k, v]) => setPath(doc, k, clone(v)));
  if (update.$unset) Object.keys(update.$unset).forEach(k => unsetPath(doc, k));
  if (update.$inc) Object.entries(update.$inc).forEach(([k, v]) => setPath(doc, k, (getPath(doc, k) || 0) + v));
  if (isInsert && update.$setOnInsert) Object.entries(update.$setOnInsert).forEach(([k, v]) => setPath(doc, k, clone(v)));
}

class Collection {
  constructor() { this.docs = []; this.unique = []; }
  _checkUnique(doc, ignore) {
    for (const f of this.unique) {
      if (doc[f] == null) continue;
      if (this.docs.some(d => d !== ignore && cmpVal(d[f]) === cmpVal(doc[f]))) {
        const err = new Error('E11000 duplicate key error: ' + f);
        err.code = 11000;
        throw err;
      }
    }
  }
  async createIndex(spec, opts = {}) {
    const keys = Object.keys(spec);
    if (opts.unique && keys.length === 1) this.unique.push(keys[0]);
    return 'idx';
  }
  async findOne(filter) { const d = this.docs.find(x => matches(x, filter)); return d ? clone(d) : null; }
  find(filter) {
    let list = this.docs.filter(x => matches(x, filter)).map(clone);
    const cursor = {
      sort(spec) {
        const [[k, dir]] = Object.entries(spec);
        list.sort((a, b) => (cmpVal(a[k]) > cmpVal(b[k]) ? 1 : cmpVal(a[k]) < cmpVal(b[k]) ? -1 : 0) * dir);
        return cursor;
      },
      limit(n) { list = list.slice(0, n); return cursor; },
      project() { return cursor; },
      async toArray() { return list; }
    };
    return cursor;
  }
  async insertOne(doc) {
    if (doc._id !== undefined && this.docs.some(d => d._id === doc._id)) { const e = new Error('E11000 duplicate key error: _id'); e.code = 11000; throw e; }
    this._checkUnique(doc, null);
    this.docs.push(clone(doc));
    return { insertedId: doc._id };
  }
  async updateOne(filter, update, opts = {}) {
    const d = this.docs.find(x => matches(x, filter));
    if (d) { const before = clone(d); applyUpdate(d, update, false); try { this._checkUnique(d, d); } catch (e) { Object.keys(d).forEach(k => delete d[k]); Object.assign(d, before); throw e; } return { matchedCount: 1, modifiedCount: 1 }; }
    if (opts.upsert) {
      const nd = {};
      Object.entries(filter).forEach(([k, v]) => { if (!(v && typeof v === 'object' && !(v instanceof Date))) setPath(nd, k, clone(v)); });
      applyUpdate(nd, update, true);
      this._checkUnique(nd, null);
      this.docs.push(nd);
      return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1 };
    }
    return { matchedCount: 0, modifiedCount: 0 };
  }
  async findOneAndUpdate(filter, update, opts = {}) {
    const d = this.docs.find(x => matches(x, filter));
    if (!d) return null;
    const before = clone(d);
    applyUpdate(d, update, false);
    return clone(opts.returnDocument === 'after' ? d : before);
  }
  async replaceOne(filter, doc, opts = {}) {
    const i = this.docs.findIndex(x => matches(x, filter));
    if (i >= 0) { this.docs[i] = clone(doc); return { matchedCount: 1 }; }
    if (opts.upsert) { this.docs.push(clone(doc)); return { upsertedCount: 1 }; }
    return { matchedCount: 0 };
  }
  async deleteOne(filter) { const i = this.docs.findIndex(x => matches(x, filter)); if (i >= 0) this.docs.splice(i, 1); return { deletedCount: i >= 0 ? 1 : 0 }; }
  async deleteMany(filter) { const before = this.docs.length; this.docs = this.docs.filter(x => !matches(x, filter)); return { deletedCount: before - this.docs.length }; }
  async countDocuments(filter) { return this.docs.filter(x => matches(x, filter)).length; }
}

class MemDb {
  constructor() { this.cols = {}; }
  collection(name) { return (this.cols[name] = this.cols[name] || new Collection()); }
}

module.exports = { MemDb };
