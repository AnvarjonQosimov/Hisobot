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

const receiveAttachment = (req, ownerUid) =>
  new Promise((resolve, reject) => {
    let uploadStream;
    let hasFile = false;
    let settled = false;
    let size = 0;
    let fileInfo;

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
          fields: 2,
          fieldNameSize: 100,
          fieldSize: 256,
          files: 2,
          fileSize: MAX_FILE_BYTES,
        },
      });
    } catch (error) {
      fail(new ApiError(400, "invalid-upload", "A multipart file upload is required."));
      return;
    }

    busboy.on("file", (fieldName, file, info) => {
      if (fieldName !== "file" || hasFile) {
        file.resume();
        fail(new ApiError(400, "invalid-upload", "Upload exactly one file."));
        return;
      }

      hasFile = true;
      fileInfo = {
        name: safeFilename(info.filename),
        type: safeContentType(info.mimeType),
      };
      uploadStream = attachmentBucket.openUploadStream(fileInfo.name, {
        metadata: {
          ownerUid,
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
        });
      });
      file.pipe(uploadStream);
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
    const uploaded = await receiveAttachment(req, req.user.uid);
    return res.status(201).json({
      ...uploaded,
      ownerUid: req.user.uid,
      storageType: "backend",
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

app.get("/api/attachments/:id", requireAuthentication, async (req, res) => {
  let id;
  try {
    id = parseObjectId(req.params.id);
  } catch (error) {
    return res.status(error.status).json({ error: { code: error.code } });
  }

  try {
    const file = await database
      .collection("completedWorkAttachments.files")
      .findOne({ _id: id, "metadata.ownerUid": req.user.uid });
    if (!file) return res.status(404).json({ error: { code: "attachment-not-found" } });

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
    console.error("Attachment read failed:", error.code || error.name);
    if (!res.headersSent) {
      return res.status(500).json({ error: { code: "attachment-read-failed" } });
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
    const file = await database
      .collection("completedWorkAttachments.files")
      .findOne({ _id: id, "metadata.ownerUid": req.user.uid });
    if (!file) return res.status(404).json({ error: { code: "attachment-not-found" } });
    await attachmentBucket.delete(id);
    return res.sendStatus(204);
  } catch (error) {
    console.error("Attachment delete failed:", error.code || error.name);
    return res.status(500).json({ error: { code: "attachment-delete-failed" } });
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
