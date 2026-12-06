import { auth } from "../Firebase/Firebase";

export const MAX_COMPLETED_WORK_ATTACHMENT_BYTES = 100 * 1024 * 1024;
export const MAX_COMPLETED_WORK_ATTACHMENTS = 10;

const DATABASE_NAME = "officereport-local-attachments";
const DATABASE_VERSION = 1;
const STORE_NAME = "completed-work-attachments";
let databasePromise;

const createAttachmentError = (code, message) => {
  const error = new Error(message);
  error.code = code;
  return error;
};

const getApiBaseUrl = () => {
  const apiBaseUrl = process.env.REACT_APP_ATTACHMENT_API_URL?.trim().replace(/\/+$/, "");
  if (!apiBaseUrl) {
    throw createAttachmentError(
      "attachment-api-not-configured",
      "Set REACT_APP_ATTACHMENT_API_URL to the deployed attachment API.",
    );
  }
  let parsedUrl;
  try {
    parsedUrl = new URL(apiBaseUrl);
  } catch (error) {
    throw createAttachmentError("attachment-api-invalid-url", "The attachment API URL is invalid.");
  }
  if (!["http:", "https:"].includes(parsedUrl.protocol)) {
    throw createAttachmentError("attachment-api-invalid-url", "The attachment API URL is invalid.");
  }
  return apiBaseUrl;
};

export const isAttachmentApiConfigured = () =>
  Boolean(process.env.REACT_APP_ATTACHMENT_API_URL?.trim());

export const getCompletedWorkEntryId = (workerId, item) => {
  if (item?.id !== undefined && item?.id !== null && String(item.id)) {
    return String(item.id);
  }

  const identity = JSON.stringify([
    workerId,
    item?.date || "",
    item?.work || "",
    item?.objectName || "",
    item?.percent || "",
    item?.type || "",
    item?.amount || "",
    item?.received || "",
    item?.currency || "",
    item?.receivedCurrency || "",
  ]);
  let firstHash = 2166136261;
  let secondHash = 5381;
  for (let index = 0; index < identity.length; index += 1) {
    const character = identity.charCodeAt(index);
    firstHash = Math.imul(firstHash ^ character, 16777619) >>> 0;
    secondHash = (Math.imul(secondHash, 33) ^ character) >>> 0;
  }
  return `legacy-${firstHash.toString(36)}-${secondHash.toString(36)}`;
};

const createAttachmentApiUrl = (path, accessContext = {}) => {
  const url = new URL(`${getApiBaseUrl()}${path}`);
  ["bossEmail", "workerId", "entryId"].forEach((key) => {
    if (accessContext[key] !== undefined && accessContext[key] !== null) {
      url.searchParams.set(key, String(accessContext[key]));
    }
  });
  return url.toString();
};

const getAuthToken = async (ownerUid) => {
  const user = auth.currentUser;
  if (!user || user.uid !== ownerUid) {
    throw createAttachmentError(
      "local-attachment-owner-mismatch",
      "This attachment belongs to another account.",
    );
  }
  return user.getIdToken();
};

const getResponseError = async (response) => {
  let body;
  try {
    body = await response.json();
  } catch (error) {
    body = null;
  }
  return createAttachmentError(
    body?.error?.code || "attachment-api-request-failed",
    body?.error?.message || "The attachment API request failed.",
  );
};

const openDatabase = () => {
  if (typeof indexedDB === "undefined") {
    return Promise.reject(
      createAttachmentError(
        "local-storage-unavailable",
        "This browser does not support local file storage.",
      ),
    );
  }
  if (!databasePromise) {
    databasePromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains(STORE_NAME)) {
          database.createObjectStore(STORE_NAME, { keyPath: "localId" });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () =>
        reject(
          request.error ||
            createAttachmentError("local-storage-open-failed", "Could not open local file storage."),
        );
      request.onblocked = () =>
        reject(
          createAttachmentError(
            "local-storage-blocked",
            "Close other OfficeReport tabs and try again.",
          ),
        );
    }).catch((error) => {
      databasePromise = undefined;
      throw error;
    });
  }
  return databasePromise;
};

