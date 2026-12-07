const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const test = require("node:test");
const { resetCertificateCache, verifyFirebaseIdToken } = require("../firebaseAuth");

const createToken = (privateKey, kid, claims) => {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", kid, typ: "JWT" })).toString(
    "base64url",
  );
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const content = `${header}.${payload}`;
  const signature = crypto.sign("RSA-SHA256", Buffer.from(content), privateKey).toString(
    "base64url",
  );
  return `${content}.${signature}`;
};

test("accepts a signed Firebase token for the configured project", async (context) => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const kid = `test-${crypto.randomUUID()}`;
  const publicPem = publicKey.export({ format: "pem", type: "spki" });
  const originalFetch = global.fetch;
  global.fetch = async () =>
    new Response(JSON.stringify({ [kid]: publicPem }), {
      headers: { "cache-control": "max-age=60" },
    });
  context.after(() => {
    global.fetch = originalFetch;
    resetCertificateCache();
  });

  const now = Math.floor(Date.now() / 1000);
  const token = createToken(privateKey, kid, {
    aud: "test-project",
    auth_time: now,
    email: "worker@example.com",
    email_verified: true,
    exp: now + 3600,
    iat: now,
    iss: "https://securetoken.google.com/test-project",
    sub: "worker-123",
  });

  assert.deepEqual(await verifyFirebaseIdToken(token, "test-project"), {
    uid: "worker-123",
    email: "worker@example.com",
    emailVerified: true,
  });
});

test("rejects a token issued for a different Firebase project", async (context) => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const kid = `test-${crypto.randomUUID()}`;
  const publicPem = publicKey.export({ format: "pem", type: "spki" });
  const originalFetch = global.fetch;
  global.fetch = async () =>
    new Response(JSON.stringify({ [kid]: publicPem }), {
      headers: { "cache-control": "max-age=60" },
    });
  context.after(() => {
    global.fetch = originalFetch;
    resetCertificateCache();
  });

  const now = Math.floor(Date.now() / 1000);
  const token = createToken(privateKey, kid, {
    aud: "another-project",
    auth_time: now,
    exp: now + 3600,
    iat: now,
    iss: "https://securetoken.google.com/another-project",
    sub: "worker-123",
  });

  await assert.rejects(verifyFirebaseIdToken(token, "test-project"), {
    status: 401,
    message: "Firebase ID token is invalid or expired.",
  });
});
