const crypto = require("node:crypto");

const CERTS_URL =
  "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com";
const certCache = {
  expiresAt: 0,
  values: null,
  pending: null,
};

class AuthError extends Error {
  constructor(message, status = 401, code = "invalid-token") {
    super(message);
    this.name = "AuthError";
    this.status = status;
    this.code = code;
  }
}

const decodeJson = (value) => JSON.parse(Buffer.from(value, "base64url").toString("utf8"));

const loadCertificates = async () => {
  if (certCache.values && certCache.expiresAt > Date.now()) return certCache.values;
  if (certCache.pending) return certCache.pending;

  certCache.pending = (async () => {
    let response;
    try {
      response = await fetch(CERTS_URL, { signal: AbortSignal.timeout(5000) });
    } catch (error) {
      throw new AuthError("Token verification service is unavailable.", 503, "auth-unavailable");
    }
    if (!response.ok) {
      throw new AuthError("Token verification service is unavailable.", 503, "auth-unavailable");
    }

    let certificates;
    try {
      certificates = await response.json();
    } catch (error) {
      throw new AuthError("Token verification service is unavailable.", 503, "auth-unavailable");
    }
    const cacheControl = response.headers.get("cache-control") || "";
    const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
    const maxAgeSeconds = maxAgeMatch ? Number(maxAgeMatch[1]) : 3600;
    certCache.values = certificates;
    certCache.expiresAt = Date.now() + maxAgeSeconds * 1000;
    return certificates;
  })();

  try {
    return await certCache.pending;
  } finally {
    certCache.pending = null;
  }
};

const verifyFirebaseIdToken = async (token, projectId) => {
  if (typeof token !== "string" || !projectId) {
    throw new AuthError("A valid Firebase ID token is required.");
  }

  const parts = token.split(".");
  if (parts.length !== 3) throw new AuthError("Malformed Firebase ID token.");

  let header;
  let claims;
  try {
    header = decodeJson(parts[0]);
    claims = decodeJson(parts[1]);
  } catch (error) {
    throw new AuthError("Malformed Firebase ID token.");
  }
  if (header.alg !== "RS256" || typeof header.kid !== "string") {
    throw new AuthError("Unsupported Firebase ID token.");
  }

  const certificates = await loadCertificates();
  const certificate = certificates[header.kid];
  if (!certificate) throw new AuthError("Unknown Firebase ID token key.");

  const signatureIsValid = crypto.verify(
    "RSA-SHA256",
    Buffer.from(`${parts[0]}.${parts[1]}`),
    certificate,
    Buffer.from(parts[2], "base64url"),
  );
  const now = Math.floor(Date.now() / 1000);
  if (
    !signatureIsValid ||
    claims.aud !== projectId ||
    claims.iss !== `https://securetoken.google.com/${projectId}` ||
    typeof claims.sub !== "string" ||
    claims.sub.length === 0 ||
    claims.sub.length > 128 ||
    !Number.isInteger(claims.exp) ||
    claims.exp <= now ||
    !Number.isInteger(claims.iat) ||
    claims.iat > now + 60 ||
    !Number.isInteger(claims.auth_time) ||
    claims.auth_time > now + 60
  ) {
    throw new AuthError("Firebase ID token is invalid or expired.");
  }

  return {
    uid: claims.sub,
    email: typeof claims.email === "string" ? claims.email : "",
    emailVerified: claims.email_verified === true,
  };
};

const resetCertificateCache = () => {
  certCache.expiresAt = 0;
  certCache.values = null;
  certCache.pending = null;
};

module.exports = { AuthError, resetCertificateCache, verifyFirebaseIdToken };
