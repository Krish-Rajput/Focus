const { OAuth2Client } = require('google-auth-library');

let client = null;

// Verifies the signature, issuer, expiry and audience (your Client ID) of a Google ID token.
// Exposed as an object so tests can replace `verify`.
module.exports = {
  async verify(idToken, audience) {
    client = client || new OAuth2Client();
    const ticket = await client.verifyIdToken({ idToken, audience });
    return ticket.getPayload();
  }
};
