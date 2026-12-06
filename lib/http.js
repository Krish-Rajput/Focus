const crypto = require('crypto');

function send(res, status, body) {
  return res.status(status).json(body);
}
const newId = () => crypto.randomBytes(12).toString('hex');

function parseBody(req) {
  let b = req.body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = null; } }
  return b && typeof b === 'object' && !Array.isArray(b) ? b : {};
}

module.exports = { send, newId, parseBody };