export const uploadCompletedWorkAttachment = async (
  file,
  { ownerUid, workerId, entryId, bossEmail, onProgress },
) => {
  if (
    !file ||
    !ownerUid ||
    workerId === null ||
    workerId === undefined ||
    !entryId
  ) {
    throw new Error("Missing file or completed-work ownership details.");
  }
  if (file.size > MAX_COMPLETED_WORK_ATTACHMENT_BYTES) {
    throw new Error("Completed-work attachment exceeds the 100 MB size limit.");
  }

  const apiBaseUrl = getApiBaseUrl();
  const token = await getAuthToken(ownerUid);
  const formData = new FormData();
  formData.append("workerId", String(workerId));
  formData.append("entryId", String(entryId));
  if (bossEmail) formData.append("bossEmail", bossEmail);
  formData.append("file", file, file.name || "attachment");

  const attachment = await new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("POST", `${apiBaseUrl}/api/attachments`);
    request.setRequestHeader("Authorization", `Bearer ${token}`);
    request.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable) onProgress?.(event.loaded / event.total);
    });
    request.addEventListener("load", () => {
      let body;
      try {
        body = JSON.parse(request.responseText);
      } catch (error) {
        body = null;
      }
      if (request.status >= 200 && request.status < 300 && body?.id) {
        resolve(body);
      } else {
        reject(
          createAttachmentError(
            body?.error?.code || "attachment-api-request-failed",
            body?.error?.message || "The attachment API request failed.",
          ),
        );
      }
    });
    request.addEventListener("error", () =>
      reject(createAttachmentError("attachment-api-network-error", "Could not reach the attachment API.")),
    );
    request.addEventListener("abort", () =>
      reject(createAttachmentError("attachment-api-aborted", "The upload was interrupted.")),
    );
    request.send(formData);
  });

  onProgress?.(1);
  return { ...attachment, storageType: "backend" };
};

export const getCompletedWorkAttachmentFile = async (localId, ownerUid) => {
  if (!ownerUid || !localId?.startsWith(`${ownerUid}:`)) {
    throw createAttachmentError(
      "local-attachment-owner-mismatch",
      "This local attachment belongs to another account.",
    );
  }

  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readonly");
    const request = transaction.objectStore(STORE_NAME).get(localId);
    request.onsuccess = () => {
      const record = request.result;
      if (!record?.file) {
        reject(
          createAttachmentError(
            "local-attachment-not-found",
            "This file is not stored in the current browser.",
          ),
        );
        return;
      }
      resolve(record.file);
    };
    request.onerror = () =>
      reject(
        request.error ||
          createAttachmentError("local-attachment-read-failed", "Could not read the local file."),
      );
  });
};

export const getCompletedWorkAttachmentUrl = async (
  attachment,
  ownerUid,
  accessContext = {},
) => {
  if (typeof attachment === "string" && /^https?:\/\//i.test(attachment)) {
    return attachment;
  }
  if (
    typeof attachment?.url === "string" &&
    /^https?:\/\//i.test(attachment.url)
  ) {
    return attachment.url;
  }
  if (attachment?.storageType === "backend") {
    if (!ownerUid || !attachment.id) {
      throw createAttachmentError(
        "local-attachment-owner-mismatch",
        "Sign in to open this attachment.",
      );
    }
    const token = await getAuthToken(ownerUid);
    const response = await fetch(
      createAttachmentApiUrl(`/api/attachments/${encodeURIComponent(attachment.id)}`, accessContext),
      { headers: { Authorization: `Bearer ${token}` } },
    );
    if (!response.ok) throw await getResponseError(response);
    return URL.createObjectURL(await response.blob());
  }

  const localId = typeof attachment === "string" ? attachment : attachment?.localId;
  const file = await getCompletedWorkAttachmentFile(localId, ownerUid);
  return URL.createObjectURL(file);
};

export const deleteCompletedWorkAttachment = async (
  attachment,
  { ownerUid = attachment?.ownerUid, ...accessContext } = {},
) => {
  if (attachment?.storageType === "backend") {
    if (!ownerUid || !attachment.id) {
      throw createAttachmentError(
        "local-attachment-owner-mismatch",
        "Sign in to remove this attachment.",
      );
    }
    const token = await getAuthToken(ownerUid);
    const response = await fetch(
      createAttachmentApiUrl(`/api/attachments/${encodeURIComponent(attachment.id)}`, accessContext),
      {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      },
    );
    if (!response.ok) throw await getResponseError(response);
    return;
  }

  const localId = typeof attachment === "string" ? attachment : attachment?.localId;
  const database = await openDatabase();
  await new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    transaction.objectStore(STORE_NAME).delete(localId);
    transaction.oncomplete = resolve;
    transaction.onerror = () =>
      reject(
        transaction.error ||
          createAttachmentError("local-storage-delete-failed", "Could not remove the local file."),
      );
    transaction.onabort = () =>
      reject(
        transaction.error ||
          createAttachmentError("local-storage-delete-failed", "Could not remove the local file."),
      );
  });
};

export const listCompletedWorkAttachments = async ({
  ownerUid,
  workerId,
  entryId,
  bossEmail,
}) => {
  if (!ownerUid || workerId === null || workerId === undefined || !entryId || !bossEmail) {
    throw createAttachmentError(
      "attachment-context-required",
      "Worker, employer, and completed-work details are required.",
    );
  }
  const token = await getAuthToken(ownerUid);
  const response = await fetch(
    createAttachmentApiUrl("/api/attachments", { workerId, entryId, bossEmail }),
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (!response.ok) throw await getResponseError(response);
  const body = await response.json();
  return Array.isArray(body.attachments) ? body.attachments : [];
};
