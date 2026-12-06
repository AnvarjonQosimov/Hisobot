const Busboy = require("busboy");
const express = require("express");
const { GridFSBucket, MongoClient, ObjectId } = require("mongodb");
const { verifyFirebaseIdToken } = require("./firebaseAuth");

const MAX_FILE_BYTES = 100 * 1024 * 1024;
const FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID || "loginforofficereport";
const allowedOrigins = (
  process.env.ALLOWED_ORIGINS ||
  (process.env.NODE_ENV === "production" ? "" : "http://localhost:3000")
)
  .split(",")
  .map((origin) => origin.trim())
  .map((origin) => {
    try {
      return new URL(origin).origin;
    } catch (error) {
      return "";
    }
  })
  .filter(Boolean);

class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const app = express();
app.disable("x-powered-by");

let database;
let attachmentBucket;

app.use((req, res, next) => {
  const origin = req.get("origin");
  if (origin && !allowedOrigins.includes(origin)) {
    return res.status(403).json({ error: { code: "origin-not-allowed" } });
  }
  if (origin) {
    res.set("Access-Control-Allow-Origin", origin);
    res.set("Vary", "Origin");
  }
  res.set("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  res.set("Access-Control-Allow-Headers", "Authorization, Content-Type");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  return next();
});

const requireAuthentication = async (req, res, next) => {
  const authorization = req.get("authorization") || "";
  const match = authorization.match(/^Bearer ([^\s]+)$/);
  if (!match) {
    return res.status(401).json({ error: { code: "authentication-required" } });
  }

  try {
    req.user = await verifyFirebaseIdToken(match[1], FIREBASE_PROJECT_ID);
    req.firebaseIdToken = match[1];
    return next();
  } catch (error) {
    const status = Number.isInteger(error.status) ? error.status : 401;
    const code = error.code || "invalid-token";
    return res.status(status).json({ error: { code } });
  }
};

const safeFilename = (value) => {
  const filename = String(value || "attachment")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[\\/]/g, "_")
    .trim()
    .slice(0, 180);
  return filename || "attachment";
};

