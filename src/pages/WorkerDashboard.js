import React, { useState, useEffect, useCallback } from "react";
import { createPortal } from "react-dom";
import "../styles/WorkerDashboard.css";
import "../styles/Hisobot.css";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { HiMenu, HiX } from "react-icons/hi";
import { db, auth } from "../Firebase/Firebase";
import { doc, onSnapshot, serverTimestamp, setDoc } from "firebase/firestore";
import { signOut } from "firebase/auth";
import Loading from "../components/Loading";
import { getWorkerDataId } from "../auth/firestoreOwnership";
import AttendanceCamera from "../components/AttendanceCamera";
import CompletedWorkMediaGallery from "../components/CompletedWorkMediaGallery";
import { getAttendanceDateParts, getAttendanceDay, getAttendanceRecordId } from "../utils/attendance";
import {
  deleteCompletedWorkAttachment,
  getCompletedWorkAttachmentUrl,
  getCompletedWorkEntryId,
  isAttachmentApiConfigured,
  listCompletedWorkAttachments,
  MAX_COMPLETED_WORK_ATTACHMENT_BYTES,
  MAX_COMPLETED_WORK_ATTACHMENTS,
  uploadCompletedWorkAttachment,
} from "../utils/completedWorkAttachments";
import "../styles/Davomat.css";

const getStoredWorkerId = () => {
  const storedWorkerId = localStorage.getItem("workerId");
  if (!storedWorkerId) return "";
  try {
    return JSON.parse(storedWorkerId);
  } catch {
    return storedWorkerId;
  }
};

function WorkerDashboard() {
  const navigate = useNavigate();
  const { t, i18n } = useTranslation();

  const [isOffline, setIsOffline] = useState(!window.navigator.onLine);

  // useEffect(() => {
  //   const handleStatus = () => setIsOffline(!window.navigator.onLine);
  //   window.addEventListener("online", handleStatus);
  //   window.addEventListener("offline", handleStatus);
  //   return () => {
  //     window.removeEventListener("online", handleStatus);
  //     window.removeEventListener("offline", handleStatus);
  //   };
  // }, []);

const [worker, setWorker] = useState(null);
const [loading, setLoading] = useState(true);
const [workerLoadError, setWorkerLoadError] = useState("");
const [isSidebarOpen, setIsSidebarOpen] = useState(false);
const [logoutDialog, setLogoutDialog] = useState(false);
const [isDetailModalOpen, setIsDetailModalOpen] = useState(false);
const [selectedAppearance, setSelectedAppearance] = useState(null);
const [attendanceRecord, setAttendanceRecord] = useState(null);
const [attendanceDayKey, setAttendanceDayKey] = useState(getAttendanceDay());
const [isAttendanceCameraOpen, setIsAttendanceCameraOpen] = useState(false);
const [isAttendanceSaving, setIsAttendanceSaving] = useState(false);
const currencySettingsEmail = auth.currentUser?.email?.toLowerCase() || "";
const [currencyDisplayMode, setCurrencyDisplayMode] = useState(() => {
  const savedMode = localStorage.getItem(`workerCurrencyDisplayMode_${currencySettingsEmail}`);
  return ["combined", "sum", "dollar"].includes(savedMode) ? savedMode : "combined";
});
const [dollarRate, setDollarRate] = useState(() => {
  const savedRate = Number(localStorage.getItem(`workerDollarRate_${currencySettingsEmail}`));
  return savedRate > 0 ? String(savedRate) : "12000";
});
const [isCurrencyModalOpen, setIsCurrencyModalOpen] = useState(false);
const [selectedCompletedWork, setSelectedCompletedWork] = useState(null);
const [completedWorkAttachmentMode, setCompletedWorkAttachmentMode] = useState("view");
const [selectedAttachmentPreview, setSelectedAttachmentPreview] = useState(null);
const [isAttachmentImageLightboxOpen, setIsAttachmentImageLightboxOpen] = useState(false);
const [loadedWorkMedia, setLoadedWorkMedia] = useState([]);
const [selectedAttachmentFiles, setSelectedAttachmentFiles] = useState([]);
const [attachmentError, setAttachmentError] = useState("");
const [attachmentProgress, setAttachmentProgress] = useState(0);
const [isAttachmentBusy, setIsAttachmentBusy] = useState(false);
const [attachmentDeleteConfirmation, setAttachmentDeleteConfirmation] = useState(null);

useEffect(() => {
  const objectUrl = selectedAttachmentPreview?.objectUrl;
  return () => {
    if (objectUrl?.startsWith("blob:")) URL.revokeObjectURL(objectUrl);
  };
}, [selectedAttachmentPreview]);

useEffect(() => {
  if (!attachmentDeleteConfirmation && !isAttachmentImageLightboxOpen) return undefined;
  const handleKeyDown = (event) => {
    if (event.key !== "Escape") return;
    if (attachmentDeleteConfirmation) setAttachmentDeleteConfirmation(null);
    else setIsAttachmentImageLightboxOpen(false);
  };
  window.addEventListener("keydown", handleKeyDown);
  return () => window.removeEventListener("keydown", handleKeyDown);
}, [attachmentDeleteConfirmation, isAttachmentImageLightboxOpen]);

const getWorkerAttachmentContext = useCallback((work = selectedCompletedWork) => ({
  ownerUid: auth.currentUser?.uid,
  workerId: String(getStoredWorkerId()),
  entryId: work?.id,
  bossEmail: localStorage.getItem("bossEmail")?.toLowerCase() || "",
}), [selectedCompletedWork]);

const openWorkerCompletedWork = (item, mode = "view") => {
  const context = getWorkerAttachmentContext();
  const entryId = getCompletedWorkEntryId(context.workerId, item);
  const work = {
    ...item,
    id: entryId,
    attachments: Array.isArray(item.attachments) ? item.attachments : [],
  };
  setSelectedCompletedWork(work);
  setCompletedWorkAttachmentMode(mode);
  setSelectedAttachmentPreview(null);
  setIsAttachmentImageLightboxOpen(false);
  setSelectedAttachmentFiles([]);
  setAttachmentError("");
  setAttachmentProgress(0);
  setAttachmentDeleteConfirmation(null);

  if (!context.ownerUid || !isAttachmentApiConfigured()) return;
  listCompletedWorkAttachments({ ...context, entryId })
    .then((serverAttachments) => {
      setSelectedCompletedWork((currentWork) => {
        if (!currentWork || currentWork.id !== entryId) return currentWork;
        const attachmentsById = new Map(
          currentWork.attachments
            .filter((attachment) => attachment?.id)
            .map((attachment) => [attachment.id, attachment]),
        );
        serverAttachments.forEach((attachment) => {
          attachmentsById.set(attachment.id, attachment);
        });
        const attachmentsWithoutIds = currentWork.attachments.filter((attachment) => {
          if (attachment?.id) return false;
          const localId =
            typeof attachment === "string" ? attachment : attachment?.localId;
          if (!localId || /^https?:\/\//i.test(localId)) return true;
          const ownerSeparator = localId.indexOf(":");
          return (
            ownerSeparator < 1 ||
            localId.slice(0, ownerSeparator) === context.ownerUid
          );
        });
        return {
          ...currentWork,
          attachments: [...attachmentsWithoutIds, ...attachmentsById.values()],
        };
      });
    })
    .catch((error) => {
      console.error("Could not load worker completed-work attachments:", error);
      setAttachmentError(t("completed_work_attachment_backend_failed"));
    });
};

const getWorkerAttachmentName = useCallback((attachment) => {
  if (typeof attachment === "object" && (attachment.name || attachment.fileName || attachment.filename)) {
    return attachment.name || attachment.fileName || attachment.filename;
  }
  const url =
    typeof attachment === "string"
      ? attachment
      : typeof attachment?.url === "string"
        ? attachment.url
        : "";
  if (url) {
    try {
      return decodeURIComponent(new URL(url).pathname.split("/").filter(Boolean).pop() || "");
    } catch (error) {
      return url.split("/").pop()?.split("?")[0] || t("completed_work_attachment_title");
    }
  }
  return t("completed_work_attachment_title");
}, [t]);

const getWorkerAttachmentType = useCallback((attachment) => {
  if (attachment?.type) return attachment.type;
  const filename = getWorkerAttachmentName(attachment).toLowerCase();
  if (/\.(png|jpe?g|gif|webp|bmp|svg)$/.test(filename)) return "image/*";
  if (/\.(mp4|webm|mov|m4v)$/.test(filename)) return "video/*";
  if (filename.endsWith(".pdf")) return "application/pdf";
  return "application/octet-stream";
}, [getWorkerAttachmentName]);

const isWorkerMediaAttachment = useCallback((attachment) => {
  const type = getWorkerAttachmentType(attachment);
  return type.startsWith("image/") || type.startsWith("video/");
}, [getWorkerAttachmentType]);

const canOpenWorkerAttachment = (attachment) => {
  const ownerUid = auth.currentUser?.uid;
  return (
    Boolean(attachment?.storageType === "backend" && attachment.id) ||
    Boolean(typeof attachment?.url === "string" && /^https?:\/\//i.test(attachment.url)) ||
    Boolean(typeof attachment === "string" && /^https?:\/\//i.test(attachment)) ||
    Boolean(
      typeof attachment?.localId === "string" &&
        attachment.localId.startsWith(`${ownerUid}:`),
    )
  );
};

const canDeleteWorkerAttachment = (attachment) => {
  const ownerUid = auth.currentUser?.uid;
  return (
    Boolean(
      attachment?.storageType === "backend" && attachment.ownerUid === ownerUid,
    ) ||
    Boolean(
      typeof attachment?.localId === "string" &&
        attachment.localId.startsWith(`${ownerUid}:`),
    )
  );
};

useEffect(() => {
  let cancelled = false;
  const mediaAttachments = (selectedCompletedWork?.attachments || []).filter(
    isWorkerMediaAttachment,
  );
  const objectUrls = [];

  if (!selectedCompletedWork || mediaAttachments.length === 0) {
    setLoadedWorkMedia([]);
    return undefined;
  }

  setLoadedWorkMedia([]);
  const loadMedia = async () => {
    const media = await Promise.all(
      mediaAttachments.map(async (attachment) => {
        try {
          const context = getWorkerAttachmentContext(selectedCompletedWork);
          const objectUrl = await getCompletedWorkAttachmentUrl(
            attachment,
            context.ownerUid,
            context,
          );
          objectUrls.push(objectUrl);
          return { attachment, objectUrl };
        } catch (error) {
          console.error("Could not load worker image or video attachment:", error);
          return { attachment, error: true };
        }
      }),
    );

    if (cancelled) {
      objectUrls.forEach((url) => {
        if (url.startsWith("blob:")) URL.revokeObjectURL(url);
      });
      return;
    }
    setLoadedWorkMedia(media);
  };
  loadMedia();

  return () => {
    cancelled = true;
    objectUrls.forEach((url) => {
      if (url.startsWith("blob:")) URL.revokeObjectURL(url);
    });
  };
}, [selectedCompletedWork, getWorkerAttachmentContext, isWorkerMediaAttachment]);

const closeWorkerCompletedWork = () => {
  if (isAttachmentBusy) return;
  setSelectedCompletedWork(null);
  setCompletedWorkAttachmentMode("view");
  setSelectedAttachmentPreview(null);
  setIsAttachmentImageLightboxOpen(false);
  setSelectedAttachmentFiles([]);
  setAttachmentError("");
  setAttachmentDeleteConfirmation(null);
};

const openWorkerAttachment = async (attachment, openImageLightbox = false) => {
  const context = getWorkerAttachmentContext();
  try {
    const objectUrl = await getCompletedWorkAttachmentUrl(attachment, context.ownerUid, context);
    const attachmentType = getWorkerAttachmentType(attachment);
    setIsAttachmentImageLightboxOpen(
      openImageLightbox && attachmentType.startsWith("image/"),
    );
    setSelectedAttachmentPreview({
      attachment: {
        ...((typeof attachment === "object" && attachment) || {}),
        name: getWorkerAttachmentName(attachment),
        type: attachmentType,
      },
      objectUrl,
    });
    setAttachmentError("");
  } catch (error) {
    console.error("Could not open worker completed-work attachment:", error);
    setAttachmentError(t("completed_work_attachment_backend_failed"));
  }
};

const handleWorkerAttachmentSelection = (event) => {
  const files = Array.from(event.target.files || []);
  event.target.value = "";
  if (!files.length || !selectedCompletedWork) return;
  const validFiles = files.filter((file) => file.size <= MAX_COMPLETED_WORK_ATTACHMENT_BYTES);
  const availableCount =
    MAX_COMPLETED_WORK_ATTACHMENTS -
    selectedCompletedWork.attachments.length -
    selectedAttachmentFiles.length;
  if (validFiles.length !== files.length) setAttachmentError(t("completed_work_attachment_size_limit"));
  else if (validFiles.length > availableCount) {
    setAttachmentError(t("completed_work_attachment_count_limit"));
  } else setAttachmentError("");
  setSelectedAttachmentFiles((currentFiles) => [
    ...currentFiles,
    ...validFiles.slice(0, Math.max(0, availableCount)),
  ]);
};

const uploadWorkerAttachments = async () => {
  const context = getWorkerAttachmentContext();
  if (!selectedCompletedWork || !context.ownerUid || isAttachmentBusy) return;
  setIsAttachmentBusy(true);
  setAttachmentError("");
  setAttachmentProgress(0);
  try {
    for (let index = 0; index < selectedAttachmentFiles.length; index += 1) {
      const attachment = await uploadCompletedWorkAttachment(selectedAttachmentFiles[index], {
        ...context,
        onProgress: (progress) =>
          setAttachmentProgress(
            Math.round(((index + progress) / selectedAttachmentFiles.length) * 100),
          ),
      });
      setSelectedCompletedWork((currentWork) =>
        currentWork?.id === selectedCompletedWork.id
          ? {
              ...currentWork,
              attachments: [...currentWork.attachments, attachment],
            }
          : currentWork,
      );
    }
    setSelectedAttachmentFiles([]);
  } catch (error) {
    console.error("Could not upload worker completed-work attachment:", error);
    setAttachmentError(t("completed_work_attachment_backend_failed"));
  } finally {
    setIsAttachmentBusy(false);
    setAttachmentProgress(0);
  }
};

const deleteWorkerAttachment = async () => {
  const attachment = attachmentDeleteConfirmation;
  const context = getWorkerAttachmentContext();
  if (!attachment || !context.ownerUid || isAttachmentBusy) return;
  setAttachmentDeleteConfirmation(null);
  setIsAttachmentBusy(true);
  setAttachmentError("");
  try {
    await deleteCompletedWorkAttachment(attachment, context);
    setSelectedCompletedWork((currentWork) =>
      currentWork
        ? {
            ...currentWork,
            attachments: currentWork.attachments.filter(
              (candidate) =>
                candidate.id !== attachment.id || candidate.localId !== attachment.localId,
            ),
          }
        : currentWork,
    );
    setAttachmentDeleteConfirmation(null);
  } catch (error) {
    console.error("Could not delete worker completed-work attachment:", error);
    setAttachmentError(t("completed_work_attachment_backend_failed"));
  } finally {
    setIsAttachmentBusy(false);
  }
};

useEffect(() => {
  const role = localStorage.getItem("role");
  const bossEmail = localStorage.getItem("bossEmail");
  const workerId = getStoredWorkerId();

  if (role !== "worker" || !bossEmail || !workerId) {
    navigate("/login");
    return undefined;
  }

  const workerRef = doc(
    db,
    "workerData",
    getWorkerDataId(bossEmail, workerId),
  );
  return onSnapshot(
    workerRef,
    (workerSnapshot) => {
      if (workerSnapshot.exists()) {
        setWorker(workerSnapshot.data().worker);
        setWorkerLoadError("");
      } else {
        setWorker(null);
        setWorkerLoadError(
          t("worker_data_unavailable") ||
            "Worker data is not available. Ask your manager to sync the report and sign in again with your invite code.",
        );
      }
      setLoading(false);
    },
    (error) => {
      console.error("Worker data sync failed:", error);
      setWorkerLoadError(
        t("worker_data_unavailable") ||
          "Worker data is not available. Ask your manager to sync the report and sign in again with your invite code.",
      );
      setLoading(false);
    },
  );
}, [navigate, t]);

useEffect(() => {
  const timer = window.setInterval(() => setAttendanceDayKey(getAttendanceDay()), 60000);
  return () => window.clearInterval(timer);
}, []);

useEffect(() => {
  const bossEmail = localStorage.getItem("bossEmail")?.toLowerCase();
  const workerId = getStoredWorkerId();
  const workerEmail = auth.currentUser?.email?.toLowerCase();
  if (!bossEmail || !workerId || !workerEmail) return undefined;

  const recordRef = doc(
    db,
    "attendanceRecords",
    getAttendanceRecordId(workerEmail, new Date(`${attendanceDayKey}T00:00:00.000Z`)),
  );
  return onSnapshot(
    recordRef,
    (snapshot) => setAttendanceRecord(snapshot.exists() ? snapshot.data() : null),
    (error) => {
      console.error("Could not load today's attendance record:", error);
    },
  );
}, [worker, attendanceDayKey]);

const handleAttendanceCapture = async (imageData) => {
  const bossEmail = localStorage.getItem("bossEmail")?.toLowerCase();
  const workerId = getStoredWorkerId();
  const workerEmail = auth.currentUser?.email?.toLowerCase();
  if (!bossEmail || !workerId || !workerEmail || attendanceRecord) return;

  const date = new Date();
  const { year, month, day } = getAttendanceDateParts(date);
  setIsAttendanceSaving(true);
  try {
    await setDoc(doc(db, "attendanceRecords", getAttendanceRecordId(workerEmail, date)), {
      bossEmail,
      ownerEmail: bossEmail,
      workerId,
      workerEmail,
      year,
      month,
      day,
      dateKey: getAttendanceDay(date),
      checkedInAt: serverTimestamp(),
      imageData,
    });
    setIsAttendanceCameraOpen(false);
  } catch (error) {
    console.error("Could not submit attendance check-in:", error);
    throw new Error(
      error.code === "permission-denied"
        ? "Davomatni belgilashga Firestore ruxsat bermadi. Yangilangan firestore.rules qoidalarini e'lon qiling; bugungi belgi mavjud bo'lsa, qayta belgilab bo'lmaydi."
        : "Davomatni saqlab bo'lmadi. Qayta urinib ko'ring.",
    );
  } finally {
    setIsAttendanceSaving(false);
  }
};

const handleOpenDetail = (appearance = null) => {
  if (!worker) return;
  setSelectedAppearance(appearance);
  setIsDetailModalOpen(true);
};

  const handleCurrencyDisplayModeChange = (mode) => {
    setCurrencyDisplayMode(mode);
    localStorage.setItem(`workerCurrencyDisplayMode_${currencySettingsEmail}`, mode);
  };

  const handleDollarRateChange = (value) => {
    setDollarRate(value);
    localStorage.setItem(`workerDollarRate_${currencySettingsEmail}`, value);
  };

  const formatWorkerAmount = (value, currency) => {
    const amount = Number.parseFloat(value) || 0;
    const rate = Number.parseFloat(dollarRate);
    const currencyLabel = currency === "sum" ? t("som") : "$";

    if (currencyDisplayMode === "combined" || rate <= 0) {
      return `${amount.toLocaleString()} ${currencyLabel}`;
    }

    const convertedAmount = currencyDisplayMode === "sum"
      ? currency === "sum" ? amount : amount * rate
      : currency === "dollar" ? amount : amount / rate;
    return `${convertedAmount.toLocaleString()} ${currencyDisplayMode === "sum" ? t("som") : "$"}`;
  };

  // Stats Period
  const [chartPeriod, setChartPeriod] = useState("week");

  const confirmLogout = async () => {
    try {
      await signOut(auth);
      localStorage.clear();
      navigate("/login");
    } catch (err) {
      console.error("Logout error:", err);
      localStorage.clear();
      navigate("/login");
    }
  };

  const getCircularData = () => {
    if (!worker) return { paid: 0, unpaid: 1, percent: 0 };
    const appearances = Array.isArray(worker.objectAppearances) && worker.objectAppearances.length > 0
      ? worker.objectAppearances
      : [{ isPaid: Boolean(worker.isPaid), history: worker.history || [] }];
    const monthlyHistoryItems = Array.isArray(worker.paymentHistory)
      ? worker.paymentHistory.filter((h) => h.type === "monthly_salary")
      : appearances.flatMap((a) => (Array.isArray(a.history) ? a.history : []).filter((h) => h.type === "monthly_salary"));
    const items = [
      ...appearances.map((a) => Boolean(a.isPaid)),
      ...monthlyHistoryItems.map((h) => Boolean(h.isPaid)),
    ];
    const totalCount = items.length || 1;
    const paidCount = items.filter(Boolean).length;
    const percent = Math.round((paidCount / totalCount) * 100);
    return { paid: paidCount, unpaid: totalCount - paidCount, percent };
  };

  const getChartData = () => {
    const now = new Date();
    let data = [];
    if (!worker) return "M 0,150 L 300,150";

    // Aggregating historical and current payments for THIS WORKER ONLY
    let allPayments = [];
    if (parseFloat(worker.amountAlreadyReceived) > 0) {
      allPayments.push({
        date: new Date(worker.createdAt),
        amount: parseFloat(worker.amountAlreadyReceived),
        currency: worker.currencyAlreadyReceived,
      });
    }
    (worker.history || []).forEach((h) => {
      allPayments.push({
        date: new Date(h.date),
        amount: parseFloat(h.amount),
        currency: h.currency,
      });
    });

    if (chartPeriod === "day") {
      for (let i = 11; i >= 0; i--) {
        const d = new Date(now.getTime() - i * 2 * 60 * 60 * 1000);
        const sum = allPayments
          .filter(
            (p) =>
              p.date.getHours() === d.getHours() &&
              p.date.getDate() === d.getDate(),
          )
          .reduce((acc, curr) => acc + curr.amount, 0);
        data.push(sum);
      }
    } else if (chartPeriod === "week") {
      for (let i = 6; i >= 0; i--) {
        const d = new Date(now.getTime() - i * 24 * 60 * 60 * 1000);
        const sum = allPayments
          .filter((p) => p.date.toLocaleDateString() === d.toLocaleDateString())
          .reduce((acc, curr) => acc + curr.amount, 0);
        data.push(sum);
      }
    } else if (chartPeriod === "month") {
      for (let i = 29; i >= 0; i--) {
        const d = new Date(now.getTime() - i * 24 * 60 * 60 * 1000);
        const sum = allPayments
          .filter((p) => p.date.toLocaleDateString() === d.toLocaleDateString())
          .reduce((acc, curr) => acc + curr.amount, 0);
        data.push(sum);
      }
    } else {
      for (let i = 11; i >= 0; i--) {
        const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
        const sum = allPayments
          .filter(
            (p) =>
              p.date.getMonth() === d.getMonth() &&
              p.date.getFullYear() === d.getFullYear(),
          )
          .reduce((acc, curr) => acc + curr.amount, 0);
        data.push(sum);
      }
    }

    const max = Math.max(...data, 1);
    const height = 150;
    const width = 300;

    let path = data
      .map((val, i) => {
        const x = (i / (data.length - 1 || 1)) * width;
        const y = height - (val / max) * height;
        return (i === 0 ? "M " : "L ") + `${x},${y}`;
      })
      .join(" ");

    return path;
  };

  const changeLanguage = (lng) => {
    i18n.changeLanguage(lng);
  };
  const [age, setAge] = React.useState(i18n.language || "uz");

  if (loading) return <Loading />;

  const isWorkerPaid = Boolean(worker?.isPaidEffective ?? worker?.isPaid ?? false);
  const computedPaidTotals = (() => {
    if (!worker) return { dollar: 0, sum: 0 };
    // Try paidTotals from server first
    if (worker.paidTotals && (worker.paidTotals.dollar > 0 || worker.paidTotals.sum > 0)) {
      return worker.paidTotals;
    }
    // Fall back: sum up 'paid' entries in history
    const historyPaid = (Array.isArray(worker.history) ? worker.history : [])
      .filter((h) => h.type === "paid")
      .reduce(
        (acc, h) => {
          const amt = parseFloat(h.amount) || 0;
          if (h.currency === "sum") acc.sum += amt;
          else acc.dollar += amt;
          return acc;
        },
        { dollar: 0, sum: 0 },
      );
    if (historyPaid.dollar > 0 || historyPaid.sum > 0) return historyPaid;
    // Fall back: use current amountToReceive if isPaid
    if (isWorkerPaid && parseFloat(worker.amountToReceive) > 0) {
      return {
        dollar: worker.currencyToReceive !== "sum" ? (parseFloat(worker.amountToReceive) || 0) : 0,
        sum: worker.currencyToReceive === "sum" ? (parseFloat(worker.amountToReceive) || 0) : 0,
      };
    }
    return { dollar: 0, sum: 0 };
  })();
  const paidParts = [];
  if (computedPaidTotals.dollar > 0) paidParts.push(`${computedPaidTotals.dollar.toLocaleString()} $`);
  if (computedPaidTotals.sum > 0) paidParts.push(`${computedPaidTotals.sum.toLocaleString()} ${t("som")}`);
  const paidAmountDisplay = paidParts.join(" / ");
  const selectedWorkMediaAttachments = (selectedCompletedWork?.attachments || []).filter(
    isWorkerMediaAttachment,
  );
  const selectedWorkDocumentAttachments = (selectedCompletedWork?.attachments || []).filter(
    (attachment) => !isWorkerMediaAttachment(attachment),
  );
  const workerProjectHistory = [
    ...(worker?.objectWorkHistory || []),
    ...(worker?.history || []).filter(
      (item) => item.type === "project_completed" || item.type === "archived",
    ),
  ].filter(
    (item, index, items) =>
      items.findIndex((candidate) =>
        candidate.work === item.work &&
        candidate.objectName === item.objectName &&
        candidate.date === item.date &&
        candidate.percent === item.percent,
      ) === index,
  );

  return (
    <div className="Hisobot WorkerDashboard">
      <button
        className="mobile-menu-btn"
        onClick={() => setIsSidebarOpen(true)}
      >
        <HiMenu />
      </button>

      <div className={`HisobotLeft ${isSidebarOpen ? "open" : ""}`}>
        <button
          className="mobile-close-btn"
          onClick={() => setIsSidebarOpen(false)}
        >
          <HiX />
        </button>
        <div className="hisobotLeftText">
          <div className="leftTop">
            <h1 onClick={() => setIsSidebarOpen(false)}>OfficeReport</h1>
            <p style={{ color: "rgba(40, 236, 112, 1)" }}>Worker: {worker?.workerName}</p>
            {isOffline && (
              <div style={{ color: '#ffa500', fontSize: '10px', marginTop: '5px' }}>
                ⚠️ {t("Working Offline")}
              </div>
            )}
          </div>
          <div className="leftBottom">
            <button
              className="logout-btn-container"
              type="button"
              onClick={() => setLogoutDialog(true)}
            >
              <span>{t("chiqish")}</span>
            </button>
            <div className="translation">
              <select
                className="translationSelect"
                value={age}
                onChange={(e) => {
                  const value = e.target.value;
                  setAge(value);
                  changeLanguage(value);
                }}
              >
                <option className="languageOption" value={"uz"}>UZ</option>
                <option className="languageOption" value={"ru"}>RU</option>
                <option className="languageOption" value={"en"}>EN</option>
              </select>
            </div>
          </div>
        </div>
        <div className="leftLine"></div>
      </div>

      {isSidebarOpen && (
        <div className="sidebar-overlay" onClick={() => setIsSidebarOpen(false)}></div>
      )}

      <div className="HisobotRight" style={{ display: 'flex', flexDirection: 'column' }}>
        <div className="rightTop">
          <h2 style={{ color: "#fff", marginLeft: "30px", marginTop: "20px" }}>{t("Ishchining Shaxsiy Paneli")}</h2>
          <button
            type="button"
            className="currency-open-btn worker-currency-open-btn"
            onClick={() => setIsCurrencyModalOpen(true)}
          >
            {t("valyuta")}
          </button>
        </div>

        <div className="rightBottom" style={{ flex: 1, padding: "30px" }}>
          {workerLoadError && (
            <p role="alert" style={{ color: "#ff8a8a", textAlign: "center" }}>
              {workerLoadError}
            </p>
          )}
          {worker ? (
            <div className="worker-list" style={{ height: "auto" }}>
              {/* <section className={`worker-attendance-checkin ${attendanceRecord ? "has-attendance-card" : ""}`}>
                {attendanceRecord ? (
                  <article className="worker-attendance-card">
                    <div className="worker-attendance-photo">
                      {attendanceRecord.imageData ? (
                        <img
                          src={attendanceRecord.imageData}
                          alt={`${worker.workerName} ${t("worker_attendance_photo_alt")}`}
                        />
                      ) : (
                        <span>{t("attendance_no_photo")}</span>
                      )}
                    </div>
                    <div className="worker-attendance-card-info">
                      <h3>
                        {worker.workerName}
                        <span className="worker-attendance-status-dot" />
                      </h3>
                      <span>{new Date().toLocaleDateString()}</span>
                      <p>{t("worker_attendance_marked")}</p>
                    </div>
                    {attendanceRecord.checkedInAt?.toDate && (
                      <time className="worker-attendance-time">
                        {attendanceRecord.checkedInAt.toDate().toLocaleTimeString([], {
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </time>
                    )}
                  </article>
                ) : (
                  <>
                    <h3>{t("worker_attendance_today")}</h3>
                    <p>{t("worker_attendance_prompt")}</p>
                    <button
                      type="button"
                      className="davomat-save-button"
                      onClick={() => setIsAttendanceCameraOpen(true)}
                    >
                      {t("worker_attendance_mark_button")}
                    </button>
                  </>
                )}
              </section> */}
              {/* OLD SINGLE CARD - replaced with multi-appearance map below */}
              {(() => {
                const appearances = Array.isArray(worker.objectAppearances) && worker.objectAppearances.length > 0
                  ? worker.objectAppearances
                  : [{
                      objectId: null,
                      objectName: null,
                      isPaid: Boolean(worker.isPaid),
                      amountToReceive: worker.amountToReceive || "0",
                      currencyToReceive: worker.currencyToReceive || "dollar",
                      dateToGive: worker.dateToGive || "",
                      amountAlreadyReceived: worker.amountAlreadyReceived || "0",
                      currencyAlreadyReceived: worker.currencyAlreadyReceived || "dollar",
                      dateAlreadyReceived: worker.dateAlreadyReceived || "",
                      currentWork: worker.currentWork || "",
                      workPercent: worker.workPercent || "",
                      givenThisMonthAmount: worker.givenThisMonthAmount || "",
                      givenThisMonthPercent: worker.givenThisMonthPercent || "",
                      history: Array.isArray(worker.history) ? worker.history : [],
                    }];

                return appearances.map((appearance, appIdx) => {
                  const appearanceHistory = (
                    Array.isArray(appearance.history) && appearance.history.length > 0
                      ? appearance.history
                      : appearances.length === 1 && Array.isArray(worker.paymentHistory)
                        ? worker.paymentHistory
                        : []
                  ).filter(
                    (h) =>
                      h.type === "monthly_salary" ||
                      h.type === "paid" ||
                      h.type === "archived" ||
                      (parseFloat(h.amount) > 0 && h.type !== "project_completed"),
                  );
                  const dueAmt = parseFloat(appearance.amountToReceive) || 0;
                  const givenAmt = parseFloat(appearance.givenThisMonthAmount) || 0;
                  const remAmt = Math.max(0, dueAmt - givenAmt);
                  const givenPct =
                    appearance.givenThisMonthPercent ||
                    (dueAmt > 0 && givenAmt > 0 ? `${Math.round((givenAmt / dueAmt) * 10000) / 100}%` : "0%");

                  return (
                    <div key={`app-${appIdx}`} style={{ marginBottom: appIdx < appearances.length - 1 ? "16px" : "0" }}>
                      <div
                        className={`worker-item ${appearance.isPaid ? "paid-row" : ""}`}
                        onClick={() => handleOpenDetail(appearance)}
                      >
                        <div className="worker-item-main">
                          <div className="worker-info" style={{ width: '25%' }}>
                            <input
                              type="checkbox"
                              className="paid-checkbox"
                              checked={Boolean(appearance.isPaid)}
                              readOnly
                              onClick={(e) => { e.preventDefault(); e.stopPropagation(); }}
                              style={{ cursor: "default" }}
                              aria-label={appearance.isPaid ? t("worker_paid_status") : t("worker_unpaid_status")}
                            />
                            <div className="name-date">
                              <h3>
                                {worker.workerName}
                                {appearance.objectName && (
                                  <small style={{ fontSize: "11px", fontWeight: 400, color: "rgba(146,151,223,0.8)", marginLeft: "8px" }}>
                                    {appearance.objectName}
                                  </small>
                                )}
                              </h3>
                              <span>{new Date(worker.createdAt).toLocaleDateString()}</span>
                            </div>
                          </div>

                          <div className="worker-values" style={{ width: '55%' }}>
                            <div className="val-group">
                              <p>{t("qilayotganishi")}</p>
                              <strong>
                                {appearance.currentWork || t("yo'q")} ({appearance.workPercent || "0%"})
                              </strong>
                            </div>
                            <div className="val-group">
                              <p>{t("olishikerak")}:</p>
                              <strong className="to-receive">
                                {formatWorkerAmount(appearance.amountToReceive, appearance.currencyToReceive)}
                              </strong>
                              <span className="small-date">
                                {t("sana")}: {appearance.dateToGive}
                              </span>
                              {!appearance.isPaid && givenAmt > 0 && (
                                <>
                                  <span className="small-date" style={{ color: "rgba(40, 236, 112, 0.9)" }}>
                                    {t("berilgan_qisqa")}: {formatWorkerAmount(givenAmt, appearance.currencyToReceive)} ({givenPct})
                                  </span>
                                  <span className="small-date" style={{ color: "rgba(255, 193, 7, 0.9)" }}>
                                    {t("qoldiq_oylik")}: {formatWorkerAmount(remAmt, appearance.currencyToReceive)}
                                  </span>
                                </>
                              )}
                            </div>
                            <div className="val-group">
                              <p>{t("olgansumma")}:</p>
                              <strong className="received">
                                {formatWorkerAmount(appearance.amountAlreadyReceived, appearance.currencyAlreadyReceived)}
                              </strong>
                              <span className="small-date">
                                {t("olgan")}: {appearance.dateAlreadyReceived}
                              </span>
                            </div>
                          </div>
                        </div>

                        {appearanceHistory.length > 0 && (
                          <div className="history-section" onClick={(e) => e.stopPropagation()}>
                            <h4>{t("to'lovlartarixi")}:</h4>
                            {appearanceHistory.map((h, hIdx) => {
                              const isEntryPaid = h.type === "monthly_salary" ? Boolean(h.isPaid) : true;
                              return (
                                <div
                                  key={h.id || hIdx}
                                  className={`history-item monthly-history-cell ${isEntryPaid ? "history-paid-row" : ""}`}
                                >
                                  <input
                                    type="checkbox"
                                    className="paid-checkbox history-paid-checkbox"
                                    checked={isEntryPaid}
                                    readOnly
                                    onClick={(e) => {
                                      e.preventDefault();
                                      e.stopPropagation();
                                    }}
                                    style={{ cursor: "default" }}
                                    aria-label={isEntryPaid ? t("worker_paid_status") : t("worker_unpaid_status")}
                                  />
                                  <span>{h.date}</span>
                                  <span>
                                    {formatWorkerAmount(h.amount, h.currency)}
                                    {h.type === "monthly_salary" && parseFloat(h.givenAmount) > 0 && (
                                      <small style={{ color: "rgba(204,194,255,0.65)", marginLeft: "6px" }}>
                                        ({t("berilgan_qisqa")}: {h.givenAmount}/{h.totalAmount})
                                      </small>
                                    )}
                                  </span>
                                  <span
                                    className="h-type"
                                    style={{
                                      color: isEntryPaid ? "rgb(40, 236, 112)" : "#ff8a8a",
                                      fontWeight: 600,
                                    }}
                                  >
                                    {isEntryPaid
                                      ? t("tolandi")
                                      : t("worker_unpaid_status")}
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                });
              })()}

              <div className="worker-dashboard-section-divider" aria-hidden="true" />
              <section className="worker-dashboard-work-section">
                <h2>{t("loyiha_tarixi")}</h2>
                <div className="project-history-list">
                  {workerProjectHistory.length === 0 ? (
                    <p className="no-history">{t("tarix_mavjud_emas")}</p>
                  ) : (
                    workerProjectHistory.slice().reverse().map((item, index) => (
                      <div
                        key={`${item.objectName || "work"}-${item.date || "work"}-${item.id || index}`}
                        className="project-history-item"
                        role="button"
                        tabIndex={0}
                        aria-label={t("completed_work_attach_files")}
                        onClick={(event) => {
                          if (event.target.closest?.("button")) return;
                          openWorkerCompletedWork(item);
                        }}
                        onKeyDown={(event) => {
                          if (
                            event.target !== event.currentTarget ||
                            (event.key !== "Enter" && event.key !== " ")
                          ) {
                            return;
                          }
                          event.preventDefault();
                          openWorkerCompletedWork(item);
                        }}
                      >
                        <div className="history-main">
                          <div className="history-text">
                            <strong>{item.work || t("noma'lum_ish")}</strong>
                            <span>{item.percent || "100%"}</span>
                            <span className="worker-object-name">
                              {item.objectName || t("barcha_ishchilar")}
                            </span>
                          </div>
                          <div className="project-history-actions">
                            <button
                              type="button"
                              className="work-attachment-button"
                              onClick={() => openWorkerCompletedWork(item, "upload")}
                              title={t("completed_work_attach_files")}
                              aria-label={t("completed_work_attach_files")}
                            >
                              +
                            </button>
                          </div>
                        </div>
                        {item.date && (
                          <div className="history-details">
                            <small>{item.date}</small>
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </section>

              {/* Circular stats below the card */}
              <div style={{ display: 'flex', gap: '20px', marginTop: '40px', flexWrap: 'wrap' }}>
                <div className="linear-stats" style={{ flex: 1, minWidth: '300px', background: 'rgba(255, 255, 255, 0.03)', padding: '20px', borderRadius: '24px', border: '1px solid rgba(255,255,255,0.05)' }}>
                  <h2 style={{ color: '#fff', marginBottom: '10px' }}>{t("chiziqlistatistika")}</h2>
                  <div className="chart-controls" style={{ display: 'flex', gap: '10px', marginBottom: '20px' }}>
                    <button className={chartPeriod === "day" ? "active" : ""} onClick={() => setChartPeriod("day")}>{t("kun")}</button>
                    <button className={chartPeriod === "week" ? "active" : ""} onClick={() => setChartPeriod("week")}>{t("hafta")}</button>
                    <button className={chartPeriod === "month" ? "active" : ""} onClick={() => setChartPeriod("month")}>{t("oy")}</button>
                    <button className={chartPeriod === "year" ? "active" : ""} onClick={() => setChartPeriod("year")}>{t("yil")}</button>
                  </div>
                  <div className="chart-container" style={{ position: 'relative', width: '100%', aspectRatio: '2/1' }}>
                    <svg className="chart-svg" viewBox="0 0 300 150" style={{ width: '100%', height: '100%' }}>
                      <defs>
                        <linearGradient id="chartGradient" x1="0%" y1="0%" x2="0%" y2="100%">
                          <stop offset="0%" stopColor="rgb(86, 86, 255)" stopOpacity="1" />
                          <stop offset="100%" stopColor="rgb(204, 194, 255)" stopOpacity="0.2" />
                        </linearGradient>
                      </defs>
                      <path className="chart-path" d={getChartData()} style={{ fill: 'none', stroke: 'url(#chartGradient)', strokeWidth: '3', strokeLinecap: 'round', strokeLinejoin: 'round' }} />
                    </svg>
                  </div>
                </div>

                <div className="circular-stats" style={{ flex: 1, minWidth: '300px', background: 'rgba(255, 255, 255, 0.03)', padding: '20px', borderRadius: '24px', border: '1px solid rgba(255,255,255,0.05)' }}>
                  <h2 style={{ color: '#fff', marginBottom: '10px' }}>{t("aylanastatistika")}</h2>
                  <div className="pie-container" style={{ display: 'flex', alignItems: 'center', gap: '30px', marginTop: '20px' }}>
                    <svg className="pie-chart" viewBox="0 0 100 100" style={{ width: '140px', height: '140px' }}>
                      <circle cx="50" cy="50" r="40" fill="transparent" stroke="rgba(161, 161, 241, 0.1)" strokeWidth="10" />
                      <circle cx="50" cy="50" r="40" fill="transparent" stroke="rgb(86, 86, 255)" strokeWidth="10" strokeDasharray={`${getCircularData().percent * 2.51} 251.2`} strokeDashoffset="0" strokeLinecap="round" transform="rotate(-90 50 50)" style={{ transition: 'stroke-dasharray 1s ease-in-out' }} />
                      <text x="50" y="55" fontSize="20" fill="#fff" textAnchor="middle" fontWeight="bold">{getCircularData().percent}%</text>
                    </svg>
                    <div className="pie-legend">
                      <div className="legend-item" style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '10px', color: '#fff' }}>
                        <span className="dot" style={{ width: '12px', height: '12px', borderRadius: '50%', background: 'rgb(86, 86, 255)' }}></span>
                        <span>{t("to'langan")}: {getCircularData().paid}</span>
                      </div>
                      <div className="legend-item" style={{ display: 'flex', alignItems: 'center', gap: '10px', color: '#fff' }}>
                        <span className="dot" style={{ width: '12px', height: '12px', borderRadius: '50%', background: 'rgba(161, 161, 241, 0.2)' }}></span>
                        <span>{t("qolgan")}: {getCircularData().unpaid}</span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div style={{ color: "#fff", textAlign: "center", marginTop: "100px" }}>Worker Data Not Found</div>
          )}
        </div>
      </div>

      {isAttendanceCameraOpen && (
        <AttendanceCamera
          title="Bugungi davomat uchun rasm"
          onCapture={handleAttendanceCapture}
          onClose={() => !isAttendanceSaving && setIsAttendanceCameraOpen(false)}
          isSaving={isAttendanceSaving}
        />
      )}

      {isDetailModalOpen && worker && (() => {
        const activeDetail = selectedAppearance || worker;
        const activeIsPaid = Boolean(
          selectedAppearance ? selectedAppearance.isPaid : isWorkerPaid,
        );
        const activeDueAmt = parseFloat(activeDetail.amountToReceive) || 0;
        const activeGivenAmt = parseFloat(activeDetail.givenThisMonthAmount) || 0;
        const activeGivenPct =
          activeDetail.givenThisMonthPercent ||
          (activeDueAmt > 0 && activeGivenAmt > 0
            ? `${Math.round((activeGivenAmt / activeDueAmt) * 10000) / 100}%`
            : "0%");
        const modalPaymentHistory = (
          Array.isArray(selectedAppearance?.history) && selectedAppearance.history.length > 0
            ? selectedAppearance.history
            : Array.isArray(worker.paymentHistory) && worker.paymentHistory.length > 0
              ? worker.paymentHistory
              : Array.isArray(worker.history)
                ? worker.history
                : []
        ).filter(
          (h) =>
            h.type === "monthly_salary" ||
            h.type === "paid" ||
            h.type === "archived" ||
            (parseFloat(h.amount) > 0 && h.type !== "project_completed"),
        );
        const detailCurrentWorkItems = (Array.isArray(worker.objectWorkHistory)
          ? worker.objectWorkHistory
          : []
        ).filter((item) => item.isCurrent);
        const detailCurrentWorkItem = detailCurrentWorkItems.find(
          (item) =>
            item.work === activeDetail.currentWork &&
            (!selectedAppearance ||
              String(item.workerObjectId ?? "") === String(selectedAppearance.objectId ?? "") ||
              (!item.workerObjectId && item.objectName === selectedAppearance.objectName)),
        );
        const detailMediaWork =
          detailCurrentWorkItem ||
          (activeDetail.currentWork
            ? {
                id:
                  selectedAppearance?.currentWorkEntryId ||
                  getCompletedWorkEntryId(String(getStoredWorkerId()), {
                    work: activeDetail.currentWork,
                    objectName: `current:${String(selectedAppearance?.objectId ?? "root")}`,
                    percent: "",
                  }),
                work: activeDetail.currentWork,
                isCurrent: true,
                workerObjectId: selectedAppearance?.objectId ?? null,
              }
            : null);

        return (
  <div
    className="modal-overlay"
    onClick={() => setIsDetailModalOpen(false)}
  >
    <div
      className="modal-container finishedworks"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="modal-header">
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "15px"
          }}
        >
          <h2 style={{ margin: 0 }}>
            {worker.workerName}
            {selectedAppearance?.objectName && (
              <small style={{ fontSize: "0.85rem", fontWeight: 400, color: "rgba(146,151,223,0.85)", marginLeft: "10px" }}>
                ({selectedAppearance.objectName})
              </small>
            )}
          </h2>

          {worker.workerCode && (
            <span
              style={{
                fontSize: "0.8rem",
                color: "rgb(146, 151, 223)",
                fontWeight: "600",
                background: "rgba(146, 151, 223, 0.15)",
                padding: "4px 10px",
                borderRadius: "12px",
                marginLeft: "10px"
              }}
            >
              Password: {worker.workerCode}
            </span>
          )}
        </div>

        <button
          className="close-btn"
          onClick={() => setIsDetailModalOpen(false)}
        >
          ✕
        </button>
      </div>

      <div className="modal-body">

        <div className="aboutTop">

          {/* ЛЕВАЯ ЧАСТЬ */}
          <div className="aboutTopLeft">

            <div className="val-group">
              <p>{t("olishikerak")}:</p>

              <strong className="to-receive">
                {formatWorkerAmount(activeDetail.amountToReceive, activeDetail.currencyToReceive)}
              </strong>

              <span className="small-date">
                {t("sana")}: {activeDetail.dateToGive}
              </span>
              {!activeIsPaid && activeGivenAmt > 0 && (
                <span className="small-date" style={{ color: "rgba(40, 236, 112, 0.9)" }}>
                  {t("berilgan_qisqa")}: {formatWorkerAmount(activeGivenAmt, activeDetail.currencyToReceive)} ({activeGivenPct})
                </span>
              )}
            </div>

            <div className="work-field">
              <label>
                {t("qilayotganishi")}:
              </label>

              <span
                style={{
                  color: "#fff",
                  fontWeight: "600"
                }}
              >
                {activeDetail.currentWork || t("yo'q")}
              </span>
            </div>

            <div className="work-field">
              <label>
                {t("qilinayotganishfoizi")}:
              </label>

              <strong className="progress-text">
                {activeDetail.workPercent || "0%"}
              </strong>
            </div>

          </div>


          {/* ПРАВАЯ ЧАСТЬ */}
          <div className="aboutTopRight">

            <div className="val-group">
              <p>{t("olgansumma")}:</p>

              <strong className="received">
                {formatWorkerAmount(activeDetail.amountAlreadyReceived, activeDetail.currencyAlreadyReceived)}
              </strong>

              <span className="small-date">
                {t("olgan")}: {activeDetail.dateAlreadyReceived}
              </span>
            </div>

            <div className="work-field">
              <label>
                {t("oldin_qilingan_ish")}:
              </label>

              <span
                style={{
                  color: "#fff",
                  fontWeight: "600"
                }}
              >
                {worker.prevWork || t("yo'q")}
              </span>
            </div>

            <div className="work-field">
              <label>
                {t("oldin_qilingan_foiz")}:
              </label>

              <strong className="progress-text">
                {worker.prevWorkPercent || "0%"}
              </strong>
            </div>

          </div>
        </div>

        <CompletedWorkMediaGallery
          work={detailMediaWork}
          ownerUid={auth.currentUser?.uid}
          workerId={String(getStoredWorkerId())}
          bossEmail={localStorage.getItem("bossEmail")?.toLowerCase() || ""}
        />

        {/* СТАТУС ОПЛАТЫ */}
        <div
          className="payment-status"
          data-paid={activeIsPaid ? "true" : "false"}
          style={{
            marginTop: "20px",
            padding: "15px 20px",
            borderRadius: "10px"
          }}
        >
          <span className="payment-status-label">
            {t("to'langan") || "Оплата"}:
          </span>

          {activeIsPaid ? (
            <strong className="payment-status-value" style={{ color: "rgb(40, 236, 112)" }}>
              ✓ {selectedAppearance ? formatWorkerAmount(activeDetail.amountToReceive, activeDetail.currencyToReceive) : (paidAmountDisplay || t("worker_paid_status"))}
            </strong>
          ) : null}
        </div>

        {/* ИСТОРИЯ ПЛАТЕЖЕЙ */}
        <div className="aboutBottom" style={{ marginTop: "20px" }}>
          <h3>{t("to'lovlartarixi")}</h3>
          <div className="project-history-list">
            {modalPaymentHistory.length === 0 ? (
              <p className="no-history">{t("tarix_mavjud_emas")}</p>
            ) : (
              modalPaymentHistory.slice().reverse().map((h, hIdx) => {
                const isEntryPaid = h.type === "monthly_salary" ? Boolean(h.isPaid) : true;
                return (
                  <div
                    key={h.id || `modal-ph-${hIdx}`}
                    className={`history-item monthly-history-cell ${isEntryPaid ? "history-paid-row" : ""}`}
                  >
                    <input
                      type="checkbox"
                      className="paid-checkbox history-paid-checkbox"
                      checked={isEntryPaid}
                      readOnly
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                      }}
                      style={{ cursor: "default" }}
                      aria-label={isEntryPaid ? t("worker_paid_status") : t("worker_unpaid_status")}
                    />
                    <span>{h.date}</span>
                    <span>
                      {formatWorkerAmount(h.amount, h.currency)}
                      {h.type === "monthly_salary" && parseFloat(h.givenAmount) > 0 && (
                        <small style={{ color: "rgba(204,194,255,0.65)", marginLeft: "6px" }}>
                          ({t("berilgan_qisqa")}: {h.givenAmount}/{h.totalAmount})
                        </small>
                      )}
                    </span>
                    {h.objectName && (
                      <span className="worker-object-name">{h.objectName}</span>
                    )}
                    <span
                      className="h-type"
                      style={{
                        color: isEntryPaid ? "rgb(40, 236, 112)" : "#ff8a8a",
                        fontWeight: 600,
                        marginLeft: "auto",
                      }}
                    >
                      {isEntryPaid ? t("tolandi") : t("worker_unpaid_status")}
                    </span>
                  </div>
                );
              })
            )}
          </div>
        </div>


        {/* ИСТОРИЯ ПРОЕКТОВ */}
        <div className="aboutBottom">

          <h3>
            {t("loyiha_tarixi")}
          </h3>

          <div className="project-history-list">

            {(() => {
              if (workerProjectHistory.length === 0) {
                return <p className="no-history">{t("tarix_mavjud_emas")}</p>;
              }

              return workerProjectHistory.slice().reverse().map((item, index) => (
                <div
                  key={`${item.objectName || "work"}-${item.date || "work"}-${item.id || index}`}
                  className="project-history-item"
                  role="button"
                  tabIndex={0}
                  aria-label={t("completed_work_attach_files")}
                  onClick={(event) => {
                    if (event.target.closest?.("button")) return;
                    openWorkerCompletedWork(item);
                  }}
                  onKeyDown={(event) => {
                    if (
                      event.target !== event.currentTarget ||
                      (event.key !== "Enter" && event.key !== " ")
                    ) {
                      return;
                    }
                    event.preventDefault();
                    openWorkerCompletedWork(item);
                  }}
                >
                  <div className="history-main">
                    <div className="history-text">
                      <strong>{item.work || t("noma'lum_ish")}</strong>
                      <span>{item.percent || "100%"}</span>
                      <span className="worker-object-name">
                        {item.objectName || t("barcha_ishchilar")}
                      </span>
                    </div>
                    <div className="project-history-actions">
                      <button
                        type="button"
                        className="work-attachment-button"
                        onClick={(event) => {
                          event.stopPropagation();
                          openWorkerCompletedWork(item, "upload");
                        }}
                        title={t("completed_work_attach_files")}
                        aria-label={t("completed_work_attach_files")}
                      >
                        +
                      </button>
                    </div>
                  </div>
                  {item.date && (
                    <div className="history-details">
                      <small>{item.date}</small>
                    </div>
                  )}
                  {/* <CompletedWorkMediaGallery
                    work={item}
                    ownerUid={auth.currentUser?.uid}
                    workerId={String(getStoredWorkerId())}
                    bossEmail={localStorage.getItem("bossEmail")?.toLowerCase() || ""}
                    compact
                  /> */}
                </div>
              ));
            })()}

          </div>

        </div>

      </div>


      {/* ТОЛЬКО КНОПКА ЗАКРЫТЬ */}
      <div className="modal-footer">

        <button
          className="btn cancel"
          onClick={() =>
            setIsDetailModalOpen(false)
          }
        >
          {t("yopish")}
        </button>

      </div>

    </div>
  </div>
        );
      })()}

      {isCurrencyModalOpen && (
        <div
          className="modal-overlay"
          onClick={() => setIsCurrencyModalOpen(false)}
        >
          <div
            className="modal-container currency-modal"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-header">
              <div>
                <h2>{t("valyuta")}</h2>
                <p className="modal-description">{t("currency_popup_description")}</p>
              </div>
              <button
                type="button"
                className="close-btn"
                onClick={() => setIsCurrencyModalOpen(false)}
                aria-label={t("yopish")}
              >
                ✕
              </button>
            </div>
            <div className="modal-body filter-modal-body">
              <div className="currency-modal-body">
                <div className="rate-row">
                  <button
                    type="button"
                    className={`filter-btn ${currencyDisplayMode === "sum" ? "active" : ""}`}
                    onClick={() => handleCurrencyDisplayModeChange("sum")}
                  >
                    {t("currency_mode_sum_short")}
                  </button>
                  <button
                    type="button"
                    className={`filter-btn ${currencyDisplayMode === "dollar" ? "active" : ""}`}
                    onClick={() => handleCurrencyDisplayModeChange("dollar")}
                  >
                    {t("currency_mode_dollar_short")}
                  </button>
                  <button
                    type="button"
                    className={`filter-btn ${currencyDisplayMode === "combined" ? "active" : ""}`}
                    onClick={() => handleCurrencyDisplayModeChange("combined")}
                  >
                    {t("currency_mode_combined_short")}
                  </button>
                </div>
                {currencyDisplayMode !== "combined" && (
                  <div className="rate-row">
                    <label htmlFor="worker-dollar-rate">{t("dollar_rate_short")}</label>
                    <div className="rate-input-wrap">
                      <input
                        id="worker-dollar-rate"
                        type="number"
                        className="rate-input"
                        min="1"
                        inputMode="decimal"
                        value={dollarRate}
                        onChange={(event) => handleDollarRateChange(event.target.value)}
                      />
                      <span>UZS / USD</span>
                    </div>
                  </div>
                )}
              </div>
            </div>
            <div className="modal-footer">
              <button
                type="button"
                className="btn cancel"
                onClick={() => setIsCurrencyModalOpen(false)}
              >
                {t("bekor_qilish_btn")}
              </button>
              <button
                type="button"
                className="btn add"
                onClick={() => setIsCurrencyModalOpen(false)}
              >
                {t("saqlash_btn")}
              </button>
            </div>
          </div>
        </div>
      )}

      {logoutDialog && (
        <div className="confirm-overlay" onClick={() => setLogoutDialog(false)}>
          <div className="confirm-modal" onClick={(e) => e.stopPropagation()}>
            <div className="confirm-message">
              {t("Haqiqatdan ham chiqishni xohlaysizmi?")}
            </div>
            <div className="confirm-buttons">
              <button
                className="confirm-btn confirm-cancel"
                onClick={() => setLogoutDialog(false)}
              >
                {t("bekorqilish")}
              </button>
              <button
                className="confirm-btn confirm-logout"
                onClick={confirmLogout}
              >
                {t("chiqish")}
              </button>
            </div>
          </div>
        </div>
      )}

      {selectedCompletedWork && (
        createPortal(
          <div
            className="completed-work-attachment-overlay"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) closeWorkerCompletedWork();
            }}
          >
            <section
              className="completed-work-attachment-modal"
              role="dialog"
              aria-modal="true"
              aria-labelledby="worker-completed-work-attachment-title"
            >
              <header className="completed-work-attachment-header">
                <div>
                  <h2 id="worker-completed-work-attachment-title">
                    {t("completed_work_attachment_title")}
                  </h2>
                  <p>
                    {[selectedCompletedWork.work, selectedCompletedWork.date]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </div>
                <button
                  type="button"
                  className="completed-work-attachment-close"
                  onClick={closeWorkerCompletedWork}
                  disabled={isAttachmentBusy}
                  aria-label={t("yopish")}
                >
                  ×
                </button>
              </header>

              <div className="completed-work-attachment-body">
                <div className="completed-work-attachment-section">
                  <h3>{t("completed_work_attachment_existing")}</h3>
                  {selectedCompletedWork.attachments.length ? (
                    <>
                      {selectedWorkMediaAttachments.length > 0 && (
                        <div className="worker-completed-work-media-grid">
                          {selectedWorkMediaAttachments.map((attachment, index) => {
                            const name = getWorkerAttachmentName(attachment);
                            const type = getWorkerAttachmentType(attachment);
                            const media = loadedWorkMedia.find(
                              (item) => item.attachment === attachment,
                            );
                            const key =
                              attachment?.id ||
                              attachment?.localId ||
                              (typeof attachment === "string"
                                ? attachment
                                : `${name}-${index}`);
                            return (
                              <article className="worker-completed-work-media-card" key={key}>
                                <div className="worker-completed-work-media-frame">
                                  {!media ? (
                                    <div className="worker-completed-work-media-loading" />
                                  ) : media.error ? (
                                    <p className="worker-completed-work-media-error">
                                      {t("completed_work_attachment_backend_failed")}
                                    </p>
                                  ) : type.startsWith("image/") ? (
                                    <button
                                      type="button"
                                      className="worker-completed-work-media-open"
                                      onClick={() => openWorkerAttachment(attachment, true)}
                                      aria-label={name}
                                      title={name}
                                    >
                                      <img src={media.objectUrl} alt={name} />
                                    </button>
                                  ) : (
                                    <video
                                      src={media.objectUrl}
                                      controls
                                      preload="metadata"
                                      aria-label={name}
                                    />
                                  )}
                                </div>
                                <div className="worker-completed-work-media-caption">
                                  <span title={name}>{name}</span>
                                  {canDeleteWorkerAttachment(attachment) && (
                                    <button
                                      type="button"
                                      className="completed-work-attachment-chip-delete"
                                      disabled={isAttachmentBusy}
                                      onClick={() =>
                                        setAttachmentDeleteConfirmation(attachment)
                                      }
                                      title={t("completed_work_attachment_delete")}
                                      aria-label={`${t("completed_work_attachment_delete")} ${name}`}
                                    >
                                      ×
                                    </button>
                                  )}
                                </div>
                              </article>
                            );
                          })}
                        </div>
                      )}

                      {selectedWorkDocumentAttachments.length > 0 && (
                        <div className="completed-work-attachment-chips">
                          {selectedWorkDocumentAttachments.map((attachment, index) => {
                            const name = getWorkerAttachmentName(attachment);
                            const icon = "📄";
                            const content = (
                              <>
                                <span aria-hidden="true">{icon}</span>
                                <span className="completed-work-attachment-name">{name}</span>
                              </>
                            );
                            const attachmentKey =
                              attachment?.localId ||
                              attachment?.id ||
                              `${name}-${index}`;

                            return canOpenWorkerAttachment(attachment) ? (
                              <div
                                className="completed-work-attachment-chip-row"
                                key={attachmentKey}
                              >
                                <button
                                  type="button"
                                  className="completed-work-attachment-chip"
                                  disabled={isAttachmentBusy}
                                  onClick={() => openWorkerAttachment(attachment)}
                                  title={name}
                                >
                                  {content}
                                </button>
                                {canDeleteWorkerAttachment(attachment) && (
                                  <button
                                    type="button"
                                    className="completed-work-attachment-chip-delete"
                                    disabled={isAttachmentBusy}
                                    onClick={() =>
                                      setAttachmentDeleteConfirmation(attachment)
                                    }
                                    title={t("completed_work_attachment_delete")}
                                    aria-label={`${t("completed_work_attachment_delete")} ${name}`}
                                  >
                                    ×
                                  </button>
                                )}
                              </div>
                            ) : (
                              <span
                                className="completed-work-attachment-chip unavailable"
                                key={attachmentKey}
                                title={t("completed_work_attachment_local_only")}
                              >
                                {content}
                              </span>
                            );
                          })}
                        </div>
                      )}
                    </>
                  ) : (
                    <p className="completed-work-attachment-empty">
                      {t("completed_work_attachment_empty")}
                    </p>
                  )}
                </div>

                <p className="completed-work-attachment-local-notice">
                  {t(
                    isAttachmentApiConfigured()
                      ? "completed_work_attachment_local_notice"
                      : "completed_work_attachment_api_unconfigured_notice",
                  )}
                </p>

                {selectedAttachmentPreview &&
                  !selectedAttachmentPreview.attachment.type.startsWith("image/") &&
                  !selectedAttachmentPreview.attachment.type.startsWith("video/") && (
                  <section className="completed-work-attachment-preview">
                    <div className="completed-work-attachment-preview-header">
                      <h3 title={selectedAttachmentPreview.attachment.name}>
                        {selectedAttachmentPreview.attachment.name}
                      </h3>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedAttachmentPreview(null);
                          setIsAttachmentImageLightboxOpen(false);
                        }}
                        aria-label={t("yopish")}
                      >
                        ×
                      </button>
                    </div>
                    {selectedAttachmentPreview.attachment.type.startsWith("image/") ? (
                      <div
                        className="completed-work-attachment-image-stage"
                        onClick={() => setIsAttachmentImageLightboxOpen(true)}
                      >
                        <img
                          className="completed-work-attachment-preview-image"
                          src={selectedAttachmentPreview.objectUrl}
                          alt={selectedAttachmentPreview.attachment.name}
                        />
                      </div>
                    ) : selectedAttachmentPreview.attachment.type.startsWith("video/") ? (
                      <video
                        className="completed-work-attachment-preview-video"
                        src={selectedAttachmentPreview.objectUrl}
                        controls
                        preload="metadata"
                      >
                        {t("completed_work_attachment_preview_unsupported")}
                      </video>
                    ) : selectedAttachmentPreview.attachment.type === "application/pdf" ? (
                      <iframe
                        className="completed-work-attachment-preview-pdf"
                        src={selectedAttachmentPreview.objectUrl}
                        title={selectedAttachmentPreview.attachment.name}
                      />
                    ) : (
                      <div className="completed-work-attachment-preview-download">
                        <p>{t("completed_work_attachment_preview_unsupported")}</p>
                        <a
                          href={selectedAttachmentPreview.objectUrl}
                          download={selectedAttachmentPreview.attachment.name}
                        >
                          {t("completed_work_attachment_download")}
                        </a>
                      </div>
                    )}
                  </section>
                )}

                {completedWorkAttachmentMode === "upload" && (
                  <>
                    <label
                      className={`completed-work-attachment-picker${
                        isAttachmentApiConfigured() ? "" : " is-disabled"
                      }`}
                      aria-disabled={!isAttachmentApiConfigured()}
                    >
                      <input
                        type="file"
                        multiple
                        onChange={handleWorkerAttachmentSelection}
                        disabled={isAttachmentBusy || !isAttachmentApiConfigured()}
                      />
                      <span className="completed-work-attachment-picker-icon">+</span>
                      <span>
                        <strong>{t("completed_work_attachment_choose")}</strong>
                        <small>{t("completed_work_attachment_limit")}</small>
                      </span>
                    </label>

                    {selectedAttachmentFiles.length > 0 && (
                      <div className="completed-work-selected-files">
                        {selectedAttachmentFiles.map((file, index) => (
                          <div
                            className="completed-work-selected-file"
                            key={`${file.name}-${index}`}
                          >
                            <span
                              className="completed-work-selected-file-name"
                              title={file.name}
                            >
                              {file.name}
                            </span>
                            <small>{(file.size / (1024 * 1024)).toFixed(1)} MB</small>
                            {!isAttachmentBusy && (
                              <button
                                type="button"
                                onClick={() =>
                                  setSelectedAttachmentFiles((files) =>
                                    files.filter((_, fileIndex) => fileIndex !== index),
                                  )
                                }
                                aria-label={`${t("completed_work_attachment_remove")} ${file.name}`}
                              >
                                ×
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                )}

                {attachmentError && (
                  <p className="completed-work-attachment-error" role="alert">
                    {attachmentError}
                  </p>
                )}

                {isAttachmentBusy && (
                  <div
                    className="completed-work-upload-progress"
                    role="progressbar"
                    aria-valuemin="0"
                    aria-valuemax="100"
                    aria-valuenow={attachmentProgress}
                    aria-label={t("completed_work_attachment_uploading")}
                  >
                    <div>
                      <span>{t("completed_work_attachment_uploading")}</span>
                      <span>{attachmentProgress}%</span>
                    </div>
                    <div className="completed-work-upload-progress-track">
                      <span style={{ width: `${attachmentProgress}%` }} />
                    </div>
                  </div>
                )}
              </div>

              <footer className="completed-work-attachment-footer">
                <button
                  type="button"
                  className="completed-work-attachment-cancel"
                  disabled={isAttachmentBusy}
                  onClick={closeWorkerCompletedWork}
                >
                  {t("yopish")}
                </button>
                {completedWorkAttachmentMode === "upload" && (
                  <button
                    type="button"
                    className="completed-work-attachment-save"
                    disabled={
                      !selectedAttachmentFiles.length ||
                      isAttachmentBusy ||
                      !isAttachmentApiConfigured() ||
                      selectedCompletedWork.attachments.length +
                        selectedAttachmentFiles.length >
                        MAX_COMPLETED_WORK_ATTACHMENTS
                    }
                    onClick={uploadWorkerAttachments}
                  >
                    {isAttachmentBusy
                      ? t("completed_work_attachment_uploading")
                      : t("completed_work_attachment_upload")}
                  </button>
                )}
              </footer>
            </section>
          </div>,
          document.body,
        )
      )}

      {attachmentDeleteConfirmation &&
        createPortal(
          <div
            className="completed-work-attachment-confirm-overlay"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) {
                setAttachmentDeleteConfirmation(null);
              }
            }}
          >
            <section
              className="completed-work-attachment-confirm-dialog"
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="worker-attachment-confirm-title"
              aria-describedby="worker-attachment-confirm-message"
              onMouseDown={(event) => event.stopPropagation()}
            >
              <div className="completed-work-attachment-confirm-icon" aria-hidden="true">
                !
              </div>
              <h3 id="worker-attachment-confirm-title">
                {t("completed_work_attachment_delete")}
              </h3>
              <p id="worker-attachment-confirm-message">
                {t("completed_work_attachment_delete_confirm")}
              </p>
              <p className="completed-work-attachment-confirm-filename">
                {getWorkerAttachmentName(attachmentDeleteConfirmation)}
              </p>
              <div className="completed-work-attachment-confirm-actions">
                <button
                  type="button"
                  onClick={() => setAttachmentDeleteConfirmation(null)}
                  disabled={isAttachmentBusy}
                >
                  {t("Cancel")}
                </button>
                <button
                  type="button"
                  className="is-danger"
                  onClick={deleteWorkerAttachment}
                  disabled={isAttachmentBusy}
                >
                  {t("Delete")}
                </button>
              </div>
            </section>
          </div>,
          document.body,
        )}

      {isAttachmentImageLightboxOpen &&
        selectedAttachmentPreview &&
        createPortal(
          <div
            className="completed-work-image-lightbox"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) {
                setIsAttachmentImageLightboxOpen(false);
              }
            }}
          >
            <div
              className="completed-work-image-lightbox-content"
              role="dialog"
              aria-modal="true"
            >
              <button
                type="button"
                className="completed-work-image-lightbox-close"
                onClick={() => setIsAttachmentImageLightboxOpen(false)}
                aria-label={t("yopish")}
              >
                ×
              </button>
              <img
                src={selectedAttachmentPreview.objectUrl}
                alt={selectedAttachmentPreview.attachment.name}
              />
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}

export default WorkerDashboard;