const safeContentType = (value) =>
  /^[a-z\d!#$&^_.+-]+\/[a-z\d!#$&^_.+-]+$/i.test(value || "")
    ? value
    : "application/octet-stream";

const normalizeEmail = (value) => String(value || "").trim().toLowerCase();

const firestoreDocumentUrl = (collection, documentId) =>
  `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    FIREBASE_PROJECT_ID,
  )}/databases/(default)/documents/${collection}/${encodeURIComponent(documentId)}`;

const readFirestoreDocument = async (req, collection, documentId) => {
  let response;
  try {
    response = await fetch(firestoreDocumentUrl(collection, documentId), {
      headers: { Authorization: `Bearer ${req.firebaseIdToken}` },
      signal: AbortSignal.timeout(5000),
    });
  } catch (error) {
    throw new ApiError(503, "worker-access-unavailable", "Worker access could not be verified.");
  }
  if (response.status === 403 || response.status === 404) return null;
  if (!response.ok) {
    throw new ApiError(503, "worker-access-unavailable", "Worker access could not be verified.");
  }
  return response.json();
};

const firestoreFieldValue = (field) =>
  field?.stringValue ?? field?.integerValue ?? field?.doubleValue ?? null;

const verifyWorkerAccess = async (req, bossEmail, workerId) => {
  const email = normalizeEmail(req.user.email);
  if (!email || !bossEmail || workerId === undefined) {
    return false;
  }

  const access = await readFirestoreDocument(req, "workerAccess", email);
  const fields = access?.fields || {};
  return (
    normalizeEmail(firestoreFieldValue(fields.ownerEmail)) === email &&
    firestoreFieldValue(fields.ownerUid) === req.user.uid &&
    normalizeEmail(firestoreFieldValue(fields.bossEmail)) === normalizeEmail(bossEmail) &&
    String(firestoreFieldValue(fields.workerId)) === String(workerId)
  );
};

const hasWorkerAttachmentReference = (document, attachmentId) => {
  const workerFields = document?.fields?.worker?.mapValue?.fields || {};
  return ["history", "objectWorkHistory"].some((historyKey) => {
    const entries = workerFields[historyKey]?.arrayValue?.values || [];
    return entries.some((entry) => {
      const attachmentValues =
        entry?.mapValue?.fields?.attachments?.arrayValue?.values || [];
      return attachmentValues.some((value) => {
        const fields = value?.mapValue?.fields;
        return (
          firestoreFieldValue(fields?.id) === attachmentId ||
          value?.stringValue === attachmentId
        );
      });
    });
  });
};

const authorizeAttachment = async (req, file, accessContext = req.query) => {
  const metadata = file.metadata || {};
  if (metadata.ownerUid === req.user.uid) return "owner";

  const email = normalizeEmail(req.user.email);
  if (email && email === normalizeEmail(metadata.bossEmail)) {
    return "boss";
  }

  const bossEmail = normalizeEmail(accessContext.bossEmail || metadata.bossEmail);
  const workerId = accessContext.workerId ?? metadata.workerId;
  const entryId = accessContext.entryId;
  if (!bossEmail || workerId === undefined || workerId === null) return null;
  if (
    metadata.workerId !== undefined &&
    (String(metadata.workerId) !== String(workerId) ||
      normalizeEmail(metadata.bossEmail) !== bossEmail ||
      (entryId && String(metadata.entryId) !== String(entryId)))
  ) {
    return null;
  }
  if (!(await verifyWorkerAccess(req, bossEmail, workerId))) return null;

  if (metadata.workerId === undefined) {
    const workerDocumentId = encodeURIComponent(`${bossEmail}:${String(workerId)}`);
    const workerDocument = await readFirestoreDocument(req, "workerData", workerDocumentId);
    if (!hasWorkerAttachmentReference(workerDocument, file._id.toString())) return null;
  }
  return "worker";
};

const receiveAttachment = (req) =>
  new Promise((resolve, reject) => {
    let uploadStream;
    let hasFile = false;
    let settled = false;
    let size = 0;
    let fileInfo;
    const fields = {};

    const fail = (error) => {
      if (settled) return;
      settled = true;
      if (uploadStream) {
        try {
          uploadStream.abort().catch(() => {});
        } catch (abortError) {
          console.error("Could not abort an incomplete attachment upload.");
        }
      }
      reject(error);
    };

    let busboy;
    try {
      busboy = Busboy({
        headers: req.headers,
        limits: {
          fields: 3,
          fieldNameSize: 100,
          fieldSize: 512,
          files: 2,
          fileSize: MAX_FILE_BYTES,
        },
      });
    } catch (error) {
      fail(new ApiError(400, "invalid-upload", "A multipart file upload is required."));
      return;
    }

    busboy.on("field", (fieldName, value) => {
      if (!["workerId", "entryId", "bossEmail"].includes(fieldName) || fields[fieldName]) {
        fail(new ApiError(400, "invalid-upload", "The upload details are invalid."));
        return;
      }
      fields[fieldName] = value;
    });

    busboy.on("file", (fieldName, file, info) => {
      if (settled) {
        file.resume();
        return;
      }
      if (fieldName !== "file" || hasFile) {
        file.resume();
        fail(new ApiError(400, "invalid-upload", "Upload exactly one file."));
        return;
      }

      hasFile = true;
      file.pause();
      void (async () => {
        const workerId = fields.workerId;
        const entryId = fields.entryId;
        const bossEmail = normalizeEmail(fields.bossEmail || req.user.email);
        if (
          !workerId ||
          !entryId ||
          workerId.length > 128 ||
          entryId.length > 256 ||
          !bossEmail.includes("@")
        ) {
          throw new ApiError(400, "invalid-upload", "The upload details are invalid.");
        }
        const isBoss = normalizeEmail(req.user.email) === bossEmail;
        const isWorker = await verifyWorkerAccess(req, bossEmail, workerId);
        if (!isBoss && !isWorker) {
          throw new ApiError(403, "worker-access-denied", "You cannot upload to this work entry.");
        }

        fileInfo = {
          name: safeFilename(info.filename),
          type: safeContentType(info.mimeType),
        };
        uploadStream = attachmentBucket.openUploadStream(fileInfo.name, {
          metadata: {
            ownerUid: req.user.uid,
            workerId,
            entryId,
            bossEmail,
            name: fileInfo.name,
            contentType: fileInfo.type,
          },
        });
        file.on("data", (chunk) => {
          size += chunk.length;
        });
        file.once("limit", () => {
          fail(new ApiError(413, "file-too-large", "Files must be 100 MB or less."));
        });
        uploadStream.once("error", () => {
          fail(new ApiError(500, "upload-failed", "The file could not be stored."));
        });
        uploadStream.once("finish", () => {
          if (settled) return;
          settled = true;
          resolve({
            id: uploadStream.id.toString(),
            name: fileInfo.name,
            type: fileInfo.type,
            size,
            uploadedAt: new Date().toISOString(),
            ownerUid: req.user.uid,
            workerId,
            entryId,
            bossEmail,
            storageType: "backend",
          });
        });
        file.pipe(uploadStream);
      })().catch((error) => {
        file.resume();
        fail(error);
      });
    });

    busboy.once("filesLimit", () => {
      fail(new ApiError(400, "invalid-upload", "Upload exactly one file."));
    });
    busboy.once("fieldsLimit", () => {
      fail(new ApiError(400, "invalid-upload", "The upload request has too many fields."));
    });
    busboy.once("error", () => {
      fail(new ApiError(400, "invalid-upload", "The upload request is malformed."));
    });
    busboy.once("finish", () => {
      if (!hasFile) {
        fail(new ApiError(400, "file-required", "Choose a file to upload."));
      }
    });
    req.once("aborted", () => {
      fail(new ApiError(400, "upload-aborted", "The upload was interrupted."));
    });
    req.pipe(busboy);
  });

const parseObjectId = (value) => {
  if (typeof value !== "string" || !/^[a-f\d]{24}$/i.test(value)) {
    throw new ApiError(400, "invalid-attachment-id", "The attachment id is invalid.");
  }
  return new ObjectId(value);
};

app.get("/healthz", async (req, res) => {
  try {
    await database.command({ ping: 1 });
    return res.json({ status: "ok" });
  } catch (error) {
    return res.status(503).json({ status: "unavailable" });
  }
});

app.post("/api/attachments", requireAuthentication, async (req, res) => {
  try {
    const uploaded = await receiveAttachment(req);
    return res.status(201).json({
      ...uploaded,
    });
  } catch (error) {
    const status = Number.isInteger(error.status) ? error.status : 500;
    if (status >= 500) console.error("Attachment upload failed:", error.code || error.name);
    return res.status(status).json({
      error: {
        code: error.code || "upload-failed",
        message:
          status < 500
            ? error.message || "The upload request is invalid."
            : "The file could not be stored.",
      },
    });
  }
});

app.get("/api/attachments", requireAuthentication, async (req, res) => {
  const bossEmail = normalizeEmail(req.query.bossEmail);
  const workerId = String(req.query.workerId || "");
  const entryId = String(req.query.entryId || "");
  if (!bossEmail || !workerId || !entryId) {
    return res.status(400).json({ error: { code: "attachment-context-required" } });
  }

  try {
    const isBoss = normalizeEmail(req.user.email) === bossEmail;
    const isWorker = isBoss ? false : await verifyWorkerAccess(req, bossEmail, workerId);
    if (!isBoss && !isWorker) {
      return res.status(403).json({ error: { code: "worker-access-denied" } });
    }

    const files = await database
      .collection("completedWorkAttachments.files")
      .find({
        "metadata.bossEmail": bossEmail,
        "metadata.workerId": workerId,
        "metadata.entryId": entryId,
      })
      .sort({ uploadDate: 1 })
      .toArray();
    return res.json({
      attachments: files.map((file) => ({
        id: file._id.toString(),
        name: safeFilename(file.metadata?.name || file.filename),
        type: file.metadata?.contentType || "application/octet-stream",
        size: file.length,
        ownerUid: file.metadata?.ownerUid,
        workerId: file.metadata?.workerId,
        entryId: file.metadata?.entryId,
        bossEmail: file.metadata?.bossEmail,
        storageType: "backend",
      })),
    });
  } catch (error) {
    const status = Number.isInteger(error.status) ? error.status : 500;
    console.error("Attachment list failed:", error.code || error.name);
    return res.status(status).json({ error: { code: error.code || "attachment-list-failed" } });
  }
});

app.get("/api/attachments/:id", requireAuthentication, async (req, res) => {
  let id;
  try {
    id = parseObjectId(req.params.id);
  } catch (error) {
    return res.status(error.status).json({ error: { code: error.code } });
  }

  try {
    const file = await database.collection("completedWorkAttachments.files").findOne({ _id: id });
    if (!file || !(await authorizeAttachment(req, file))) {
      return res.status(404).json({ error: { code: "attachment-not-found" } });
    }

    const filename = safeFilename(file.metadata?.name || file.filename);
    const asciiFilename = filename.replace(/["\\]/g, "_");
    res.set({
      "Cache-Control": "private, no-store",
      "Content-Disposition": `attachment; filename="${asciiFilename}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      "Content-Length": String(file.length),
      "Content-Type": file.metadata?.contentType || "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
    });

    const downloadStream = attachmentBucket.openDownloadStream(id);
    downloadStream.once("error", () => {
      if (!res.headersSent) res.status(404).json({ error: { code: "attachment-not-found" } });
      else res.destroy();
    });
    return downloadStream.pipe(res);
  } catch (error) {
    const status = Number.isInteger(error.status) ? error.status : 500;
    console.error("Attachment read failed:", error.code || error.name);
    if (!res.headersSent) {
      return res.status(status).json({ error: { code: error.code || "attachment-read-failed" } });
    }
    return res.destroy();
  }
});

app.delete("/api/attachments/:id", requireAuthentication, async (req, res) => {
  let id;
  try {
    id = parseObjectId(req.params.id);
  } catch (error) {
    return res.status(error.status).json({ error: { code: error.code } });
  }

  try {
    const file = await database.collection("completedWorkAttachments.files").findOne({ _id: id });
    if (!file) return res.status(404).json({ error: { code: "attachment-not-found" } });
    const access = await authorizeAttachment(req, file);
    if (!access || (access === "worker" && file.metadata?.ownerUid !== req.user.uid)) {
      return res.status(404).json({ error: { code: "attachment-not-found" } });
    }
    await attachmentBucket.delete(id);
    return res.sendStatus(204);
  } catch (error) {
    const status = Number.isInteger(error.status) ? error.status : 500;
    console.error("Attachment delete failed:", error.code || error.name);
    return res.status(status).json({ error: { code: error.code || "attachment-delete-failed" } });
  }
});

const start = async () => {
  const mongoUri = process.env.MONGODB_URI;
  const databaseName = process.env.MONGODB_DB || "officereport";
  if (!mongoUri) {
    throw new Error("Set MONGODB_URI in the server environment.");
  }
  if (process.env.NODE_ENV === "production" && !allowedOrigins.length) {
    throw new Error("Set ALLOWED_ORIGINS to the frontend origin in production.");
  }

  const client = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 10000 });
  await client.connect();
  database = client.db(databaseName);
  for (const collectionName of [
    "completedWorkAttachments.files",
    "completedWorkAttachments.chunks",
  ]) {
    try {
      await database.createCollection(collectionName);
    } catch (error) {
      if (error.code !== 48) throw error;
    }
  }
  attachmentBucket = new GridFSBucket(database, { bucketName: "completedWorkAttachments" });
  await database.command({ ping: 1 });

  const port = Number(process.env.PORT || 8080);
  app.listen(port, "0.0.0.0", () => {
    console.log(`OfficeReport attachment API listening on port ${port}.`);
  });
};

if (require.main === module) {
  start().catch((error) => {
    console.error("Attachment API startup failed:", error.name, error.code || "");
    process.exitCode = 1;
  });
}
