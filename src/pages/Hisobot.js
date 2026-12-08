import React, { useState, useEffect, useCallback, useRef } from "react";
import { createPortal } from "react-dom";
import "../styles/Hisobot.css";
import { useTranslation } from "react-i18next";
import { Link, useNavigate } from "react-router-dom";
import { HiMenu, HiX } from "react-icons/hi";
import ProjectReport from "./ProjectReport";
import BranchReport from "../components/BranchReport";
import CompletedWorkMediaGallery from "../components/CompletedWorkMediaGallery";
import NewProject from "../images/new-project.png";
import { db, auth } from "../Firebase/Firebase";
import {
  deleteCompletedWorkAttachment,
  getCompletedWorkAttachmentFile,
  getCompletedWorkEntryId,
  getCompletedWorkAttachmentUrl,
  isAttachmentApiConfigured,
  listCompletedWorkAttachments,
  MAX_COMPLETED_WORK_ATTACHMENT_BYTES,
  MAX_COMPLETED_WORK_ATTACHMENTS,
  uploadCompletedWorkAttachment,
} from "../utils/completedWorkAttachments";
import { doc, getDoc, setDoc } from "firebase/firestore";
import { signOut } from "firebase/auth";
import FloatingCalculator from "../components/FloatingCalculator";
import Loading from "../components/Loading";
import { AnimatePresence } from "framer-motion";
import {
  deleteWorkerRelatedData,
  getWorkerInviteCodeId,
  saveBossCabinet,
} from "../auth/firestoreOwnership";
import AssistantManager from "../components/AssistantManager";
import { getBossSectionSnapshot, saveBossSectionSnapshot } from "../auth/assistantSnapshots";
import { SiLibreofficecalc } from "react-icons/si";
import {
  createAssistantRecord,
  deleteAssistantRecord,
  subscribeAssistantRecords,
  updateAssistantRecord,
} from "../auth/assistantRecords";
import { downloadReportExcel } from "../utils/exportReportExcel";

const getProjectHistoryKey = (item, fallbackObjectName = "") =>
  item.id !== undefined && item.id !== null
    ? `id:${String(item.id)}`
    : JSON.stringify([
        item.type,
        item.date,
        item.work,
        item.percent,
        item.amount,
        item.received,
        item.currency,
        item.receivedCurrency,
        item.objectName || fallbackObjectName,
      ]);

const createCurrentWorkEntryId = (workerId, objectId) =>
  `current-${String(objectId ?? "root")}-${String(workerId)}-${Date.now()}-${Math.random()
    .toString(36)
    .slice(2, 8)}`;

const getCurrentWorkEntryId = (workerId, objectId, work, currentWorkEntryId) =>
  currentWorkEntryId ||
  getCompletedWorkEntryId(workerId, {
    work,
    objectName: `current:${String(objectId ?? "root")}`,
    percent: "",
  });

const getNextCurrentWorkEntryId = (worker, workerId, objectId, nextWork) => {
  if (!nextWork) return "";
  if (nextWork === worker?.currentWork) {
    return getCurrentWorkEntryId(
      workerId,
      objectId,
      nextWork,
      worker.currentWorkEntryId,
    );
  }
  return createCurrentWorkEntryId(workerId, objectId);
};

const getStoredAssistantSections = () => {
  try {
    const sections = JSON.parse(localStorage.getItem("assistantSections") || "[]");
    return Array.isArray(sections) ? sections : [];
  } catch (error) {
    console.error("Invalid assistant section data:", error);
    return [];
  }
};

const isMatchingProjectWorkStats = (worker, item) => {
  if (
    !worker ||
    !item ||
    (item.type !== "project_completed" && item.type !== "archived")
  ) {
    return false;
  }
  const normalize = (value) => String(value || "").trim().toLowerCase();
  const normalizePercent = (value) => normalize(value).replace(/\s/g, "").replace(/%$/, "");
  return (
    Boolean(normalize(item.work)) &&
    normalize(worker.prevWork) === normalize(item.work) &&
    normalizePercent(worker.prevWorkPercent) === normalizePercent(item.percent)
  );
};

const createWorkerObjectCopy = (worker) => ({
  ...worker,
  history: Array.isArray(worker.history)
    ? worker.history.map((item) => ({ ...item }))
    : [],
});

const workerRestoreIdentityFields = new Set([
  "id",
  "workerName",
  "workerCode",
  "createdAt",
  "history",
  "sourceObjectId",
  "assistantRecordId",
  "createdByEmail",
  "includeInAllWorkers",
]);

const createWorkerWorkRestoreData = (worker) =>
  Object.fromEntries(
    Object.entries(worker).filter(([key]) => !workerRestoreIdentityFields.has(key)),
  );

const createNewWorkerObjectCopy = (worker) => ({
  ...worker,
  amountToReceive: "0",
  currencyToReceive: "dollar",
  dateToGive: "",
  amountAlreadyReceived: "0",
  currencyAlreadyReceived: "dollar",
  dateAlreadyReceived: "",
  currentWork: "",
  workPercent: "",
  prevWork: "",
  prevWorkPercent: "",
  givenThisMonthAmount: "",
  givenThisMonthPercent: "",
  contractId: "",
  contractName: "",
  isPaid: false,
  history: [],
});

const computeContractTotals = (contractsList = []) =>
  (Array.isArray(contractsList) ? contractsList : []).reduce(
    (acc, contract) => {
      const amt = parseFloat(contract?.amount) || 0;
      if (contract?.currency === "sum") acc.sum += amt;
      else acc.dollar += amt;
      return acc;
    },
    { sum: 0, dollar: 0 },
  );

const normalizeWorkerObjects = (
  rawObjects,
  currentWorkersList = [],
  balanceDefaults = {},
) => {
  if (!Array.isArray(rawObjects)) return [];
  const baseWorkers = Array.isArray(currentWorkersList) ? currentWorkersList : [];
  return rawObjects.map((obj) => ({
    ...obj,
    totalBalance: obj.totalBalance || balanceDefaults.totalBalance || { sum: 0, dollar: 0 },
    initialBalance: obj.initialBalance || balanceDefaults.initialBalance || { sum: 0, dollar: 0 },
    contractAmount: obj.contractAmount || balanceDefaults.contractAmount || { sum: 0, dollar: 0 },
    contracts: Array.isArray(obj.contracts) ? obj.contracts : [],
    balanceTransactions: Array.isArray(obj.balanceTransactions)
      ? obj.balanceTransactions
      : balanceDefaults.balanceTransactions || [],
    deletedBalanceTransactions: Array.isArray(obj.deletedBalanceTransactions)
      ? obj.deletedBalanceTransactions
      : balanceDefaults.deletedBalanceTransactions || [],
    workers: Array.isArray(obj.workers)
      ? obj.workers
      : baseWorkers.map(createWorkerObjectCopy),
  }));
};

function Hisobot() {
  const navigate = useNavigate();
  const { t, i18n } = useTranslation();
  const isAssistant = localStorage.getItem("role") === "assistant";
  const [assistantSections] = useState(getStoredAssistantSections);
  const assistantBossEmail = localStorage.getItem("bossEmail")?.toLowerCase() || "";

  // State Definitions
  const [username, setUsername] = useState(localStorage.getItem("username")?.toLowerCase() || "");
  const [logoutDialog, setLogoutDialog] = useState(false);
  const [addWorkerModal, setAddWorkerModal] = useState(false);
  const [balansQoshish, setBalansQoshish] = useState(false);
  const [workerName, setWorkerName] = useState("");
  const [workerCode, setWorkerCode] = useState("");
  const [amountToReceive, setAmountToReceive] = useState("");
  const [dateToGive, setDateToGive] = useState("");
  const [amountAlreadyReceived, setAmountAlreadyReceived] = useState("");
  const [dateAlreadyReceived, setDateAlreadyReceived] = useState("");
  const [currencyToReceive, setCurrencyToReceive] = useState("dollar");
  const [currencyAlreadyReceived, setCurrencyAlreadyReceived] = useState("dollar");
  const [includeInAllWorkers, setIncludeInAllWorkers] = useState(false);
  const [selectedContractId, setSelectedContractId] = useState("");
  const [givenThisMonthAmount, setGivenThisMonthAmount] = useState("");
  const [givenThisMonthPercent, setGivenThisMonthPercent] = useState("");
  const [balanceAmount, setBalanceAmount] = useState("");
  const [balanceCurrency, setBalanceCurrency] = useState("dollar");
  const [balanceMode, setBalanceMode] = useState("add");
  const [contractNameInput, setContractNameInput] = useState("");
  const [editingContractId, setEditingContractId] = useState(null);
  const [editingContractObjectId, setEditingContractObjectId] = useState(null);
  const [pendingContractAction, setPendingContractAction] = useState(null);

  // Search & Filter State
  const [searchTerm, setSearchTerm] = useState("");
  const [activeFilter, setActiveFilter] = useState(() => {
    const storedUser = localStorage.getItem("username")?.toLowerCase();
    const saf = storedUser ? localStorage.getItem(`activeFilter_${storedUser}`) : null;
    return saf && ["all", "oldest", "high"].includes(saf) ? saf : "all";
  });
  const [currencyDisplayMode, setCurrencyDisplayMode] = useState("combined"); // combined, sum, dollar
  const [dollarRate, setDollarRate] = useState(12000);
  const [isExportModalOpen, setIsExportModalOpen] = useState(false);
  const [isExporting, setIsExporting] = useState(false);

  // New Work Fields States
  const [currentWork, setCurrentWork] = useState("");
  const [workPercent, setWorkPercent] = useState("");
  const [isOtherWork, setIsOtherWork] = useState(false);
  const [isOtherWorkPercent, setIsOtherWorkPercent] = useState(false);
  const [customWork, setCustomWork] = useState("");
  const [customWorkPercent, setCustomWorkPercent] = useState("");
  const [prevWork, setPrevWork] = useState("");
  const [prevWorkPercent, setPrevWorkPercent] = useState("");
  const [isOtherPrevWork, setIsOtherPrevWork] = useState(false);
  const [isOtherPrevWorkPercent, setIsOtherPrevWorkPercent] = useState(false);
  const [customPrevWork, setCustomPrevWork] = useState("");
  const [customPrevWorkPercent, setCustomPrevWorkPercent] = useState("");

  // Persistence States
  const [workers, setWorkers] = useState([]);
  const [assistantRecords, setAssistantRecords] = useState([]);
  const [totalBalance, setTotalBalance] = useState({ sum: 0, dollar: 0 });
  const [initialBalance, setInitialBalance] = useState({ sum: 0, dollar: 0 });
  const [contractAmount, setContractAmount] = useState({ sum: 0, dollar: 0 });
  const [contracts, setContracts] = useState([]);
  const [balanceTransactions, setBalanceTransactions] = useState([]);
  const [deletedBalanceTransactions, setDeletedBalanceTransactions] = useState([]);
  const [isBalanceHistoryOpen, setIsBalanceHistoryOpen] = useState(false);
  const [balanceHistoryTab, setBalanceHistoryTab] = useState("active");
  const [editingBalanceTransaction, setEditingBalanceTransaction] = useState(null);
  const [showBalanceEditConfirm, setShowBalanceEditConfirm] = useState(false);
  const [permanentlyDeletingBalanceId, setPermanentlyDeletingBalanceId] = useState(null);
  const [pendingBalanceAction, setPendingBalanceAction] = useState(null);

  // UI/Edit Mode States
  const [editMode, setEditMode] = useState(false);
  const [editingWorkerId, setEditingWorkerId] = useState(null);

  // Mini Calculator State
  const [expandedHistory, setExpandedHistory] = useState([]); // Track which worker's history is shown

  // Undo Functionality State
  const [undoState, setUndoState] = useState(null);
  const [undoHistory, setUndoHistory] = useState([]);
  const undoHistoryRef = useRef([]);
  const [isUndoToastDismissed, setIsUndoToastDismissed] = useState(true);
  const [selectedUndoHistoryIds, setSelectedUndoHistoryIds] = useState([]);
  const [isUndoHistoryModalOpen, setIsUndoHistoryModalOpen] = useState(false);
  const [showUndoConfirm, setShowUndoConfirm] = useState(false);
  const [showPerformUndoConfirm, setShowPerformUndoConfirm] = useState(false);

  // Custom Delete Modal State
  const [deleteWorkerId, setDeleteWorkerId] = useState(null);

  // History Edit & Delete State
  const [deleteHistoryData, setDeleteHistoryData] = useState(null);
  const [editingHistoryData, setEditingHistoryData] = useState(null);
  const [selectedCompletedWork, setSelectedCompletedWork] = useState(null);
  const [loadedCompletedWorkMedia, setLoadedCompletedWorkMedia] = useState([]);
  const [selectedCompletedWorkAttachmentPreview, setSelectedCompletedWorkAttachmentPreview] =
    useState(null);
  const [isCompletedWorkImageLightboxOpen, setIsCompletedWorkImageLightboxOpen] =
    useState(false);
  const [deletingCompletedWorkAttachmentId, setDeletingCompletedWorkAttachmentId] = useState(null);
  const [completedWorkAttachmentDeleteConfirmation, setCompletedWorkAttachmentDeleteConfirmation] =
    useState(null);
  const [completedWorkAttachmentMode, setCompletedWorkAttachmentMode] = useState("view");
  const [selectedCompletedWorkFiles, setSelectedCompletedWorkFiles] = useState([]);
  const [isUploadingCompletedWorkFiles, setIsUploadingCompletedWorkFiles] = useState(false);
  const [completedWorkUploadProgress, setCompletedWorkUploadProgress] = useState(0);
  const [completedWorkUploadError, setCompletedWorkUploadError] = useState("");

  const getCompletedWorkAttachmentType = (attachment) => {
    if (attachment?.type || attachment?.contentType) {
      return attachment.type || attachment.contentType;
    }
    const filename = String(attachment?.name || attachment?.fileName || "").toLowerCase();
    if (/\.(png|jpe?g|gif|webp|bmp|svg)$/.test(filename)) return "image/*";
    if (/\.(mp4|webm|mov|m4v)$/.test(filename)) return "video/*";
    if (filename.endsWith(".pdf")) return "application/pdf";
    return "application/octet-stream";
  };

  const isCompletedWorkMediaAttachment = (attachment) => {
    const type = getCompletedWorkAttachmentType(attachment);
    return type.startsWith("image/") || type.startsWith("video/");
  };

  useEffect(() => {
    let cancelled = false;
    const objectUrls = [];
    const ownerUid = auth.currentUser?.uid;
    const attachments = Array.isArray(selectedCompletedWork?.attachments)
      ? selectedCompletedWork.attachments
      : [];
    const mediaAttachments = attachments.filter((attachment) => {
      const type = attachment?.type || attachment?.contentType || "";
      const filename = String(attachment?.name || attachment?.fileName || "").toLowerCase();
      return (
        type.startsWith("image/") ||
        type.startsWith("video/") ||
        /\.(png|jpe?g|gif|webp|bmp|svg|mp4|webm|mov|m4v)$/.test(filename)
      );
    });

    if (!selectedCompletedWork || mediaAttachments.length === 0) {
      setLoadedCompletedWorkMedia([]);
      return undefined;
    }

    setLoadedCompletedWorkMedia([]);
    const loadMedia = async () => {
      const media = await Promise.all(
        mediaAttachments.map(async (attachment) => {
          const canOpen = Boolean(
            ownerUid &&
              (attachment.localId?.startsWith(`${ownerUid}:`) ||
                (attachment.storageType === "backend" && attachment.id) ||
                (typeof attachment?.url === "string" && /^https?:\/\//i.test(attachment.url))),
          );
          if (!canOpen) {
            return { attachment, unavailable: true };
          }
          try {
            const objectUrl = await getCompletedWorkAttachmentUrl(attachment, ownerUid, {
              workerId: selectedCompletedWork.workerId,
              entryId: selectedCompletedWork.id,
              bossEmail: username,
            });
            objectUrls.push(objectUrl);
            return { attachment, objectUrl };
          } catch (error) {
            console.error("Could not load completed-work media attachment:", error);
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
      setLoadedCompletedWorkMedia(media);
    };
    loadMedia();

    return () => {
      cancelled = true;
      objectUrls.forEach((url) => {
        if (url.startsWith("blob:")) URL.revokeObjectURL(url);
      });
    };
  }, [selectedCompletedWork, username]);

  useEffect(() => {
    const objectUrl = selectedCompletedWorkAttachmentPreview?.objectUrl;
    return () => {
      if (objectUrl?.startsWith("blob:")) URL.revokeObjectURL(objectUrl);
    };
  }, [selectedCompletedWorkAttachmentPreview]);

  useEffect(() => {
    if (!isCompletedWorkImageLightboxOpen && !completedWorkAttachmentDeleteConfirmation) {
      return undefined;
    }
    const handleKeyDown = (event) => {
      if (event.key !== "Escape") return;
      if (completedWorkAttachmentDeleteConfirmation) {
        setCompletedWorkAttachmentDeleteConfirmation(null);
      } else {
        setIsCompletedWorkImageLightboxOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isCompletedWorkImageLightboxOpen, completedWorkAttachmentDeleteConfirmation]);

  // Linear Stats State
  const [chartPeriod, setChartPeriod] = useState("week"); // day, week, month, year

  // Detail Modal State
  const [isDetailModalOpen, setIsDetailModalOpen] = useState(false);
  const [selectedWorker, setSelectedWorker] = useState(null);
  const [isContractListModalOpen, setIsContractListModalOpen] = useState(false);
  const [newProjectConfirmId, setNewProjectConfirmId] = useState(null);

  // Responsive State
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [isRightPanelOpen, setIsRightPanelOpen] = useState(false);
  const [isFilterModalOpen, setIsFilterModalOpen] = useState(false);
  const [isConstructionExpanded, setIsConstructionExpanded] = useState(false);
  const [assistantManagerOpen, setAssistantManagerOpen] = useState(false);
  const pageExporterRef = useRef(null);
  const [pageExporterReady, setPageExporterReady] = useState(false);
  const lastCloudPayloadRef = useRef(null);
  const lastCloudSectionPayloadsRef = useRef({});
  const registerPageExporter = useCallback((exporter) => {
    pageExporterRef.current = exporter;
    setPageExporterReady(Boolean(exporter));
  }, []);
  const [activeReportSection, setActiveReportSection] = useState(() =>
    isAssistant ? assistantSections[0] || "" : "workers",
  );
  const [isReportSelectionActive, setIsReportSelectionActive] = useState(!isAssistant);

  // Dynamic Project Files State
  const [projectFiles, setProjectFiles] = useState([]);
  const [activeProjectId, setActiveProjectId] = useState(null); // null = workers view
  const [isFileModalOpen, setIsFileModalOpen] = useState(false);
  const [newFileName, setNewFileName] = useState("");
  const [deleteProjectId, setDeleteProjectId] = useState(null);

  // New Categories State
  const [showFloatingCalc, setShowFloatingCalc] = useState(false);
  const [isOfficeExpanded, setIsOfficeExpanded] = useState(false);
  const [isWorkersExpanded, setIsWorkersExpanded] = useState(false);
  const [officeBranches, setOfficeBranches] = useState([]);
  const [workerObjects, setWorkerObjects] = useState([]);
  const [activeBranchId, setActiveBranchId] = useState(null);
  const [activeWorkerObjectId, setActiveWorkerObjectId] = useState(null);
  const [fileModalType, setFileModalType] = useState("project"); // "project", "branch", "object"
  const [deleteItemId, setDeleteItemId] = useState(null); // reuse for branch/object deletion
  const [editingItem, setEditingItem] = useState(null);
  const [showRenameConfirm, setShowRenameConfirm] = useState(false);

  // Global Worker Email State
  const [globalWorkerEmail, setGlobalWorkerEmail] = useState("");
  const [savedGlobalWorkerEmail, setSavedGlobalWorkerEmail] = useState("");
  const [emailError, setEmailError] = useState("");
  const [syncStatus, setSyncStatus] = useState("synced"); // synced, syncing, offline
  const [cloudLoadComplete, setCloudLoadComplete] = useState(false);
  const isInitialCloudLoadRef = useRef(true);
  const initialDataLoadStartedRef = useRef(false);

  // Language State
  const [age, setAge] = useState(i18n.language || "uz");
  const [isOffline, setIsOffline] = useState(!window.navigator.onLine);

  const workerContextId = activeWorkerObjectId === null
    ? "workers"
    : `workerObject:${activeWorkerObjectId}`;
  const savedWorkers = activeWorkerObjectId === null
    ? workers
    : workerObjects.find((object) => object.id === activeWorkerObjectId)?.workers || [];
  const currentWorkers = [
    ...savedWorkers,
    ...assistantRecords
      .filter((record) => record.type === "worker" && record.contextId === workerContextId)
      .map((record) => ({
        ...record.payload,
        id: record.id,
        assistantRecordId: record.id,
        createdByEmail: record.createdByEmail,
      })),
  ];

  const statsWorkers = activeWorkerObjectId !== null
    ? currentWorkers
    : [
        ...currentWorkers.filter(
          (w) =>
            parseFloat(w.amountToReceive) > 0 ||
            parseFloat(w.amountAlreadyReceived) > 0 ||
            (w.history && w.history.length > 0),
        ),
        ...workerObjects.flatMap((obj) =>
          (Array.isArray(obj.workers) ? obj.workers : []).filter(
            (w) =>
              w.includeInAllWorkers === true &&
              !currentWorkers.some((cw) => String(cw.id) === String(w.id)),
          ),
        ),
      ];

  const activeWorkerObject = workerObjects.find(
    (object) => object.id === activeWorkerObjectId,
  );

  const aggregatedInitialBalance = workerObjects.reduce(
    (acc, obj) => ({
      sum: acc.sum + (parseFloat(obj.initialBalance?.sum) || 0),
      dollar: acc.dollar + (parseFloat(obj.initialBalance?.dollar) || 0),
    }),
    {
      sum: parseFloat(initialBalance?.sum) || 0,
      dollar: parseFloat(initialBalance?.dollar) || 0,
    },
  );

  const aggregatedTotalBalance = workerObjects.reduce(
    (acc, obj) => ({
      sum: acc.sum + (parseFloat(obj.totalBalance?.sum) || 0),
      dollar: acc.dollar + (parseFloat(obj.totalBalance?.dollar) || 0),
    }),
    {
      sum: parseFloat(totalBalance?.sum) || 0,
      dollar: parseFloat(totalBalance?.dollar) || 0,
    },
  );

  const scopedContractTotals = computeContractTotals(
    workerObjects.flatMap((object) =>
      Array.isArray(object.contracts) ? object.contracts : [],
    ),
  );
  const hasScopedContracts = workerObjects.some(
    (object) => Array.isArray(object.contracts) && object.contracts.length > 0,
  );
  const hasDuplicateLegacyContractAmount =
    (!Array.isArray(contracts) || contracts.length === 0) &&
    hasScopedContracts &&
    Math.abs((parseFloat(contractAmount?.sum) || 0) - scopedContractTotals.sum) < 0.01 &&
    Math.abs((parseFloat(contractAmount?.dollar) || 0) - scopedContractTotals.dollar) < 0.01;
  const rootContractAmount = hasDuplicateLegacyContractAmount
    ? { sum: 0, dollar: 0 }
    : contractAmount;

  const aggregatedContractAmount = workerObjects.reduce(
    (acc, obj) => ({
      sum: acc.sum + (parseFloat(obj.contractAmount?.sum) || 0),
      dollar: acc.dollar + (parseFloat(obj.contractAmount?.dollar) || 0),
    }),
    {
      sum: parseFloat(rootContractAmount?.sum) || 0,
      dollar: parseFloat(rootContractAmount?.dollar) || 0,
    },
  );

  const aggregatedBalanceTransactions = [
    ...(Array.isArray(balanceTransactions) ? balanceTransactions : []),
    ...workerObjects.flatMap((obj) => (Array.isArray(obj.balanceTransactions) ? obj.balanceTransactions : [])),
  ];

  const aggregatedDeletedBalanceTransactions = [
    ...(Array.isArray(deletedBalanceTransactions) ? deletedBalanceTransactions : []),
    ...workerObjects.flatMap((obj) => (Array.isArray(obj.deletedBalanceTransactions) ? obj.deletedBalanceTransactions : [])),
  ];

  const activeTotalBalance = activeWorkerObject
    ? (activeWorkerObject.totalBalance || { sum: 0, dollar: 0 })
    : aggregatedTotalBalance;
  const activeInitialBalance = activeWorkerObject
    ? (activeWorkerObject.initialBalance || { sum: 0, dollar: 0 })
    : aggregatedInitialBalance;
  const activeContractAmount = activeWorkerObject
    ? (activeWorkerObject.contractAmount || { sum: 0, dollar: 0 })
    : aggregatedContractAmount;
  const getEffectiveContractsList = (contractsList, legacyContractAmount) => {
    if (Array.isArray(contractsList) && contractsList.length > 0) {
      return contractsList;
    }
    const legacy = [];
    const dolAmt = parseFloat(legacyContractAmount?.dollar) || 0;
    const sumAmt = parseFloat(legacyContractAmount?.sum) || 0;
    if (dolAmt > 0) {
      legacy.push({
        id: "legacy-dollar",
        name: t("shartnoma_summasi") || "Shartnoma",
        amount: dolAmt,
        currency: "dollar",
        isLegacy: true,
      });
    }
    if (sumAmt > 0) {
      legacy.push({
        id: "legacy-sum",
        name: t("shartnoma_summasi") || "Shartnoma",
        amount: sumAmt,
        currency: "sum",
        isLegacy: true,
      });
    }
    return legacy;
  };
  const activeContracts = activeWorkerObject
    ? getEffectiveContractsList(activeWorkerObject.contracts, activeWorkerObject.contractAmount).map((contract) => ({
        ...contract,
        objectId: activeWorkerObjectId,
      }))
    : [
        ...getEffectiveContractsList(contracts, rootContractAmount).map((contract) => ({
          ...contract,
          objectId: null,
        })),
        ...workerObjects.flatMap((obj) =>
          getEffectiveContractsList(obj.contracts, obj.contractAmount).map((c) => ({
            ...c,
            objectName: obj.name,
            objectId: obj.id,
          })),
        ),
      ];
  const activeBalanceTransactions = activeWorkerObject
    ? (activeWorkerObject.balanceTransactions || [])
    : aggregatedBalanceTransactions;
  const activeDeletedBalanceTransactions = activeWorkerObject
    ? (activeWorkerObject.deletedBalanceTransactions || [])
    : aggregatedDeletedBalanceTransactions;

  const updateScopedBalanceState = (key, rootSetter, update, fallback) => {
    if (activeWorkerObjectId === null) {
      rootSetter(update);
      return;
    }

    setWorkerObjects((objects) =>
      objects.map((object) => {
        if (object.id !== activeWorkerObjectId) return object;
        const previousValue = object[key] ?? fallback;
        return {
          ...object,
          [key]: typeof update === "function" ? update(previousValue) : update,
        };
      }),
    );
  };
  const updateScopedTotalBalance = (update) =>
    updateScopedBalanceState("totalBalance", setTotalBalance, update, { sum: 0, dollar: 0 });
  const updateScopedInitialBalance = (update) =>
    updateScopedBalanceState("initialBalance", setInitialBalance, update, { sum: 0, dollar: 0 });
  const updateScopedContractAmount = (update) =>
    updateScopedBalanceState("contractAmount", setContractAmount, update, { sum: 0, dollar: 0 });
  const updateContractsForObject = (objectId, nextContracts) => {
    const cleanContracts = (Array.isArray(nextContracts) ? nextContracts : []).map((c) => {
      const copy = { ...c };
      delete copy.isLegacy;
      delete copy.objectId;
      delete copy.objectName;
      return copy;
    });
    const nextTotals = computeContractTotals(cleanContracts);
    if (objectId === null) {
      setContracts(cleanContracts);
      setContractAmount(nextTotals);
      return;
    }
    if (hasDuplicateLegacyContractAmount) {
      setContracts([]);
      setContractAmount({ sum: 0, dollar: 0 });
    }
    setWorkerObjects((objects) =>
      objects.map((object) =>
        String(object.id) === String(objectId)
          ? {
              ...object,
              contracts: cleanContracts,
              contractAmount: nextTotals,
            }
          : object,
      ),
    );
  };
  const updateScopedBalanceTransactions = (update) =>
    updateScopedBalanceState("balanceTransactions", setBalanceTransactions, update, []);
  const updateScopedDeletedBalanceTransactions = (update) =>
    updateScopedBalanceState(
      "deletedBalanceTransactions",
      setDeletedBalanceTransactions,
      update,
      [],
    );

  const getWorkerObjectWorkHistory = (workerId, objectId = null) =>
    workerObjects
      .filter((workerObject) => objectId === null || workerObject.id === objectId)
      .flatMap((workerObject) => {
      const objectWorker = (Array.isArray(workerObject.workers) ? workerObject.workers : []).find(
        (worker) => String(worker.id) === String(workerId),
      );
      if (!objectWorker) return [];

      const rootWorker = workers.find((worker) => String(worker.id) === String(workerId));
      const rootHistoryKeys = new Set(
        (rootWorker?.history || [])
          .filter((item) => item.type === "project_completed" || item.type === "archived")
          .map((item) => getProjectHistoryKey(item)),
      );
      const history = (Array.isArray(objectWorker.history) ? objectWorker.history : [])
        .map((item, historyIndex) => ({ ...item, historyIndex }))
        .filter(
          (item) =>
            (item.type === "project_completed" || item.type === "archived") &&
            (item.objectName ||
              (item.workerObjectId !== undefined && item.workerObjectId !== null) ||
              !rootHistoryKeys.has(getProjectHistoryKey(item, workerObject.name))),
        )
        .map((item) => ({
          ...item,
          objectName: item.objectName || workerObject.name,
          workerObjectId: workerObject.id,
        }));

      if (!objectWorker.currentWork) return history;
      return [
        ...history,
        {
          id: getCurrentWorkEntryId(
            workerId,
            workerObject.id,
            objectWorker.currentWork,
            objectWorker.currentWorkEntryId,
          ),
          work: objectWorker.currentWork,
          percent: objectWorker.workPercent || "0%",
          objectName: workerObject.name,
          type: "current",
          isCurrent: true,
          workerObjectId: workerObject.id,
        },
      ];
      });

  useEffect(() => {
    const ownerEmail = isAssistant ? assistantBossEmail : username;
    if (!ownerEmail) return undefined;
    return subscribeAssistantRecords(
      ownerEmail,
      "workers",
      setAssistantRecords,
      (error) => console.error("Failed to load assistant worker records:", error),
    );
  }, [isAssistant, assistantBossEmail, username]);

  const updateCurrentWorkers = (update) => {
    if (activeWorkerObjectId === null) {
      setWorkers(update);
      return;
    }

    setWorkerObjects((currentObjects) =>
      currentObjects.map((object) => {
        if (object.id !== activeWorkerObjectId) return object;
        const objectWorkers = Array.isArray(object.workers) ? object.workers : [];
        return {
          ...object,
          workers: typeof update === "function" ? update(objectWorkers) : update,
        };
      }),
    );
  };

  useEffect(() => {
    const handleStatus = () => setIsOffline(!window.navigator.onLine);
    window.addEventListener("online", handleStatus);
    window.addEventListener("offline", handleStatus);
    return () => {
      window.removeEventListener("online", handleStatus);
      window.removeEventListener("offline", handleStatus);
    };
  }, []);

  const validateEmail = (email) => {
    return String(email)
      .toLowerCase()
      .match(
        /^(([^<>()[\]\\.,;:\s@"]+(\.[^<>()[\]\\.,;:\s@"]+)*)|(".+"))@((\[[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\])|(([a-zA-Z\-0-9]+\.)+[a-zA-Z]{2,}))$/
      );
  };

  const normalizeAmountString = (value) => {
    if (value === "" || value === null || value === undefined) return "";
    const str = String(value).trim();
    if (str === "") return "";
    const cleaned = str.replace(/^0+(?=\d)/, "");
    return cleaned === "" ? "0" : cleaned;
  };
  const parseAmount = (value) => parseFloat(value) || 0;
  const convertToSum = (amount, currency) =>
    currency === "sum" ? amount : amount * dollarRate;
  const convertToDollar = (amount, currency) =>
    currency === "dollar" ? amount : dollarRate > 0 ? amount / dollarRate : 0;
  // Returns the workerObject name that contains the given workerId, or null
  const getWorkerObjectName = (workerId) => {
    const obj = workerObjects.find((o) =>
      Array.isArray(o.workers) &&
      o.workers.some((w) => String(w.id) === String(workerId))
    );
    return obj ? obj.name : null;
  };
  const getWorkerObjectCurrentWork = (workerId) => {
    for (const object of workerObjects) {
      const objectWorker = (Array.isArray(object.workers) ? object.workers : []).find(
        (worker) => String(worker.id) === String(workerId) && worker.currentWork,
      );
      if (objectWorker) {
        return { work: objectWorker.currentWork, objectName: object.name };
      }
    }
    return null;
  };

  const getWorkerSummary = (workersList, includePaymentCounts = true) => {
    const list = Array.isArray(workersList) ? workersList : [];
    const sumForList = (amountKey, currencyKey, currency) =>
      list
        .filter((worker) => worker[currencyKey] === currency)
        .reduce((sum, worker) => sum + parseAmount(worker[amountKey]), 0);
    const paidCount = list.filter((worker) => worker.isPaid).length;

    const summary = [
      [t("report_export_generated_at"), new Date()],
      [t("report_export_worker_count"), list.length],
    ];

    if (includePaymentCounts) {
      summary.push(
        [t("report_export_paid_count"), paidCount],
        [t("report_export_unpaid_count"), list.length - paidCount],
      );
    }

    summary.push(
      [t("report_export_total_due_sum"), sumForList("amountToReceive", "currencyToReceive", "sum")],
      [t("report_export_total_due_dollar"), sumForList("amountToReceive", "currencyToReceive", "dollar")],
      [t("report_export_received_sum"), sumForList("amountAlreadyReceived", "currencyAlreadyReceived", "sum")],
      [t("report_export_received_dollar"), sumForList("amountAlreadyReceived", "currencyAlreadyReceived", "dollar")],
    );
    return summary;
  };

  const handleCurrencyDisplayModeChange = (mode) => {
    setCurrencyDisplayMode(mode);
    if (!username) return;

    localStorage.setItem(`currencyDisplayMode_${username}`, mode);
    if (!isAssistant) {
      saveBossCabinet(username, { currencyDisplayMode: mode }).catch((error) => {
        console.error("Failed to save currency display mode:", error);
      });
    }
  };

  const handleDollarRateChange = (value) => {
    const rate = parseFloat(value) || 0;
    setDollarRate(rate);
    if (username) {
      localStorage.setItem(`dollarRate_${username}`, JSON.stringify(rate));
    }
  };

  const handleDollarRateCommit = () => {
    if (!username || isAssistant || dollarRate <= 0) return;
    saveBossCabinet(username, { dollarRate }).catch((error) => {
      console.error("Failed to save dollar exchange rate:", error);
    });
  };

  const handleActiveFilterChange = (filter) => {
    setActiveFilter(filter);
    if (!username) return;

    localStorage.setItem(`activeFilter_${username}`, filter);
    if (!isAssistant) {
      saveBossCabinet(username, { activeFilter: filter }).catch((error) => {
        console.error("Failed to save active filter:", error);
      });
    }
  };

  const getWorkerSalaryForSort = (w) => {
    let amount = parseAmount(w.amountToReceive);
    let currency = w.currencyToReceive;

    if (activeWorkerObjectId === null && amount <= 0) {
      for (const obj of workerObjects) {
        if (Array.isArray(obj.workers)) {
          const found = obj.workers.find((ow) => String(ow.id) === String(w.id));
          if (found && parseAmount(found.amountToReceive) > 0) {
            const valInSum = convertToSum(parseAmount(found.amountToReceive), found.currencyToReceive);
            if (valInSum > convertToSum(amount, currency)) {
              amount = parseAmount(found.amountToReceive);
              currency = found.currencyToReceive;
            }
          }
        }
      }
    }

    return convertToSum(amount, currency);
  };

  const getWorkerTimeForSort = (w) => {
    if (w.createdAt) {
      const t = new Date(w.createdAt).getTime();
      if (!isNaN(t) && t > 0) return t;
    }
    const numId = Number(w.id);
    if (!isNaN(numId) && numId > 1000000000) return numId;
    return 0;
  };

  const handleExportCurrentPage = () => {
    setIsExportModalOpen(true);
  };

  const handleExecuteExport = async () => {
    try {
      setIsExporting(true);

      if (activeProjectId !== null || activeBranchId !== null) {
        if (!pageExporterRef.current) throw new Error("Selected report exporter is not ready.");
        await pageExporterRef.current();
        setIsExportModalOpen(false);
        return;
      }

      if (activeReportSection === "workers" && isReportSelectionActive) {
        const objectName = workerObjects.find((object) => object.id === activeWorkerObjectId)?.name;
        const reportTitle = objectName || t("barcha_ishchilar") || t("report_export_workers_title");
        await downloadReportExcel({
          fileName: `${reportTitle}_hisobot`,
          title: reportTitle,
          summary: getWorkerSummary(currentWorkers, activeWorkerObjectId !== null),
        });
        setIsExportModalOpen(false);
        return;
      }

      throw new Error("Select a report before exporting.");
    } catch (exportError) {
      console.error("Failed to export report to Excel:", exportError);
      window.alert(t("report_export_failed"));
    } finally {
      setIsExporting(false);
    }
  };

  const getTotalInMode = (sumValue, dollarValue) => {
    if (currencyDisplayMode === "sum") {
      return sumValue + dollarValue * dollarRate;
    }
    if (currencyDisplayMode === "dollar") {
      return dollarValue + (dollarRate > 0 ? sumValue / dollarRate : 0);
    }
    return null;
  };

  const formatModeAmount = (value, mode) =>
    `${value.toLocaleString()} ${mode === "sum" ? t("som") : "$"}`;

  const getInitialBalanceDisplay = () => {
    if (currencyDisplayMode === "combined") {
      return `${activeInitialBalance.dollar.toLocaleString()} $ / ${activeInitialBalance.sum.toLocaleString()} ${t("som")}`;
    }
    return formatModeAmount(getTotalInMode(activeInitialBalance.sum, activeInitialBalance.dollar), currencyDisplayMode);
  };

  const getTotalBalanceDisplay = () => {
    if (currencyDisplayMode === "combined") {
      return `${activeTotalBalance.dollar.toLocaleString()} $ / ${activeTotalBalance.sum.toLocaleString()} ${t("som")}`;
    }
    return formatModeAmount(getTotalInMode(activeTotalBalance.sum, activeTotalBalance.dollar), currencyDisplayMode);
  };

  const getContractAmountDisplay = () => {
    const contract = activeContractAmount || { sum: 0, dollar: 0 };
    if (currencyDisplayMode === "combined") {
      return `${(parseFloat(contract.dollar) || 0).toLocaleString()} $ / ${(parseFloat(contract.sum) || 0).toLocaleString()} ${t("som")}`;
    }
    return formatModeAmount(getTotalInMode(parseFloat(contract.sum) || 0, parseFloat(contract.dollar) || 0), currencyDisplayMode);
  };

  const getContractRemainingDisplay = () => {
    const contract = activeContractAmount || { sum: 0, dollar: 0 };
    const initial = activeInitialBalance || { sum: 0, dollar: 0 };
    const remainingSum = Math.max(0, (parseFloat(contract.sum) || 0) - (parseFloat(initial.sum) || 0));
    const remainingDollar = Math.max(0, (parseFloat(contract.dollar) || 0) - (parseFloat(initial.dollar) || 0));
    if (currencyDisplayMode === "combined") {
      return `${remainingDollar.toLocaleString()} $ / ${remainingSum.toLocaleString()} ${t("som")}`;
    }
    return formatModeAmount(getTotalInMode(remainingSum, remainingDollar), currencyDisplayMode);
  };

  const getBalanceTransactionEffect = (transaction) => {
    if (transaction.type === "update") {
      return { sum: 0, dollar: 0, all: 0 };
    }
    return {
      [transaction.currency]: (parseFloat(transaction.amount) || 0) * (transaction.type === "subtract" ? -1 : 1),
    };
  };

  const adjustBalanceForTransaction = (transaction, multiplier) => {
    if (transaction.type === "update") return;
    const effect = getBalanceTransactionEffect(transaction);
    updateScopedInitialBalance((prev) => ({
      ...prev,
      [transaction.currency]: (parseFloat(prev[transaction.currency]) || 0) + effect[transaction.currency] * multiplier,
    }));
    updateScopedTotalBalance((prev) => ({
      ...prev,
      [transaction.currency]: (parseFloat(prev[transaction.currency]) || 0) + effect[transaction.currency] * multiplier,
    }));
  };

  const getLastBalanceTransaction = () =>
    [...activeBalanceTransactions].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))[0];

  const formatBalanceTransaction = (transaction) => {
    if (!transaction) return "0";
    const amount = parseFloat(transaction.amount || 0);
    if (transaction.type === "update") {
      if (amount === 0) {
        if (transaction.currency === "all") return "0";
        return `0 ${transaction.currency === "sum" ? t("som") : "$"}`;
      }
      if (transaction.currency === "all") {
        if (currencyDisplayMode === "combined") {
          return `${amount.toLocaleString()} $ / ${amount.toLocaleString()} ${t("som")}`;
        }
        return formatModeAmount(getTotalInMode(amount, amount), currencyDisplayMode);
      }
      return `${amount.toLocaleString()} ${transaction.currency === "sum" ? t("som") : "$"}`;
    }
    const prefix = transaction.type === "subtract" ? "−" : "+";
    return `${prefix}${amount.toLocaleString()} ${transaction.currency === "sum" ? t("som") : "$"}`;
  };

  const getLastBalanceTransactionDisplay = () => {
    const lastTransaction = getLastBalanceTransaction();
    return lastTransaction ? formatBalanceTransaction(lastTransaction) : "0";
  };

  const getHighestSalaryDisplay = () => {
    if (currencyDisplayMode === "combined") {
      const sumHigh = statsWorkers
        .filter((w) => w.currencyToReceive === "sum")
        .sort(
          (a, b) =>
            (parseFloat(b.amountToReceive) || 0) -
            (parseFloat(a.amountToReceive) || 0),
        )[0];
      const dolHigh = statsWorkers
        .filter((w) => w.currencyToReceive === "dollar")
        .sort(
          (a, b) =>
            (parseFloat(b.amountToReceive) || 0) -
            (parseFloat(a.amountToReceive) || 0),
        )[0];

      const sumText = sumHigh
        ? `${sumHigh.workerName}: ${parseFloat(sumHigh.amountToReceive).toLocaleString()} ${t("som")}`
        : t("yo'q");
      const dolText = dolHigh
        ? `${dolHigh.workerName}: ${parseFloat(dolHigh.amountToReceive).toLocaleString()} $`
        : t("yo'q");

      return `${dolText} / ${sumText}`;
    }

    const converted = statsWorkers
      .map((w) => {
        const amount = parseAmount(w.amountToReceive);
        const value =
          currencyDisplayMode === "sum"
            ? convertToSum(amount, w.currencyToReceive)
            : convertToDollar(amount, w.currencyToReceive);
        return { workerName: w.workerName, value };
      })
      .sort((a, b) => b.value - a.value)[0];

    return converted
      ? `${converted.workerName}: ${formatModeAmount(converted.value, currencyDisplayMode)}`
      : t("yo'q");
  };

  const getTotalExpensesDisplay = () => {
    if (currencyDisplayMode === "combined") {
      const totalSum = statsWorkers
        .reduce((acc, curr) => {
          const currentCost =
            curr.currencyToReceive === "sum"
              ? parseAmount(curr.amountToReceive)
              : 0;
          const historyCost = (curr.history || []).reduce(
            (hAcc, hCurr) =>
              !hCurr.isCurrentPaymentRecord && hCurr.currency === "sum"
                ? hAcc + (parseAmount(hCurr.amount) || 0)
                : hAcc,
            0,
          );
          const lastMonthPaid =
            curr.currencyAlreadyReceived === "sum"
              ? parseAmount(curr.amountAlreadyReceived)
              : 0;
          return acc + currentCost + historyCost + lastMonthPaid;
        }, 0)
        .toLocaleString();

      const totalDollar = statsWorkers
        .reduce((acc, curr) => {
          const currentCost =
            curr.currencyToReceive === "dollar"
              ? parseAmount(curr.amountToReceive)
              : 0;
          const historyCost = (curr.history || []).reduce(
            (hAcc, hCurr) =>
              !hCurr.isCurrentPaymentRecord && hCurr.currency === "dollar"
                ? hAcc + (parseAmount(hCurr.amount) || 0)
                : hAcc,
            0,
          );
          const lastMonthPaid =
            curr.currencyAlreadyReceived === "dollar"
              ? parseAmount(curr.amountAlreadyReceived)
              : 0;
          return acc + currentCost + historyCost + lastMonthPaid;
        }, 0)
        .toLocaleString();

      return `${totalDollar} $ / ${totalSum} ${t("som")}`;
    }

    const total = statsWorkers.reduce((acc, curr) => {
      const currentCost = parseAmount(curr.amountToReceive);
      const historyCost = (curr.history || []).reduce((hAcc, hCurr) => {
        if (hCurr.isCurrentPaymentRecord) return hAcc;
        const amount = parseAmount(hCurr.amount);
        return hAcc +
          (currencyDisplayMode === "sum"
            ? convertToSum(amount, hCurr.currency)
            : convertToDollar(amount, hCurr.currency));
      }, 0);
      const lastMonthPaid = parseAmount(curr.amountAlreadyReceived);
      const convertedCurrent =
        currencyDisplayMode === "sum"
          ? convertToSum(currentCost, curr.currencyToReceive)
          : convertToDollar(currentCost, curr.currencyToReceive);
      const convertedPaid =
        currencyDisplayMode === "sum"
          ? convertToSum(lastMonthPaid, curr.currencyAlreadyReceived)
          : convertToDollar(lastMonthPaid, curr.currencyAlreadyReceived);
      return acc + convertedCurrent + historyCost + convertedPaid;
    }, 0);

    return formatModeAmount(total, currencyDisplayMode);
  };

  const getRemainingUnpaidDisplay = () => {
    const getWorkerCurrentUnpaid = (w, targetCurrency = null) => {
      if (w.isPaid) return 0;
      const rem = Math.max(0, parseAmount(w.amountToReceive) - parseAmount(w.givenThisMonthAmount));
      if (!targetCurrency) return rem;
      return w.currencyToReceive === targetCurrency ? rem : 0;
    };
    const getWorkerHistoryUnpaid = (w, targetCurrency = null) =>
      (w.history || []).reduce((hAcc, h) => {
        if (h.type !== "monthly_salary" || h.isPaid) return hAcc;
        const amt = parseAmount(h.amount);
        if (!targetCurrency) {
          return hAcc + (currencyDisplayMode === "sum"
            ? convertToSum(amt, h.currency)
            : convertToDollar(amt, h.currency));
        }
        return (h.currency || "dollar") === targetCurrency ? hAcc + amt : hAcc;
      }, 0);

    if (currencyDisplayMode === "combined") {
      const unpaidSum = statsWorkers
        .reduce((acc, curr) => acc + getWorkerCurrentUnpaid(curr, "sum") + getWorkerHistoryUnpaid(curr, "sum"), 0)
        .toLocaleString();
      const unpaidDollar = statsWorkers
        .reduce((acc, curr) => acc + getWorkerCurrentUnpaid(curr, "dollar") + getWorkerHistoryUnpaid(curr, "dollar"), 0)
        .toLocaleString();
      return `${unpaidDollar} $ / ${unpaidSum} ${t("som")}`;
    }

    const total = statsWorkers.reduce((acc, curr) => {
      const currentRem = getWorkerCurrentUnpaid(curr);
      const convertedCurrent =
        currencyDisplayMode === "sum"
          ? convertToSum(currentRem, curr.currencyToReceive)
          : convertToDollar(currentRem, curr.currencyToReceive);
      return acc + convertedCurrent + getWorkerHistoryUnpaid(curr);
    }, 0);

    return formatModeAmount(total, currencyDisplayMode);
  };

  const handleSaveGlobalEmail = async () => {
    const val = globalWorkerEmail.trim();
    if (!val) return;

    if (!validateEmail(val)) {
      setEmailError(true);
      return;
    }

    setEmailError(false);
    try {
      // 1. Save to the global lookup collection
      await setDoc(doc(db, "globalWorkerEmails", val.toLowerCase()), {
        bossEmail: username,
        ownerEmail: username,
        ownerUid: auth.currentUser.uid,
      });

      // 2. Ensure it's in the state and trigger cabinet sync
      setSavedGlobalWorkerEmail(val);
      setGlobalWorkerEmail(val);

      // Force immediate sync to cabinet for this field
      await saveBossCabinet(username, {
        globalWorkerEmail: val
      });

    } catch (err) {
      console.error(err);
    }
  };

  // --- RELIABLE SYNC & LOAD LOGIC ---
  useEffect(() => {
    const signedInEmail = auth.currentUser?.email?.toLowerCase();
    const sessionEmail = localStorage.getItem("userEmail")?.toLowerCase();
    if (!signedInEmail || sessionEmail !== signedInEmail) {
      navigate("/login", { replace: true });
      return;
    }
    if (initialDataLoadStartedRef.current) return;
    initialDataLoadStartedRef.current = true;

    const storedUsername = signedInEmail;
    localStorage.setItem("username", storedUsername);
    setUsername(storedUsername);

    // 1. Initial Load from Local
    if (!isAssistant) {
    const sw = localStorage.getItem(`workers_${storedUsername}`);
    if (sw) setWorkers(JSON.parse(sw));
    const sb = localStorage.getItem(`totalBalance_${storedUsername}`);
    if (sb) setTotalBalance(JSON.parse(sb));
    const sib = localStorage.getItem(`initialBalance_${storedUsername}`);
    if (sib) setInitialBalance(JSON.parse(sib));
    const sca = localStorage.getItem(`contractAmount_${storedUsername}`);
    if (sca) setContractAmount(JSON.parse(sca));
    const scs = localStorage.getItem(`contracts_${storedUsername}`);
    if (scs) setContracts(JSON.parse(scs));
    const sbt = localStorage.getItem(`balanceTransactions_${storedUsername}`);
    if (sbt) setBalanceTransactions(JSON.parse(sbt));
    const sdbt = localStorage.getItem(`deletedBalanceTransactions_${storedUsername}`);
    if (sdbt) setDeletedBalanceTransactions(JSON.parse(sdbt));
    const sp = localStorage.getItem(`projects_${storedUsername}`);
    if (sp) setProjectFiles(JSON.parse(sp));
    const sob = localStorage.getItem(`officeBranches_${storedUsername}`);
    if (sob) setOfficeBranches(JSON.parse(sob));
    const swo = localStorage.getItem(`workerObjects_${storedUsername}`);
    if (swo) {
      try {
        const parsed = JSON.parse(swo);
        const localWorkers = sw ? JSON.parse(sw) : [];
        setWorkerObjects(normalizeWorkerObjects(parsed, localWorkers, {
          totalBalance: sb ? JSON.parse(sb) : { sum: 0, dollar: 0 },
          initialBalance: sib ? JSON.parse(sib) : { sum: 0, dollar: 0 },
          contractAmount: sca ? JSON.parse(sca) : { sum: 0, dollar: 0 },
          balanceTransactions: sbt ? JSON.parse(sbt) : [],
          deletedBalanceTransactions: sdbt ? JSON.parse(sdbt) : [],
        }));
      } catch (_) {}
    }
    const sge = localStorage.getItem(`globalEmail_${storedUsername}`);
if (sge) { setGlobalWorkerEmail(sge); setSavedGlobalWorkerEmail(sge); }
const scdm = localStorage.getItem(`currencyDisplayMode_${storedUsername}`);
if (scdm) setCurrencyDisplayMode(scdm);
const sdr = localStorage.getItem(`dollarRate_${storedUsername}`);
if (sdr) setDollarRate(JSON.parse(sdr));
const saf = localStorage.getItem(`activeFilter_${storedUsername}`);
if (saf && ["all", "oldest", "high"].includes(saf)) setActiveFilter(saf);
    }

    // 3. Fetch from Cloud
    const loadCloud = async () => {
      try {
        console.log("Fetching from cloud for:", storedUsername);
        if (isAssistant) {
          const snapshots = await Promise.all(
            assistantSections.map((section) =>
              getBossSectionSnapshot(assistantBossEmail, section),
            ),
          );
          assistantSections.forEach((section, index) => {
            const data = snapshots[index];
            if (!data) return;
            if (section === "workers") {
              if (Array.isArray(data.workers)) setWorkers(data.workers);
              if (data.totalBalance) setTotalBalance(data.totalBalance);
              if (data.initialBalance) setInitialBalance(data.initialBalance);
              if (data.contractAmount) setContractAmount(data.contractAmount);
              if (Array.isArray(data.contracts)) setContracts(data.contracts);
              if (Array.isArray(data.balanceTransactions)) setBalanceTransactions(data.balanceTransactions);
              if (Array.isArray(data.deletedBalanceTransactions)) setDeletedBalanceTransactions(data.deletedBalanceTransactions);
              if (Array.isArray(data.workerObjects)) setWorkerObjects(normalizeWorkerObjects(
                data.workerObjects,
                data.workers || [],
                {
                  totalBalance: data.totalBalance,
                  initialBalance: data.initialBalance,
                  contractAmount: data.contractAmount,
                  balanceTransactions: data.balanceTransactions,
                  deletedBalanceTransactions: data.deletedBalanceTransactions,
                },
              ));
            } else if (section === "office" && Array.isArray(data.officeBranches)) {
              setOfficeBranches(data.officeBranches);
            } else if (section === "construction" && Array.isArray(data.projectFiles)) {
              setProjectFiles(data.projectFiles);
            }
          });
          return;
        }
        const snap = await getDoc(doc(db, "cabinets", storedUsername));
        if (snap.exists()) {
          const d = snap.data();
          if (d.workers?.length) setWorkers(d.workers);
          if (d.totalBalance) setTotalBalance(d.totalBalance);
          if (d.initialBalance) setInitialBalance(d.initialBalance);
          if (d.contractAmount) setContractAmount(d.contractAmount);
          if (Array.isArray(d.contracts)) setContracts(d.contracts);
          if (Array.isArray(d.balanceTransactions)) setBalanceTransactions(d.balanceTransactions);
          if (Array.isArray(d.deletedBalanceTransactions)) setDeletedBalanceTransactions(d.deletedBalanceTransactions);
          if (d.projectFiles?.length) setProjectFiles(d.projectFiles);
          if (d.globalWorkerEmail) { 
            setGlobalWorkerEmail(d.globalWorkerEmail); 
            setSavedGlobalWorkerEmail(d.globalWorkerEmail); 
          }
          if (d.officeBranches?.length) setOfficeBranches(d.officeBranches);
          if (d.workerObjects?.length) setWorkerObjects(normalizeWorkerObjects(
            d.workerObjects,
            d.workers || [],
            {
              totalBalance: d.totalBalance,
              initialBalance: d.initialBalance,
              contractAmount: d.contractAmount,
              balanceTransactions: d.balanceTransactions,
              deletedBalanceTransactions: d.deletedBalanceTransactions,
            },
          ));
          if (["combined", "sum", "dollar"].includes(d.currencyDisplayMode)) {
            setCurrencyDisplayMode(d.currencyDisplayMode);
          }
          if (Number.isFinite(Number(d.dollarRate)) && Number(d.dollarRate) > 0) {
            setDollarRate(Number(d.dollarRate));
          }
          if (["all", "oldest", "high"].includes(d.activeFilter)) {
            setActiveFilter(d.activeFilter);
          }
        }
      } catch (e) { 
        console.error("Cloud load failed/offline:", e); 
      } finally {
        console.log("Data load sequence completed.");
        setCloudLoadComplete(true);
      }
    };
    
    loadCloud();
  }, [navigate, isAssistant, assistantBossEmail, assistantSections]);

  // Legacy workerObjects migration now handled on initial load

  // 1. Local Save Effect (Immediate)
  useEffect(() => {
    if (!username || !cloudLoadComplete || isAssistant) return;
    localStorage.setItem(`workers_${username}`, JSON.stringify(workers));
    localStorage.setItem(`totalBalance_${username}`, JSON.stringify(totalBalance));
    localStorage.setItem(`initialBalance_${username}`, JSON.stringify(initialBalance));
    localStorage.setItem(`contractAmount_${username}`, JSON.stringify(contractAmount));
    localStorage.setItem(`contracts_${username}`, JSON.stringify(contracts));
    localStorage.setItem(`balanceTransactions_${username}`, JSON.stringify(balanceTransactions));
    localStorage.setItem(`deletedBalanceTransactions_${username}`, JSON.stringify(deletedBalanceTransactions));
    localStorage.setItem(`projects_${username}`, JSON.stringify(projectFiles));
    localStorage.setItem(`officeBranches_${username}`, JSON.stringify(officeBranches));
    localStorage.setItem(`workerObjects_${username}`, JSON.stringify(workerObjects));
    localStorage.setItem(`globalEmail_${username}`, globalWorkerEmail);
    localStorage.setItem(`currencyDisplayMode_${username}`, currencyDisplayMode);
    localStorage.setItem(`dollarRate_${username}`, JSON.stringify(dollarRate));
    localStorage.setItem(`activeFilter_${username}`, activeFilter);
  }, [workers, totalBalance, initialBalance, contractAmount, contracts, balanceTransactions, deletedBalanceTransactions, projectFiles, officeBranches, workerObjects, username, globalWorkerEmail, currencyDisplayMode, dollarRate, activeFilter, cloudLoadComplete, isAssistant]);

  // 2. Cloud Save Effect (Synced & Debounced)
  useEffect(() => {
    if (!username || !cloudLoadComplete || isAssistant) return;
    
    // Skip saving immediately upon initial cloud load
    if (isInitialCloudLoadRef.current) {
      isInitialCloudLoadRef.current = false;
      return;
    }

    const cloudPayload = {
    workers,
    totalBalance,
    initialBalance,
    contractAmount,
    contracts,
    balanceTransactions,
    deletedBalanceTransactions,
    projectFiles,
    globalWorkerEmail,
    officeBranches,
    workerObjects,
    currencyDisplayMode,
    dollarRate,
    activeFilter,
    username,
    };
    const cloudPayloadSignature = JSON.stringify(cloudPayload);
    if (lastCloudPayloadRef.current === cloudPayloadSignature) return;

    const timer = setTimeout(async () => {
    if (lastCloudPayloadRef.current === cloudPayloadSignature) return;
    lastCloudPayloadRef.current = cloudPayloadSignature;
    try {
      console.log("Debounced syncing to cloud...");
      await saveBossCabinet(username, {
        workers,
        totalBalance,
        initialBalance,
        contractAmount,
        contracts,
        balanceTransactions,
        deletedBalanceTransactions,
        projectFiles,
        globalWorkerEmail,
        officeBranches,
        workerObjects,
        currencyDisplayMode,
        dollarRate,
        activeFilter,
      });

      const sectionPayloads = [
        ["workers", {
          workers,
          workerObjects,
          totalBalance,
          initialBalance,
          contractAmount,
          contracts,
          balanceTransactions,
          deletedBalanceTransactions,
        }],
        ["office", { officeBranches }],
        ["construction", { projectFiles }],
      ].map(([section, data]) => ({
        section,
        data,
        signature: JSON.stringify(data),
      }));
      const changedSections = sectionPayloads.filter(
        ({ section, signature }) =>
          lastCloudSectionPayloadsRef.current[section] !== signature,
      );
      await Promise.all(
        changedSections.map(({ section, data }) =>
          saveBossSectionSnapshot(username, section, data),
        ),
      );
      changedSections.forEach(({ section, signature }) => {
        lastCloudSectionPayloadsRef.current[section] = signature;
      });
      console.log("Cloud sync successful");
    } catch (e) {
      if (lastCloudPayloadRef.current === cloudPayloadSignature) {
        lastCloudPayloadRef.current = null;
      }
      console.error("Cloud save failed", e);
    }
    }, 2500);

    return () => clearTimeout(timer);
  }, [workers, totalBalance, initialBalance, contractAmount, contracts, balanceTransactions, deletedBalanceTransactions, projectFiles, officeBranches, workerObjects, username, globalWorkerEmail, currencyDisplayMode, dollarRate, activeFilter, cloudLoadComplete, isAssistant]);

  // --- END SYNC LOGIC ---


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

  const handleLogoutCancel = () => {
    setLogoutDialog(false);
  };

  const handleAddWorkerClick = () => {
    handleAddWorkerModalClose(); // Reset all states
    setIncludeInAllWorkers(true);
    setAddWorkerModal(true);
  };

  const handleAddWorkerModalClose = () => {
    setAddWorkerModal(false);
    setEditMode(false);
    setEditingWorkerId(null);
    setWorkerName("");
    setWorkerCode("");
    setAmountToReceive("");
    setDateToGive("");
    setAmountAlreadyReceived("");
    setDateAlreadyReceived("");
    setCurrencyToReceive("dollar");
    setCurrencyAlreadyReceived("dollar");
    setIncludeInAllWorkers(false);
    setSelectedContractId("");
    setGivenThisMonthAmount("");
    setGivenThisMonthPercent("");
    setCurrentWork("");
    setWorkPercent("");
    setIsOtherWork(false);
    setIsOtherWorkPercent(false);
    setCustomWork("");
    setCustomWorkPercent("");
    setPrevWork("");
    setPrevWorkPercent("");
    setIsOtherPrevWork(false);
    setIsOtherPrevWorkPercent(false);
    setCustomPrevWork("");
    setCustomPrevWorkPercent("");
  };

  const handleBalansModalClose = () => {
    setBalansQoshish(false);
    setBalanceAmount("");
    setBalanceCurrency("dollar");
    setBalanceMode("add");
    setContractNameInput("");
    setEditingContractId(null);
    setEditingContractObjectId(null);
  };

  const finalizePendingWorkerDelete = (pending) => {
    if (!pending?.workerId || !username || isAssistant) return;
    deleteWorkerRelatedData(username, pending.workerId, {
      workerCode: pending.workerCode,
    }).catch((error) => {
      console.warn("Deferred worker cleanup failed (non-critical):", error);
    });
  };

  const setUndoEntries = (entries) => {
    undoHistoryRef.current = entries;
    setUndoHistory(entries);
  };

  const saveForUndo = (extra = {}, label = t("undo_change_label") || "Change") => {
    const snapshot = {
      workers: JSON.parse(JSON.stringify(currentWorkers)),
      allWorkers: JSON.parse(JSON.stringify(workers)),
      allWorkerObjects: JSON.parse(JSON.stringify(workerObjects)),
      workerObjectId: activeWorkerObjectId,
      totalBalance: { ...(activeWorkerObjectId === null ? totalBalance : activeTotalBalance) },
      initialBalance: { ...(activeWorkerObjectId === null ? initialBalance : activeInitialBalance) },
      contractAmount: { ...(activeWorkerObjectId === null ? contractAmount : activeContractAmount) },
      contracts: JSON.parse(
        JSON.stringify(activeWorkerObject ? (activeWorkerObject.contracts || []) : contracts),
      ),
      balanceTransactions: JSON.parse(JSON.stringify(
        activeWorkerObjectId === null ? balanceTransactions : activeBalanceTransactions,
      )),
      deletedBalanceTransactions: JSON.parse(JSON.stringify(
        activeWorkerObjectId === null ? deletedBalanceTransactions : activeDeletedBalanceTransactions,
      )),
      ...extra,
    };
    const entry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      label,
      scopeName: activeWorkerObject?.name || t("undo_scope_all") || "All workers",
      createdAt: new Date().toISOString(),
      snapshot,
    };
    const nextEntries = [...undoHistoryRef.current, entry];
    while (nextEntries.length > 30) {
      const [expiredEntry] = nextEntries.splice(0, 1);
      if (expiredEntry.snapshot.pendingPermanentWorkerDelete) {
        finalizePendingWorkerDelete(expiredEntry.snapshot.pendingPermanentWorkerDelete);
      }
    }
    setUndoEntries(nextEntries);
    setUndoState(snapshot);
    setIsUndoToastDismissed(false);
    setSelectedUndoHistoryIds([entry.id]);
  };

  const handleUndoClick = () => {
    const latestEntry = undoHistoryRef.current[undoHistoryRef.current.length - 1];
    if (!latestEntry) return;
    setSelectedUndoHistoryIds([latestEntry.id]);
    setIsFilterModalOpen(false);
    setIsUndoHistoryModalOpen(true);
  };

  const handleUndoRangeChange = (entryId, checked) => {
    const entries = undoHistoryRef.current;
    const entryIndex = entries.findIndex((entry) => entry.id === entryId);
    if (entryIndex < 0) return;
    const selectedEntries = checked
      ? entries.slice(entryIndex)
      : entries.slice(entryIndex + 1);
    setSelectedUndoHistoryIds(selectedEntries.map((entry) => entry.id));
  };

  const requestPerformUndo = () => {
    const entries = undoHistoryRef.current;
    const selectedIndex = entries.findIndex((entry) => selectedUndoHistoryIds.includes(entry.id));
    if (selectedIndex < 0) return;
    const selectionIsContiguous = entries
      .slice(selectedIndex)
      .every((entry) => selectedUndoHistoryIds.includes(entry.id));
    if (!selectionIsContiguous) return;
    setIsUndoHistoryModalOpen(false);
    setShowPerformUndoConfirm(true);
  };

  const confirmPerformUndo = () => {
    const entries = undoHistoryRef.current;
    const selectedIndex = entries.findIndex((entry) => selectedUndoHistoryIds.includes(entry.id));
    if (selectedIndex < 0) return;
    const snapshot = entries[selectedIndex].snapshot;
    setWorkers(snapshot.allWorkers || snapshot.workers);
    if (snapshot.allWorkerObjects) setWorkerObjects(snapshot.allWorkerObjects);
    if (snapshot.workerObjectId === null) {
      setTotalBalance(snapshot.totalBalance);
      setInitialBalance(snapshot.initialBalance);
      if (snapshot.contractAmount) setContractAmount(snapshot.contractAmount);
      if (snapshot.contracts) setContracts(snapshot.contracts);
      setBalanceTransactions(snapshot.balanceTransactions || []);
      setDeletedBalanceTransactions(snapshot.deletedBalanceTransactions || []);
    }
    const remainingEntries = entries.slice(0, selectedIndex);
    setUndoEntries(remainingEntries);
    setUndoState(remainingEntries.length ? remainingEntries[remainingEntries.length - 1].snapshot : null);
    setIsUndoToastDismissed(remainingEntries.length === 0);
    setSelectedUndoHistoryIds(
      remainingEntries.length ? [remainingEntries[remainingEntries.length - 1].id] : [],
    );
    setIsUndoHistoryModalOpen(false);
    setShowPerformUndoConfirm(false);
  };

  const handleDismissUndoClick = () => {
    setShowUndoConfirm(true);
  };

  const handleDismissUndoToast = () => {
    setIsUndoToastDismissed(true);
  };

  const confirmDismissUndo = () => {
    undoHistoryRef.current.forEach((entry) => {
      if (entry.snapshot.pendingPermanentWorkerDelete) {
        finalizePendingWorkerDelete(entry.snapshot.pendingPermanentWorkerDelete);
      }
    });
    setUndoEntries([]);
    setUndoState(null);
    setIsUndoToastDismissed(true);
    setSelectedUndoHistoryIds([]);
    setShowUndoConfirm(false);
  };

  const formatCalcNumber = (num) => {
    if (!Number.isFinite(num)) return "";
    const rounded = Math.round(num * 100) / 100;
    return String(rounded);
  };

  const standardPercentOptions = [
    "5%", "10%", "15%", "20%", "25%", "30%", "35%", "40%", "45%", "50%",
    "55%", "60%", "65%", "70%", "75%", "80%", "85%", "90%", "95%", "100%",
  ];

  const getContractAmountInCurrency = (contract, targetCurrency) => {
    if (!contract) return 0;
    const amt = parseFloat(contract.amount) || 0;
    if (amt <= 0) return 0;
    const contractCur = contract.currency || "dollar";
    if (contractCur === targetCurrency) return amt;
    if (targetCurrency === "sum") return amt * (dollarRate || 12000);
    return dollarRate > 0 ? amt / dollarRate : 0;
  };

  const applyCalculatedWorkPercent = (pctNum) => {
    if (!Number.isFinite(pctNum) || pctNum <= 0) {
      setWorkPercent("");
      setIsOtherWorkPercent(false);
      setCustomWorkPercent("");
      return;
    }
    const rounded = Math.round(pctNum * 100) / 100;
    const formatted = `${rounded}%`;
    if (standardPercentOptions.includes(formatted)) {
      setWorkPercent(formatted);
      setIsOtherWorkPercent(false);
      setCustomWorkPercent("");
    } else {
      setWorkPercent("Boshqasi");
      setIsOtherWorkPercent(true);
      setCustomWorkPercent(String(rounded));
    }
  };

  const getNumericWorkPercent = (selVal, otherFlag, customVal) => {
    const raw = otherFlag ? customVal : selVal;
    return parseFloat(String(raw || "").replace("%", "").trim()) || 0;
  };

  const syncGivenPercentFromAmount = (givenAmtStr, totalDueStr) => {
    const totalDue = parseFloat(totalDueStr) || 0;
    const givenAmt = parseFloat(givenAmtStr) || 0;
    if (totalDue > 0 && givenAmt > 0) {
      setGivenThisMonthPercent(formatCalcNumber((givenAmt / totalDue) * 100));
    } else if (!givenAmtStr) {
      setGivenThisMonthPercent("");
    }
  };

  const handleContractSelectionChange = (nextContractId) => {
    setSelectedContractId(nextContractId);
    const contract = activeContracts.find((c) => String(c.id) === String(nextContractId));
    if (!contract) return;

    const currentAmt = parseFloat(amountToReceive) || 0;
    const currentPct = getNumericWorkPercent(workPercent, isOtherWorkPercent, customWorkPercent);

    if (currentAmt > 0) {
      const contractInCurr = getContractAmountInCurrency(contract, currencyToReceive);
      if (contractInCurr > 0) {
        applyCalculatedWorkPercent((currentAmt / contractInCurr) * 100);
      }
    } else if (currentPct > 0) {
      const targetCurr = contract.currency || "dollar";
      setCurrencyToReceive(targetCurr);
      const computedAmt = ((parseFloat(contract.amount) || 0) * currentPct) / 100;
      const amtStr = normalizeAmountString(formatCalcNumber(computedAmt));
      setAmountToReceive(amtStr);
      syncGivenPercentFromAmount(givenThisMonthAmount, amtStr);
    } else {
      setCurrencyToReceive(contract.currency || "dollar");
    }
  };

  const handleAmountToReceiveInput = (rawValue) => {
    const normalized = normalizeAmountString(rawValue);
    setAmountToReceive(normalized);

    const contract = activeContracts.find((c) => String(c.id) === String(selectedContractId));
    if (contract) {
      const contractInCurr = getContractAmountInCurrency(contract, currencyToReceive);
      const amt = parseFloat(normalized) || 0;
      if (contractInCurr > 0 && amt > 0) {
        applyCalculatedWorkPercent((amt / contractInCurr) * 100);
      } else if (!normalized) {
        setWorkPercent("");
        setIsOtherWorkPercent(false);
        setCustomWorkPercent("");
      }
    }

    const totalDue = parseFloat(normalized) || 0;
    const givenAmt = parseFloat(givenThisMonthAmount) || 0;
    if (totalDue > 0 && givenAmt > 0) {
      setGivenThisMonthPercent(formatCalcNumber((givenAmt / totalDue) * 100));
    } else if (totalDue > 0 && parseFloat(givenThisMonthPercent) > 0) {
      const computedGiven = (totalDue * parseFloat(givenThisMonthPercent)) / 100;
      setGivenThisMonthAmount(normalizeAmountString(formatCalcNumber(computedGiven)));
    }
  };

  const handleCurrencyToReceiveSelect = (nextCurrency) => {
    setCurrencyToReceive(nextCurrency);
    const contract = activeContracts.find((c) => String(c.id) === String(selectedContractId));
    const currentAmt = parseFloat(amountToReceive) || 0;
    if (contract && currentAmt > 0) {
      const contractInCurr = getContractAmountInCurrency(contract, nextCurrency);
      if (contractInCurr > 0) {
        applyCalculatedWorkPercent((currentAmt / contractInCurr) * 100);
      }
    }
  };

  const handleWorkPercentSelect = (val) => {
    setWorkPercent(val);
    const other = val === "Boshqasi";
    setIsOtherWorkPercent(other);
    if (!other) {
      const contract = activeContracts.find((c) => String(c.id) === String(selectedContractId));
      if (contract) {
        const pct = parseFloat(String(val).replace("%", "")) || 0;
        const contractInCurr = getContractAmountInCurrency(contract, currencyToReceive);
        if (pct > 0 && contractInCurr > 0) {
          const computedAmt = (contractInCurr * pct) / 100;
          const amtStr = normalizeAmountString(formatCalcNumber(computedAmt));
          setAmountToReceive(amtStr);
          syncGivenPercentFromAmount(givenThisMonthAmount, amtStr);
        } else if (!val) {
          setAmountToReceive("");
        }
      }
    }
  };

  const handleCustomWorkPercentInput = (val) => {
    setCustomWorkPercent(val);
    const contract = activeContracts.find((c) => String(c.id) === String(selectedContractId));
    if (contract) {
      const pct = parseFloat(String(val).replace("%", "")) || 0;
      const contractInCurr = getContractAmountInCurrency(contract, currencyToReceive);
      if (pct > 0 && contractInCurr > 0) {
        const computedAmt = (contractInCurr * pct) / 100;
        const amtStr = normalizeAmountString(formatCalcNumber(computedAmt));
        setAmountToReceive(amtStr);
        syncGivenPercentFromAmount(givenThisMonthAmount, amtStr);
      } else if (val === "") {
        setAmountToReceive("");
      }
    }
  };

  const handleGivenThisMonthAmountInput = (rawValue) => {
    const normalized = normalizeAmountString(rawValue);
    setGivenThisMonthAmount(normalized);
    syncGivenPercentFromAmount(normalized, amountToReceive);
  };

  const handleGivenThisMonthPercentInput = (rawValue) => {
    setGivenThisMonthPercent(rawValue);
    const pct = parseFloat(String(rawValue).replace("%", "")) || 0;
    const totalDue = parseFloat(amountToReceive) || 0;
    if (rawValue === "" || pct <= 0) {
      setGivenThisMonthAmount("");
      return;
    }
    if (totalDue > 0) {
      const computedAmt = (totalDue * pct) / 100;
      setGivenThisMonthAmount(normalizeAmountString(formatCalcNumber(computedAmt)));
    }
  };

  const handleWorkerNameChange = (e) => {
    const value = e.target.value;
    // Capitalize first letter
    const capitalizedValue = value.charAt(0).toUpperCase() + value.slice(1);
    setWorkerName(capitalizedValue);
  };

  const handleAddWorker = async () => {
    if (!isFormValid) return;

    const normalizedAmountToReceive = normalizeAmountString(amountToReceive);
    const normalizedAmountAlreadyReceived = normalizeAmountString(amountAlreadyReceived);

    const finalWork = isOtherWork ? customWork : currentWork;
    const finalPercent = isOtherWorkPercent
      ? (customWorkPercent && !customWorkPercent.includes('%') ? `${customWorkPercent}%` : customWorkPercent)
      : workPercent;

    const finalPrevWork = isOtherPrevWork ? customPrevWork : prevWork;
    const finalPrevPercent = isOtherPrevWorkPercent
      ? (customPrevWorkPercent && !customPrevWorkPercent.includes('%') ? `${customPrevWorkPercent}%` : customPrevWorkPercent)
      : prevWorkPercent;

    const currentWorker = editMode
      ? currentWorkers.find((worker) => worker.id === editingWorkerId)
      : null;
    const workerIdForCode = editMode ? editingWorkerId : Date.now();
    const trimmedWorkerCode = workerCode.trim();
    if (!isAssistant && activeWorkerObjectId === null && trimmedWorkerCode) {
      const duplicateWorker = currentWorkers.find(
        (worker) =>
          String(worker.id) !== String(workerIdForCode) &&
          worker.workerCode?.trim() === trimmedWorkerCode,
      );
      if (duplicateWorker) {
        window.alert("Bu kod boshqa ishchiga berilgan. Boshqa kod kiriting.");
        return;
      }

      try {
        const codeRef = doc(
          db,
          "inviteCodes",
          getWorkerInviteCodeId(username, trimmedWorkerCode),
        );
        await setDoc(codeRef, {
          bossEmail: username.toLowerCase(),
          workerId: workerIdForCode,
          inviteCode: trimmedWorkerCode,
          ownerEmail: username.toLowerCase(),
          ownerUid: auth.currentUser.uid,
        });
      } catch (error) {
        console.error("Could not reserve unique worker code:", error);
        window.alert("Bu kod band yoki uni tekshirib bo'lmadi. Boshqa kod kiriting.");
        return;
      }
    }
    const normalizedGiven = normalizeAmountString(givenThisMonthAmount);
    const givenNum = parseFloat(normalizedGiven) || 0;
    const dueNum = parseFloat(normalizedAmountToReceive) || 0;
    const finalGivenPercent = givenThisMonthPercent
      ? (String(givenThisMonthPercent).includes("%")
          ? String(givenThisMonthPercent)
          : `${givenThisMonthPercent}%`)
      : dueNum > 0 && givenNum > 0
        ? `${formatCalcNumber((givenNum / dueNum) * 100)}%`
        : "";
    const selectedContractObj = activeContracts.find(
      (c) => String(c.id) === String(selectedContractId),
    );
    const finalContractName = selectedContractObj?.name || "";

    if (editMode && currentWorker?.assistantRecordId) {
      if (isAssistant && currentWorker.createdByEmail !== username) return;
      const currentWorkerData = { ...currentWorker };
      delete currentWorkerData.assistantRecordId;
      delete currentWorkerData.createdByEmail;
      const assistantWorker = {
        ...currentWorkerData,
        id: currentWorker?.id || Date.now(),
        workerName,
        ...(activeWorkerObjectId !== null && {
          amountToReceive: normalizedAmountToReceive,
          currencyToReceive,
          dateToGive,
          amountAlreadyReceived: normalizedAmountAlreadyReceived,
          currencyAlreadyReceived,
          dateAlreadyReceived,
          currentWork: finalWork,
          currentWorkEntryId: getNextCurrentWorkEntryId(
            currentWorker,
            currentWorker.id,
            activeWorkerObjectId,
            finalWork,
          ),
          workPercent: finalPercent,
          prevWork: finalPrevWork,
          prevWorkPercent: finalPrevPercent,
          givenThisMonthAmount: normalizedGiven,
          givenThisMonthPercent: finalGivenPercent,
          contractId: selectedContractId,
          contractName: finalContractName,
          includeInAllWorkers,
        }),
        createdAt: currentWorker?.createdAt || new Date().toISOString(),
        isPaid: currentWorker?.isPaid || false,
        history: currentWorker?.history || [],
        workerCode: activeWorkerObjectId === null ? workerCode.trim() : "",
      };
      try {
        await updateAssistantRecord(currentWorker.assistantRecordId, "worker", assistantWorker);
        handleAddWorkerModalClose();
      } catch (error) {
        console.error("Failed to update assistant worker record:", error);
        window.alert(t("assistant_action_failed"));
      }
      return;
    }
    if (isAssistant) {
      const assistantWorkerId = Date.now();
      const assistantWorker = {
        id: assistantWorkerId,
        workerName,
        amountToReceive: normalizedAmountToReceive,
        currencyToReceive,
        dateToGive,
        amountAlreadyReceived: normalizedAmountAlreadyReceived,
        currencyAlreadyReceived,
        dateAlreadyReceived,
        currentWork: finalWork,
        currentWorkEntryId:
          activeWorkerObjectId !== null && finalWork
            ? createCurrentWorkEntryId(assistantWorkerId, activeWorkerObjectId)
            : "",
        workPercent: finalPercent,
        prevWork: finalPrevWork,
        prevWorkPercent: finalPrevPercent,
        givenThisMonthAmount: activeWorkerObjectId !== null ? normalizedGiven : "",
        givenThisMonthPercent: activeWorkerObjectId !== null ? finalGivenPercent : "",
        contractId: activeWorkerObjectId !== null ? selectedContractId : "",
        contractName: activeWorkerObjectId !== null ? finalContractName : "",
        includeInAllWorkers: activeWorkerObjectId !== null ? includeInAllWorkers : false,
        createdAt: new Date().toISOString(),
        isPaid: false,
        history: [],
        workerCode: "",
      };
      try {
        await createAssistantRecord(
          assistantBossEmail,
          "workers",
          workerContextId,
          "worker",
          assistantWorker,
        );
        handleAddWorkerModalClose();
      } catch (error) {
        console.error("Failed to save assistant worker record:", error);
        window.alert(t("assistant_action_failed"));
      }
      return;
    }

    if (editMode) {
      saveForUndo({}, `${t("ishchini_tahrirlash") || "Edit worker"}: ${currentWorker?.workerName || workerName}`);
      if (activeWorkerObjectId !== null && currentWorker && !currentWorker.isPaid) {
        const oldGiven = parseFloat(currentWorker.givenThisMonthAmount) || 0;
        const oldCurr = currentWorker.currencyToReceive || "dollar";
        if (oldCurr === currencyToReceive) {
          if (givenNum !== oldGiven) {
            updateScopedTotalBalance((prev) => ({
              ...prev,
              [currencyToReceive]: (prev[currencyToReceive] || 0) - (givenNum - oldGiven),
            }));
          }
        } else if (oldGiven > 0 || givenNum > 0) {
          updateScopedTotalBalance((prev) => ({
            ...prev,
            [oldCurr]: (prev[oldCurr] || 0) + oldGiven,
            [currencyToReceive]: (prev[currencyToReceive] || 0) - givenNum,
          }));
        }
      }
      const updatedFields = {
        workerName,
        ...(activeWorkerObjectId !== null && {
          amountToReceive: normalizedAmountToReceive,
          currencyToReceive,
          dateToGive,
          amountAlreadyReceived: normalizedAmountAlreadyReceived,
          currencyAlreadyReceived,
          dateAlreadyReceived,
          currentWork: finalWork,
          currentWorkEntryId: getNextCurrentWorkEntryId(
            currentWorker,
            editingWorkerId,
            activeWorkerObjectId,
            finalWork,
          ),
          workPercent: finalPercent,
          prevWork: finalPrevWork,
          prevWorkPercent: finalPrevPercent,
          givenThisMonthAmount: normalizedGiven,
          givenThisMonthPercent: finalGivenPercent,
          contractId: selectedContractId,
          contractName: finalContractName,
          includeInAllWorkers,
        }),
        workerCode: trimmedWorkerCode
      };
      updateCurrentWorkers(
        currentWorkers.map((w) =>
          w.id === editingWorkerId
            ? {
              ...w,
              ...updatedFields,
            }
            : w,
        ),
      );
      if (activeWorkerObjectId !== null) {
        const editedWorker = currentWorkers.find((w) => w.id === editingWorkerId);
        if (includeInAllWorkers) {
          const allWorkersEntry = {
            ...(editedWorker || {}),
            ...updatedFields,
            id: editingWorkerId,
            createdAt: editedWorker?.createdAt || new Date().toISOString(),
            isPaid: editedWorker?.isPaid || false,
            history: editedWorker?.history || [],
            sourceObjectId: activeWorkerObjectId,
          };
          setWorkers((prev) => {
            const exists = prev.some((w) => String(w.id) === String(editingWorkerId));
            return exists
              ? prev.map((w) => (String(w.id) === String(editingWorkerId) ? { ...w, ...allWorkersEntry } : w))
              : [allWorkersEntry, ...prev];
          });
        } else {
          setWorkers((prev) =>
            prev.filter(
              (w) => !(String(w.id) === String(editingWorkerId) && w.sourceObjectId === activeWorkerObjectId),
            ),
          );
        }
      }
    } else {
      saveForUndo({}, `${t("ishchi_qoshish") || "Add worker"}: ${workerName}`);
      if (activeWorkerObjectId !== null && givenNum > 0) {
        updateScopedTotalBalance((prev) => ({
          ...prev,
          [currencyToReceive]: (prev[currencyToReceive] || 0) - givenNum,
        }));
      }
      const newWorkerId = workerIdForCode;
      const newWorker = {
        id: newWorkerId,
        workerName,
        amountToReceive: normalizedAmountToReceive,
        currencyToReceive,
        dateToGive,
        amountAlreadyReceived: normalizedAmountAlreadyReceived,
        currencyAlreadyReceived,
        dateAlreadyReceived,
        currentWork: finalWork,
        currentWorkEntryId:
          activeWorkerObjectId !== null && finalWork
            ? createCurrentWorkEntryId(newWorkerId, activeWorkerObjectId)
            : "",
        workPercent: finalPercent,
        prevWork: finalPrevWork,
        prevWorkPercent: finalPrevPercent,
        ...(activeWorkerObjectId !== null && {
          givenThisMonthAmount: normalizedGiven,
          givenThisMonthPercent: finalGivenPercent,
          contractId: selectedContractId,
          contractName: finalContractName,
          includeInAllWorkers,
        }),
        createdAt: new Date().toISOString(),
        isPaid: false,
        history: [],
        workerCode: trimmedWorkerCode
      };
      updateCurrentWorkers([newWorker, ...currentWorkers]);
      if (activeWorkerObjectId !== null && includeInAllWorkers) {
        setWorkers((prev) => [{ ...newWorker, sourceObjectId: activeWorkerObjectId }, ...prev]);
      }
    }
    handleAddWorkerModalClose();
  };

  const handleOpenDetail = (worker) => {
    setSelectedWorker(worker);
    setIsDetailModalOpen(true);
  };

  const handleNewProject = (e, id) => {
    e.stopPropagation();
    setNewProjectConfirmId(id);
  };

  const confirmNewProject = () => {
    const id = newProjectConfirmId;
    saveForUndo({}, t("yangi_loyiha") || "Start new project");
    updateCurrentWorkers(currentWorkers.map(w => {
      if (w.id !== id) return w;

      const archiveItem = {
        date: new Date().toISOString().split('T')[0],
        amount: w.amountToReceive,
        amountToReceive: w.amountToReceive,
        currency: w.currencyToReceive,
        currencyToReceive: w.currencyToReceive,
        dateToGive: w.dateToGive || "",
        received: w.amountAlreadyReceived,
        receivedCurrency: w.currencyAlreadyReceived,
        work: w.currentWork,
        percent: w.workPercent,
        objectName: workerObjects.find((object) => object.id === activeWorkerObjectId)?.name || "",
        workerObjectId: activeWorkerObjectId,
        ...(w.currentWork && {
          id: getCurrentWorkEntryId(
            w.id,
            activeWorkerObjectId,
            w.currentWork,
            w.currentWorkEntryId,
          ),
        }),
        restoreData: createWorkerWorkRestoreData(w),
        type: "project_completed"
      };

      return {
        ...w,
        history: [...(w.history || []), archiveItem],
        amountToReceive: "0",
        amountAlreadyReceived: "0",
        currentWork: "",
        currentWorkEntryId: "",
        workPercent: "",
        isPaid: false
      };
    }));
    setNewProjectConfirmId(null);
  };

  const handleDeleteHistoryProject = (workerId, index, objectId = null, item = null) => {
    setDeleteHistoryData({ workerId, index, objectId, item });
  };

  const handleEditWorkerClick = (worker) => {
    setEditMode(true);
    setEditingWorkerId(worker.id);
    setWorkerName(worker.workerName);
    setWorkerCode(worker.workerCode || "");
    setAmountToReceive(normalizeAmountString(worker.amountToReceive));
    setDateToGive(worker.dateToGive);
    setAmountAlreadyReceived(normalizeAmountString(worker.amountAlreadyReceived));
    setDateAlreadyReceived(worker.dateAlreadyReceived);
    setCurrencyToReceive(
      Number(worker.amountToReceive || 0) === 0 || !worker.currencyToReceive
        ? "dollar"
        : worker.currencyToReceive,
    );
    setCurrencyAlreadyReceived(
      Number(worker.amountAlreadyReceived || 0) === 0 || !worker.currencyAlreadyReceived
        ? "dollar"
        : worker.currencyAlreadyReceived,
    );
    setIncludeInAllWorkers(worker.includeInAllWorkers !== false);
    setSelectedContractId(worker.contractId || "");
    const normalizedGiven = normalizeAmountString(worker.givenThisMonthAmount || "");
    setGivenThisMonthAmount(normalizedGiven);
    if (worker.givenThisMonthPercent) {
      setGivenThisMonthPercent(String(worker.givenThisMonthPercent).replace("%", ""));
    } else if (parseAmount(worker.amountToReceive) > 0 && parseAmount(normalizedGiven) > 0) {
      setGivenThisMonthPercent(
        formatCalcNumber((parseAmount(normalizedGiven) / parseAmount(worker.amountToReceive)) * 100),
      );
    } else {
      setGivenThisMonthPercent("");
    }

    // Set work fields
    const workOptions = ["Dizayn", "Plan", "Barchasi"];
    if (worker.currentWork) {
      if (workOptions.includes(worker.currentWork)) {
        setCurrentWork(worker.currentWork);
        setIsOtherWork(false);
      } else {
        setCurrentWork("Boshqasi");
        setIsOtherWork(true);
        setCustomWork(worker.currentWork);
      }
    } else {
      setCurrentWork("");
      setIsOtherWork(false);
    }

    const percentOptions = ["5%", "10%", "15%", "20%", "25%", "30%", "35%", "40%", "45%", "50%", "55%", "60%", "65%", "70%", "75%", "80%", "85%", "90%", "95%", "100%"];
    if (worker.workPercent) {
      if (percentOptions.includes(worker.workPercent)) {
        setWorkPercent(worker.workPercent);
        setIsOtherWorkPercent(false);
      } else {
        setWorkPercent("Boshqasi");
        setIsOtherWorkPercent(true);
        setCustomWorkPercent(worker.workPercent ? worker.workPercent.replace('%', '') : "");
      }
    } else {
      setWorkPercent("");
      setIsOtherWorkPercent(false);
    }

    // Set previous work fields
    if (worker.prevWork) {
      if (workOptions.includes(worker.prevWork)) {
        setPrevWork(worker.prevWork);
        setIsOtherPrevWork(false);
      } else {
        setPrevWork("Boshqasi");
        setIsOtherPrevWork(true);
        setCustomPrevWork(worker.prevWork);
      }
    } else {
      setPrevWork("");
      setIsOtherPrevWork(false);
    }

    if (worker.prevWorkPercent) {
      if (percentOptions.includes(worker.prevWorkPercent)) {
        setPrevWorkPercent(worker.prevWorkPercent);
        setIsOtherPrevWorkPercent(false);
      } else {
        setPrevWorkPercent("Boshqasi");
        setIsOtherPrevWorkPercent(true);
        setCustomPrevWorkPercent(worker.prevWorkPercent.replace('%', ''));
      }
    } else {
      setPrevWorkPercent("");
      setIsOtherPrevWorkPercent(false);
    }

    setAddWorkerModal(true);
  };

  const handleDeleteWorkerClick = (id) => {
    setDeleteWorkerId(id);
  };

  const confirmDeleteWorker = async () => {
    if (deleteWorkerId) {
      if (isAssistant) {
        const worker = currentWorkers.find((item) => item.id === deleteWorkerId);
        if (worker?.assistantRecordId && worker.createdByEmail === username) {
          deleteAssistantRecord(worker.assistantRecordId).catch((error) => {
            console.error("Failed to delete assistant worker record:", error);
            window.alert(t("assistant_action_failed"));
          });
        }
      } else {
        const worker = currentWorkers.find((item) => item.id === deleteWorkerId);
        if (worker?.assistantRecordId) {
          deleteAssistantRecord(worker.assistantRecordId).catch((error) => {
            console.error("Failed to delete assistant worker record:", error);
            window.alert(t("assistant_action_failed"));
          });
        } else {
          const nextWorkers = activeWorkerObjectId === null
            ? workers.filter((worker) => String(worker.id) !== String(deleteWorkerId))
            : workers;
          const nextWorkerObjects = activeWorkerObjectId === null
            ? workerObjects.map((object) => ({
                ...object,
                workers: Array.isArray(object.workers)
                  ? object.workers.filter(
                      (worker) => String(worker.id) !== String(deleteWorkerId),
                    )
                  : object.workers,
              }))
            : workerObjects.map((object) => {
                if (object.id !== activeWorkerObjectId) return object;
                const objectWorkers = Array.isArray(object.workers) ? object.workers : [];
                return {
                  ...object,
                  workers: objectWorkers.filter(
                    (worker) => String(worker.id) !== String(deleteWorkerId),
                  ),
                };
              });

          try {
            if (activeWorkerObjectId === null) {
              /* await saveBossCabinet(username, {
                workers: nextWorkers,
                workerObjects: nextWorkerObjects,
              });
              setUndoState(null);
              await deleteWorkerRelatedData(username, deleteWorkerId, {
                workerCode: worker?.workerCode,
                workers: nextWorkers,
                workerObjects: nextWorkerObjects,
              });
              setWorkers(nextWorkers);
              setWorkerObjects(nextWorkerObjects); */
              saveForUndo({
                pendingPermanentWorkerDelete: {
                  workerId: deleteWorkerId,
                  workerCode: worker?.workerCode,
                },
              }, `${t("o'chirish")}: ${worker?.workerName || ""}`);
              setWorkers(nextWorkers);
              setWorkerObjects(nextWorkerObjects);
            } else {
              saveForUndo({}, `${t("o'chirish")}: ${worker?.workerName || ""}`);
              setWorkerObjects(nextWorkerObjects);
              setWorkers((prev) =>
                prev.filter(
                  (w) => !(String(w.id) === String(deleteWorkerId) && w.sourceObjectId === activeWorkerObjectId),
                ),
              );
            }
          } catch (error) {
            console.error("Failed to completely delete worker data:", error);
            window.alert(t("attendance_worker_delete_failed"));
            return;
          }
        }
      }
      setDeleteWorkerId(null);
    }
  };

  const confirmDeleteHistory = (restoreToCurrentWork = false) => {
    if (!deleteHistoryData) return;
    saveForUndo({}, t("o'chirish") || "Delete history");
    const { workerId, index, objectId, item: requestedItem } = deleteHistoryData;
    const updateWorkerAfterHistoryDelete = (worker) => {
      if (String(worker.id) !== String(workerId)) return worker;
      const originalHistory = Array.isArray(worker.history) ? worker.history : [];
      if (!Number.isInteger(index) || index < 0 || index >= originalHistory.length) return worker;

      const deletedItem = originalHistory[index] || requestedItem;
      if (!deletedItem) return worker;
      const restoreData =
        deletedItem.restoreData &&
        typeof deletedItem.restoreData === "object" &&
        !Array.isArray(deletedItem.restoreData)
          ? deletedItem.restoreData
          : null;
      const hasLinkedHistoryIds =
        Array.isArray(deletedItem.relatedHistoryEntryIds) &&
        deletedItem.relatedHistoryEntryIds.length > 0;
      const relatedSalaryEntry = restoreToCurrentWork && !hasLinkedHistoryIds
        ? originalHistory.slice(index + 1).find((entry) => {
            if (entry.type !== "monthly_salary") return false;
            const sameWork =
              String(entry.work || "").trim().toLowerCase() ===
              String(deletedItem.work || "").trim().toLowerCase();
            const sameObject =
              !entry.objectName ||
              !deletedItem.objectName ||
              String(entry.objectName) === String(deletedItem.objectName);
            const samePercent =
              !entry.percent ||
              !deletedItem.percent ||
              String(entry.percent).replace(/\s/g, "").replace(/%$/, "") ===
                String(deletedItem.percent).replace(/\s/g, "").replace(/%$/, "");
            return sameWork && sameObject && samePercent;
          })
        : null;
      const relatedHistoryEntryIds = new Set(
        (restoreToCurrentWork && Array.isArray(deletedItem.relatedHistoryEntryIds)
          ? deletedItem.relatedHistoryEntryIds
          : []
        ).map(String),
      );
      const history = originalHistory.filter((entry, historyIndex) => {
        if (historyIndex === index) return false;
        if (
          restoreToCurrentWork &&
          relatedHistoryEntryIds.has(String(entry.id))
        ) {
          return false;
        }
        return !relatedSalaryEntry || entry !== relatedSalaryEntry;
      });
      const matchesStats = isMatchingProjectWorkStats(worker, deletedItem);
      if (!matchesStats && !(restoreToCurrentWork && restoreData)) {
        return { ...worker, history };
      }

      if (restoreToCurrentWork) {
        const isLegacyMonthArchive =
          !Object.prototype.hasOwnProperty.call(deletedItem, "workerObjectId") &&
          deletedItem.received !== undefined &&
          parseAmount(deletedItem.amount) === parseAmount(deletedItem.received);
        const archivedDueAmount =
          deletedItem.amountToReceive ??
          relatedSalaryEntry?.totalAmount ??
          (isLegacyMonthArchive
            ? worker.amountAlreadyReceived ?? deletedItem.amount
            : deletedItem.amount ?? worker.amountToReceive);
        const fallbackRestoreData = {
          currentWork: deletedItem.work,
          currentWorkEntryId:
            deletedItem.id || getCompletedWorkEntryId(workerId, deletedItem),
          workPercent: deletedItem.percent || "",
          amountToReceive: archivedDueAmount,
          currencyToReceive:
            deletedItem.currencyToReceive ||
            relatedSalaryEntry?.currency ||
            (isLegacyMonthArchive ? worker.currencyAlreadyReceived : deletedItem.currency) ||
            worker.currencyToReceive,
          dateToGive:
            deletedItem.dateToGive ||
            relatedSalaryEntry?.date ||
            worker.dateToGive ||
            "",
          amountAlreadyReceived:
            worker.amountAlreadyReceived ?? deletedItem.received ?? "0",
          currencyAlreadyReceived:
            worker.currencyAlreadyReceived || deletedItem.receivedCurrency || "",
          dateAlreadyReceived:
            worker.dateAlreadyReceived ||
            deletedItem.receivedDate ||
            deletedItem.date ||
            "",
          givenThisMonthAmount:
            deletedItem.givenThisMonthAmount ??
            relatedSalaryEntry?.givenAmount ??
            worker.givenThisMonthAmount ??
            "",
          givenThisMonthPercent:
            deletedItem.givenThisMonthPercent ??
            relatedSalaryEntry?.givenPercent ??
            worker.givenThisMonthPercent ??
            "",
          contractId: deletedItem.contractId ?? worker.contractId ?? "",
          contractName:
            deletedItem.contractName ||
            relatedSalaryEntry?.contractName ||
            worker.contractName ||
            "",
          isPaid:
            deletedItem.isPaid ??
            (relatedSalaryEntry ? false : worker.isPaid),
          prevWork: "",
          prevWorkPercent: "",
        };
        const restoredWorkData = restoreData
          ? {
              ...restoreData,
              currentWorkEntryId:
                restoreData.currentWorkEntryId ||
                deletedItem.id ||
                getCompletedWorkEntryId(workerId, deletedItem),
            }
          : fallbackRestoreData;
        return {
          ...worker,
          ...restoredWorkData,
          history,
        };
      }

      return {
        ...worker,
        history,
        prevWork: "",
        prevWorkPercent: "",
        amountAlreadyReceived: "0",
        dateAlreadyReceived: "",
      };
    };

    if (objectId !== null && objectId !== undefined) {
      setWorkerObjects((currentObjects) =>
        currentObjects.map((object) =>
          String(object.id) === String(objectId)
            ? {
                ...object,
                workers: (Array.isArray(object.workers) ? object.workers : []).map(
                  updateWorkerAfterHistoryDelete,
                ),
              }
            : object,
        ),
      );
      setWorkers((currentWorkers) =>
        currentWorkers.map((worker) =>
          String(worker.sourceObjectId) === String(objectId)
            ? updateWorkerAfterHistoryDelete(worker)
            : worker,
        ),
      );
      setSelectedWorker((worker) =>
        worker && String(worker.id) === String(workerId)
          ? updateWorkerAfterHistoryDelete(worker)
          : worker,
      );
    } else {
      updateCurrentWorkers((currentWorkers) =>
        currentWorkers.map(updateWorkerAfterHistoryDelete),
      );
      setSelectedWorker((worker) =>
        worker && String(worker.id) === String(workerId)
          ? updateWorkerAfterHistoryDelete(worker)
          : worker,
      );
    }

    setDeleteHistoryData(null);
  };

  const handleEditHistorySave = () => {
    if (editingHistoryData) {
      saveForUndo({}, t("tahrirlash") || "Edit history");
      const { workerId, index, ...editedFields } = editingHistoryData;
      updateCurrentWorkers(
        currentWorkers.map((w) => {
          if (w.id === workerId) {
            const newHistory = [...(w.history || [])];
            newHistory[index] = { ...newHistory[index], ...editedFields };
            return { ...w, history: newHistory };
          }
          return w;
        }),
      );
      setEditingHistoryData(null);
    }
  };

  const openCompletedWorkAttachments = (
    workerId,
    item,
    historyIndex,
    objectId = null,
    mode = "view",
  ) => {
    setCompletedWorkUploadError("");
    setSelectedCompletedWorkAttachmentPreview(null);
    setIsCompletedWorkImageLightboxOpen(false);
    setCompletedWorkAttachmentMode(mode);
    const entryId = getCompletedWorkEntryId(workerId, item);
    setSelectedCompletedWork({
      workerId,
      workerName: selectedWorker?.workerName || "",
      objectId,
      historyIndex,
      id: entryId,
      date: item.date || "",
      work: item.work || "",
      isCurrent: Boolean(item.isCurrent),
      attachments: Array.isArray(item.attachments) ? item.attachments : [],
    });
    setSelectedCompletedWorkFiles([]);
    setCompletedWorkUploadProgress(0);

    const ownerUid = auth.currentUser?.uid;
    if (ownerUid && isAttachmentApiConfigured()) {
      listCompletedWorkAttachments({
        ownerUid,
        workerId,
        entryId,
        bossEmail: username,
      })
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
            const existingWithoutIds = currentWork.attachments.filter(
              (attachment) => !attachment?.id,
            );
            return {
              ...currentWork,
              attachments: [...existingWithoutIds, ...attachmentsById.values()],
            };
          });
        })
        .catch((error) => {
          console.error("Could not load completed-work attachments:", error);
          setCompletedWorkUploadError(getCompletedWorkUploadErrorMessage(error));
        });
    }
  };

  const closeCompletedWorkAttachmentManager = () => {
    if (isUploadingCompletedWorkFiles || deletingCompletedWorkAttachmentId) return;
    setSelectedCompletedWork(null);
    setSelectedCompletedWorkFiles([]);
    setSelectedCompletedWorkAttachmentPreview(null);
    setIsCompletedWorkImageLightboxOpen(false);
    setCompletedWorkUploadError("");
  };

  const getCompletedWorkUploadErrorMessage = (error) => {
    if (error?.code === "local-attachment-not-found") {
      return t("completed_work_attachment_local_only");
    }
    if (error?.code === "file-too-large") {
      return t("completed_work_attachment_size_limit");
    }
    if (error?.name === "QuotaExceededError" || error?.code === "QuotaExceededError") {
      return t("completed_work_attachment_quota_exceeded");
    }
    if (error?.code === "local-storage-unavailable") {
      return t("completed_work_attachment_local_storage_unavailable");
    }
    if (error?.code?.startsWith("local-storage")) {
      return t("completed_work_attachment_local_storage_failed");
    }
    return t("completed_work_attachment_backend_failed");
  };

  const handleCompletedWorkCardKeyDown = (event, workerId, item, objectId = null) => {
    if (event.target.closest?.("button")) return;
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    openCompletedWorkAttachments(workerId, item, item.historyIndex, objectId);
  };

  const handleCompletedWorkFileSelection = (event) => {
    const newFiles = Array.from(event.target.files || []);
    event.target.value = "";
    if (
      !newFiles.length ||
      !selectedCompletedWork ||
      deletingCompletedWorkAttachmentId
    ) {
      return;
    }
    setCompletedWorkUploadError("");

    const acceptableFiles = newFiles.filter((file) => {
      if (file.size <= MAX_COMPLETED_WORK_ATTACHMENT_BYTES) return true;
      window.alert(
        `${file.name}: ${t("completed_work_attachment_size_limit") || "Each file must be 100 MB or less."}`,
      );
      return false;
    });
    const availableCount =
      MAX_COMPLETED_WORK_ATTACHMENTS -
      selectedCompletedWork.attachments.length -
      selectedCompletedWorkFiles.length;
    if (acceptableFiles.length > availableCount) {
      window.alert(
        t("completed_work_attachment_count_limit") ||
          `You can attach up to ${MAX_COMPLETED_WORK_ATTACHMENTS} files to one completed work.`,
      );
    }
    setSelectedCompletedWorkFiles((currentFiles) => [
      ...currentFiles,
      ...acceptableFiles.slice(0, Math.max(0, availableCount)),
    ]);
  };

  const handleUploadCompletedWorkFiles = async () => {
    if (
      !selectedCompletedWork ||
      !selectedCompletedWorkFiles.length ||
      isUploadingCompletedWorkFiles ||
      deletingCompletedWorkAttachmentId
    ) {
      return;
    }
    if (isAssistant) {
      window.alert(t("completed_work_attachment_owner_only"));
      return;
    }
    const ownerUid = auth.currentUser?.uid;
    if (!ownerUid) {
      window.alert(t("completed_work_attachment_owner_only"));
      return;
    }

    const targetWorkers =
      selectedCompletedWork.objectId === null
        ? workers
        : workerObjects.find(
            (object) => String(object.id) === String(selectedCompletedWork.objectId),
          )?.workers || [];
    const targetWorker = targetWorkers.find(
      (worker) => String(worker.id) === String(selectedCompletedWork.workerId),
    );
    const currentWorkIsAvailable =
      selectedCompletedWork.isCurrent &&
      targetWorker?.currentWork === selectedCompletedWork.work &&
      (!targetWorker.currentWorkEntryId ||
        String(targetWorker.currentWorkEntryId) === String(selectedCompletedWork.id));
    if (
      (selectedCompletedWork.isCurrent && !currentWorkIsAvailable) ||
      (!selectedCompletedWork.isCurrent &&
        !targetWorker?.history?.[selectedCompletedWork.historyIndex])
    ) {
      window.alert(t("completed_work_attachment_entry_missing"));
      return;
    }

    const currentEntry = selectedCompletedWork.isCurrent
      ? null
      : targetWorker.history[selectedCompletedWork.historyIndex];
    const entryId = currentEntry?.id || selectedCompletedWork.id;
    const uploadedAttachments = [];
    setIsUploadingCompletedWorkFiles(true);
    setCompletedWorkUploadProgress(0);
    setCompletedWorkUploadError("");

    try {
      for (let index = 0; index < selectedCompletedWorkFiles.length; index += 1) {
        const file = selectedCompletedWorkFiles[index];
        const attachment = await uploadCompletedWorkAttachment(file, {
          ownerUid,
          workerId: selectedCompletedWork.workerId,
          entryId,
          bossEmail: username,
          onProgress: (progress) => {
            const overallProgress =
              ((index + progress) / selectedCompletedWorkFiles.length) * 100;
            setCompletedWorkUploadProgress(Math.round(overallProgress));
          },
        });
        uploadedAttachments.push(attachment);
      }

      saveForUndo(
        {},
        `${t("completed_work_attachment_label")}: ${
          selectedCompletedWork.work || selectedCompletedWork.date
        }`,
      );

      const updateWorkerHistory = (worker) => {
        if (String(worker.id) !== String(selectedCompletedWork.workerId)) return worker;
        if (selectedCompletedWork.isCurrent) {
          if (worker.currentWork !== selectedCompletedWork.work) return worker;
          return { ...worker, currentWorkEntryId: entryId };
        }
        const history = Array.isArray(worker.history) ? [...worker.history] : [];
        const historyItem = history[selectedCompletedWork.historyIndex];
        if (!historyItem) return worker;
        history[selectedCompletedWork.historyIndex] = {
          ...historyItem,
          id: entryId,
          attachments: [
            ...(Array.isArray(historyItem.attachments) ? historyItem.attachments : []),
            ...uploadedAttachments,
          ],
        };
        return { ...worker, history };
      };

      if (selectedCompletedWork.objectId === null) {
        setWorkers((currentWorkers) => currentWorkers.map(updateWorkerHistory));
        setSelectedWorker((currentWorker) =>
          currentWorker &&
          String(currentWorker.id) === String(selectedCompletedWork.workerId)
            ? updateWorkerHistory(currentWorker)
            : currentWorker,
        );
      } else {
        setWorkerObjects((currentObjects) =>
          currentObjects.map((object) =>
            String(object.id) === String(selectedCompletedWork.objectId)
              ? {
                  ...object,
                  workers: (Array.isArray(object.workers) ? object.workers : []).map(
                    updateWorkerHistory,
                  ),
                }
              : object,
          ),
        );
      }

      setSelectedCompletedWork((currentWork) =>
        currentWork
          ? {
              ...currentWork,
              id: entryId,
              attachments: [...currentWork.attachments, ...uploadedAttachments],
            }
          : currentWork,
      );
      setSelectedCompletedWorkFiles([]);
      setCompletedWorkUploadProgress(100);
    } catch (error) {
      console.error("Could not upload completed-work attachments:", error);
      await Promise.all(
        uploadedAttachments.map(async (attachment) => {
          try {
            await deleteCompletedWorkAttachment(attachment, {
              ownerUid,
              workerId: selectedCompletedWork.workerId,
              entryId: selectedCompletedWork.id,
              bossEmail: username,
            });
          } catch (cleanupError) {
            console.error("Could not clean up an incomplete attachment upload:", cleanupError);
          }
        }),
      );
      setCompletedWorkUploadProgress(0);
      setCompletedWorkUploadError(getCompletedWorkUploadErrorMessage(error));
    } finally {
      setIsUploadingCompletedWorkFiles(false);
    }
  };

  const handleOpenCompletedWorkAttachment = async (attachment) => {
    const ownerUid = auth.currentUser?.uid;
    const isLocalAttachment = Boolean(
      ownerUid && attachment?.localId?.startsWith(`${ownerUid}:`),
    );
    const isBackendAttachment = Boolean(
      ownerUid && attachment?.storageType === "backend" && attachment?.id,
    );
    if (!isLocalAttachment && !isBackendAttachment) {
      window.alert(t("completed_work_attachment_owner_only"));
      return;
    }
    setCompletedWorkUploadError("");
    try {
      let previewAttachment = attachment;
      let objectUrl;

      if (isBackendAttachment) {
        objectUrl = await getCompletedWorkAttachmentUrl(attachment, ownerUid, {
          workerId: selectedCompletedWork.workerId,
          entryId: selectedCompletedWork.id,
          bossEmail: username,
        });
      } else if (!isAttachmentApiConfigured()) {
        objectUrl = await getCompletedWorkAttachmentUrl(attachment, ownerUid);
      } else {
        const file = await getCompletedWorkAttachmentFile(attachment.localId, ownerUid);
        try {
          setIsUploadingCompletedWorkFiles(true);
          setCompletedWorkUploadProgress(0);
          const cloudAttachment = await uploadCompletedWorkAttachment(file, {
            ownerUid,
            workerId: selectedCompletedWork.workerId,
            entryId: selectedCompletedWork.id,
            bossEmail: username,
            onProgress: (progress) =>
              setCompletedWorkUploadProgress(Math.round(progress * 100)),
          });
          previewAttachment = cloudAttachment;

          const replaceAttachment = (candidate) =>
            candidate.localId === attachment.localId ||
            (attachment.id && candidate.id === attachment.id)
              ? previewAttachment
              : candidate;
          const updateWorkerHistory = (worker) => {
            if (String(worker.id) !== String(selectedCompletedWork.workerId)) return worker;
            const history = Array.isArray(worker.history) ? [...worker.history] : [];
            const historyItem = history[selectedCompletedWork.historyIndex];
            if (!historyItem) return worker;
            history[selectedCompletedWork.historyIndex] = {
              ...historyItem,
              id: historyItem.id || selectedCompletedWork.id,
              attachments: (Array.isArray(historyItem.attachments)
                ? historyItem.attachments
                : []
              ).map(replaceAttachment),
            };
            return { ...worker, history };
          };

          if (selectedCompletedWork.objectId === null) {
            setWorkers((currentWorkers) => currentWorkers.map(updateWorkerHistory));
            setSelectedWorker((currentWorker) =>
              currentWorker &&
              String(currentWorker.id) === String(selectedCompletedWork.workerId)
                ? updateWorkerHistory(currentWorker)
                : currentWorker,
            );
          } else {
            setWorkerObjects((currentObjects) =>
              currentObjects.map((object) =>
                String(object.id) === String(selectedCompletedWork.objectId)
                  ? {
                      ...object,
                      workers: (Array.isArray(object.workers) ? object.workers : []).map(
                        updateWorkerHistory,
                      ),
                    }
                  : object,
              ),
            );
          }
          setSelectedCompletedWork((currentWork) =>
            currentWork
              ? {
                  ...currentWork,
                  attachments: currentWork.attachments.map(replaceAttachment),
                }
              : currentWork,
          );
          objectUrl = await getCompletedWorkAttachmentUrl(previewAttachment, ownerUid, {
            workerId: selectedCompletedWork.workerId,
            entryId: selectedCompletedWork.id,
            bossEmail: username,
          });
        } catch (migrationError) {
          console.error("Could not migrate a local attachment to shared storage:", migrationError);
          setCompletedWorkUploadError(getCompletedWorkUploadErrorMessage(migrationError));
          objectUrl = URL.createObjectURL(file);
        } finally {
          setIsUploadingCompletedWorkFiles(false);
          setCompletedWorkUploadProgress(0);
        }
      }

      setSelectedCompletedWorkAttachmentPreview({
        attachment: previewAttachment,
        objectUrl,
      });
      setIsCompletedWorkImageLightboxOpen(false);
    } catch (error) {
      console.error("Could not open completed-work attachment:", error);
      setCompletedWorkUploadError(getCompletedWorkUploadErrorMessage(error));
    }
  };

  const handleRequestDeleteCompletedWorkAttachment = (attachment) => {
    if (
      !selectedCompletedWork ||
      isAssistant ||
      isUploadingCompletedWorkFiles ||
      deletingCompletedWorkAttachmentId
    ) {
      return;
    }
    setCompletedWorkAttachmentDeleteConfirmation(attachment);
  };

  const handleDeleteCompletedWorkAttachment = async (attachment) => {
    if (
      !attachment ||
      !selectedCompletedWork ||
      isAssistant ||
      isUploadingCompletedWorkFiles ||
      deletingCompletedWorkAttachmentId
    ) {
      return;
    }
    setCompletedWorkAttachmentDeleteConfirmation(null);
    const attachmentKey = attachment.localId || attachment.id;
    setDeletingCompletedWorkAttachmentId(attachmentKey);
    setCompletedWorkUploadError("");
    try {
      await deleteCompletedWorkAttachment(attachment, {
        ownerUid: auth.currentUser?.uid,
        workerId: selectedCompletedWork.workerId,
        entryId: selectedCompletedWork.id,
        bossEmail: username,
      });
      const isTargetAttachment = (candidate) =>
        (attachment.localId && candidate.localId === attachment.localId) ||
        (attachment.id && candidate.id === attachment.id);
      const updateWorkerHistory = (worker) => {
        if (String(worker.id) !== String(selectedCompletedWork.workerId)) return worker;
        const history = Array.isArray(worker.history) ? [...worker.history] : [];
        const historyItem = history[selectedCompletedWork.historyIndex];
        if (!historyItem) return worker;
        history[selectedCompletedWork.historyIndex] = {
          ...historyItem,
          attachments: (Array.isArray(historyItem.attachments)
            ? historyItem.attachments
            : []
          ).filter((candidate) => !isTargetAttachment(candidate)),
        };
        return { ...worker, history };
      };

      if (selectedCompletedWork.objectId === null) {
        setWorkers((currentWorkers) => currentWorkers.map(updateWorkerHistory));
        setSelectedWorker((currentWorker) =>
          currentWorker &&
          String(currentWorker.id) === String(selectedCompletedWork.workerId)
            ? updateWorkerHistory(currentWorker)
            : currentWorker,
        );
      } else {
        setWorkerObjects((currentObjects) =>
          currentObjects.map((object) =>
            String(object.id) === String(selectedCompletedWork.objectId)
              ? {
                  ...object,
                  workers: (Array.isArray(object.workers) ? object.workers : []).map(
                    updateWorkerHistory,
                  ),
                }
              : object,
          ),
        );
      }
      setSelectedCompletedWork((currentWork) =>
        currentWork
          ? {
              ...currentWork,
              attachments: currentWork.attachments.filter(
                (candidate) => !isTargetAttachment(candidate),
              ),
            }
          : currentWork,
      );
    } catch (error) {
      console.error("Could not delete completed-work attachment:", error);
      setCompletedWorkUploadError(getCompletedWorkUploadErrorMessage(error));
    } finally {
      setDeletingCompletedWorkAttachmentId(null);
    }
  };

  const renderCompletedWorkAttachments = (attachments) => {
    if (!Array.isArray(attachments) || attachments.length === 0) return null;
    return (
      <div className="completed-work-attachment-chips">
        {attachments.map((attachment) => {
          const ownerUid = auth.currentUser?.uid;
          const canOpen = Boolean(
            ownerUid &&
              (attachment.localId?.startsWith(`${ownerUid}:`) ||
                (attachment.storageType === "backend" && attachment.id)),
          );
          const attachmentKey = attachment.localId || attachment.id || attachment.name;
          const icon = attachment.type?.startsWith("image/")
            ? "🖼️"
            : attachment.type?.startsWith("video/")
              ? "🎬"
              : "📎";
          const content = (
            <>
              <span aria-hidden="true">{icon}</span>
              <span className="completed-work-attachment-name">{attachment.name}</span>
            </>
          );
          return canOpen ? (
            <div className="completed-work-attachment-chip-row" key={attachmentKey}>
              <button
                type="button"
                className="completed-work-attachment-chip"
                disabled={Boolean(deletingCompletedWorkAttachmentId)}
                onClick={(event) => {
                  event.stopPropagation();
                  handleOpenCompletedWorkAttachment(attachment);
                }}
                title={attachment.name}
              >
                {content}
              </button>
              {!isAssistant && (
                <button
                  type="button"
                  className="completed-work-attachment-chip-delete"
                  disabled={Boolean(deletingCompletedWorkAttachmentId)}
                  onClick={(event) => {
                    event.stopPropagation();
                    handleRequestDeleteCompletedWorkAttachment(attachment);
                  }}
                  title={t("completed_work_attachment_delete")}
                  aria-label={`${t("completed_work_attachment_delete")} ${attachment.name}`}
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
    );
  };

  const handleTogglePaid = (id) => {
    const worker = currentWorkers.find((w) => w.id === id);
    if (!worker) return;

    const newIsPaid = !worker.isPaid;
    if (worker.assistantRecordId) {
      if (!isAssistant || worker.createdByEmail === username) {
        const payload = { ...worker };
        delete payload.assistantRecordId;
        delete payload.createdByEmail;
        updateAssistantRecord(worker.assistantRecordId, "worker", {
          ...payload,
          isPaid: newIsPaid,
        }).catch((error) => console.error("Failed to update assistant worker record:", error));
      }
      return;
    }
    if (isAssistant) {
      return;
    }

    // Update balance: if marking paid, subtract remaining unpaid amount. If unmarking, add back.
    const totalDue = parseFloat(worker.amountToReceive || 0);
    const givenAlready = parseFloat(worker.givenThisMonthAmount || 0);
    const amount = Math.max(0, totalDue - givenAlready);
    const currency = worker.currencyToReceive || "dollar";

    updateScopedTotalBalance((prev) => ({
      ...prev,
      [currency]: newIsPaid ? (prev[currency] || 0) - amount : (prev[currency] || 0) + amount,
    }));

    const buildToggledHistory = (w) => {
      const existingHistory = Array.isArray(w.history) ? w.history : [];
      if (newIsPaid) {
        const paymentEntry = {
          amount: normalizeAmountString(w.amountToReceive) || "0",
          currency: w.currencyToReceive || "dollar",
          date: new Date().toISOString().split("T")[0],
          type: "paid",
          isCurrentPaymentRecord: true,
          work: w.currentWork || "",
          percent: w.workPercent || "",
          objectName: activeWorkerObject?.name || "",
        };
        return [...existingHistory, paymentEntry];
      }
      const lastPaidIdx = [...existingHistory]
        .reverse()
        .findIndex((h) => h.type === "paid");
      if (lastPaidIdx !== -1) {
        const removeIdx = existingHistory.length - 1 - lastPaidIdx;
        return existingHistory.filter((_, idx) => idx !== removeIdx);
      }
      return existingHistory;
    };

    updateCurrentWorkers(
      currentWorkers.map((w) =>
        w.id === id ? { ...w, isPaid: newIsPaid, history: buildToggledHistory(w) } : w,
      ),
    );

    if (activeWorkerObjectId !== null && worker.includeInAllWorkers) {
      setWorkers((prev) =>
        prev.map((w) =>
          String(w.id) === String(id)
            ? { ...w, isPaid: newIsPaid, history: buildToggledHistory({ ...worker, history: w.history }) }
            : w,
        ),
      );
    }
  };

  const handleToggleHistoryPaid = (workerId, historyIndex) => {
    const worker = currentWorkers.find((w) => w.id === workerId);
    if (!worker || isAssistant || worker.assistantRecordId) return;
    const historyList = Array.isArray(worker.history) ? worker.history : [];
    const targetItem = historyList[historyIndex];
    if (!targetItem || targetItem.type !== "monthly_salary") return;

    saveForUndo({}, t("undo_salary_toggle") || "Update payment status");
    const newIsPaid = !targetItem.isPaid;
    const amt = parseAmount(targetItem.amount);
    const cur = targetItem.currency || "dollar";
    const todayStr = new Date().toISOString().split("T")[0];

    updateScopedTotalBalance((prev) => ({
      ...prev,
      [cur]: newIsPaid ? (prev[cur] || 0) - amt : (prev[cur] || 0) + amt,
    }));

    const updateHistoryItem = (list) =>
      (Array.isArray(list) ? list : []).map((h, idx) =>
        idx === historyIndex || (targetItem.id && h.id === targetItem.id)
          ? { ...h, isPaid: newIsPaid, paidDate: newIsPaid ? todayStr : "" }
          : h,
      );

    updateCurrentWorkers(
      currentWorkers.map((w) =>
        w.id === workerId ? { ...w, history: updateHistoryItem(w.history) } : w,
      ),
    );

    if (activeWorkerObjectId !== null && worker.includeInAllWorkers) {
      setWorkers((prev) =>
        prev.map((w) =>
          String(w.id) === String(workerId)
            ? { ...w, history: updateHistoryItem(w.history) }
            : w,
        ),
      );
    }
  };

  const handleNextMonth = (id) => {
    saveForUndo({}, t("undo_archive_worker") || "Move worker to next month");
    const todayStr = new Date().toISOString().split("T")[0];
    const objectName = workerObjects.find((object) => object.id === activeWorkerObjectId)?.name || "";

    const rollWorker = (w) => {
      const totalDue = parseAmount(w.amountToReceive);
      const givenAmt = parseAmount(w.givenThisMonthAmount);
      const unpaidAmt = w.isPaid ? 0 : Math.max(0, totalDue - givenAmt);
      const givenPct =
        totalDue > 0 && givenAmt > 0
          ? Math.round((givenAmt / totalDue) * 10000) / 100
          : parseFloat(String(w.givenThisMonthPercent || "").replace("%", "")) || 0;
      const salaryHistoryEntryId =
        !w.isPaid && unpaidAmt > 0
          ? `ms_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
          : null;

      const projectItem = {
        amount: w.amountAlreadyReceived || "0",
        currency: w.currencyAlreadyReceived || "sum",
        amountToReceive: w.amountToReceive || "0",
        currencyToReceive: w.currencyToReceive || "dollar",
        dateToGive: w.dateToGive || "",
        givenThisMonthAmount: w.givenThisMonthAmount || "0",
        givenThisMonthPercent: w.givenThisMonthPercent || "0%",
        contractId: w.contractId || "",
        contractName: w.contractName || "",
        isPaid: Boolean(w.isPaid),
        date: w.dateAlreadyReceived || todayStr,
        type: "project_completed", // Standard type for history list in detail modal
        work: w.currentWork || t("yo'q"),
        percent: w.workPercent || "0%",
        objectName,
        received: w.amountAlreadyReceived || "0",
        receivedCurrency: w.currencyAlreadyReceived || "sum",
        ...(w.currentWork && {
          id: getCurrentWorkEntryId(
            w.id,
            activeWorkerObjectId,
            w.currentWork,
            w.currentWorkEntryId,
          ),
        }),
        restoreData: createWorkerWorkRestoreData(w),
        ...(salaryHistoryEntryId && {
          relatedHistoryEntryIds: [salaryHistoryEntryId],
        }),
      };

      const nextHistory = [...(w.history || []), projectItem];
      if (salaryHistoryEntryId) {
        nextHistory.push({
          id: salaryHistoryEntryId,
          type: "monthly_salary",
          isPaid: false,
          amount: normalizeAmountString(String(Math.round(unpaidAmt * 100) / 100)),
          totalAmount: normalizeAmountString(w.amountToReceive) || "0",
          givenAmount: givenAmt > 0 ? normalizeAmountString(String(Math.round(givenAmt * 100) / 100)) : "0",
          givenPercent: givenPct > 0 ? `${givenPct}%` : "0%",
          currency: w.currencyToReceive || "dollar",
          date: w.dateToGive || todayStr,
          archivedAt: todayStr,
          work: w.currentWork || "",
          percent: w.workPercent || "",
          objectName,
          contractName: w.contractName || "",
        });
      }

      const rolledAmountReceived = w.isPaid
        ? normalizeAmountString(w.amountToReceive) || "0"
        : givenAmt > 0
          ? normalizeAmountString(String(Math.round(givenAmt * 100) / 100))
          : "0";

      return {
        ...w,
        history: nextHistory,
        amountAlreadyReceived: rolledAmountReceived,
        currencyAlreadyReceived: w.currencyToReceive || "dollar",
        dateAlreadyReceived: todayStr,
        amountToReceive: "",
        givenThisMonthAmount: "",
        givenThisMonthPercent: "",
        contractId: "",
        contractName: "",
        prevWork: w.currentWork,
        prevWorkPercent: w.workPercent,
        currentWork: "",
        currentWorkEntryId: "",
        workPercent: "",
        isPaid: false,
      };
    };

    const targetWorker = currentWorkers.find((w) => w.id === id);
    updateCurrentWorkers(
      currentWorkers.map((w) => (w.id === id ? rollWorker(w) : w)),
    );

    if (activeWorkerObjectId !== null && targetWorker?.includeInAllWorkers) {
      setWorkers((prev) =>
        prev.map((w) => (String(w.id) === String(id) ? rollWorker(w) : w)),
      );
    }
  };

  const toggleHistory = (id) => {
    setExpandedHistory((prev) =>
      prev.includes(id) ? prev.filter((hid) => hid !== id) : [...prev, id],
    );
  };

  const handleBalansClick = () => {
    setBalanceMode("add");
    setBalansQoshish(true);
  };

  const handleAddBalans = () => {
    const addAmount = parseFloat(balanceAmount || 0);
    if (!Number.isFinite(addAmount) || addAmount <= 0) return;
    saveForUndo({}, `${t("balans")}: ${t("qoshiladigan_miqdor") || "Add"}`);

    updateScopedBalanceTransactions((prev) => [{
      id: Date.now(),
      type: "add",
      amount: addAmount,
      currency: balanceCurrency,
      createdAt: new Date().toISOString(),
    }, ...prev]);

    updateScopedInitialBalance((prev) => ({
      ...prev,
      [balanceCurrency]: (parseFloat(prev[balanceCurrency]) || 0) + addAmount,
    }));

    updateScopedTotalBalance((prev) => ({
      ...prev,
      [balanceCurrency]: (parseFloat(prev[balanceCurrency]) || 0) + addAmount,
    }));

    handleBalansModalClose();
  };

  const handleSubtractBalans = () => {
    const subtractAmount = parseFloat(balanceAmount || 0);
    if (!Number.isFinite(subtractAmount) || subtractAmount <= 0) return;
    saveForUndo({}, `${t("balans")}: ${t("ayiriladigan_miqdor") || "Subtract"}`);

    updateScopedBalanceTransactions((prev) => [{
      id: Date.now(),
      type: "subtract",
      amount: subtractAmount,
      currency: balanceCurrency,
      createdAt: new Date().toISOString(),
    }, ...prev]);

    updateScopedInitialBalance((prev) => ({
      ...prev,
      [balanceCurrency]: (parseFloat(prev[balanceCurrency]) || 0) - subtractAmount,
    }));

    updateScopedTotalBalance((prev) => ({
      ...prev,
      [balanceCurrency]: (parseFloat(prev[balanceCurrency]) || 0) - subtractAmount,
    }));

    handleBalansModalClose();
  };

  const confirmEditBalanceTransaction = () => {
    if (!editingBalanceTransaction) return;
    const oldTransaction = activeBalanceTransactions.find((item) => item.id === editingBalanceTransaction.id);
    const newAmount = parseFloat(editingBalanceTransaction.amount);
    if (!oldTransaction || !Number.isFinite(newAmount) || newAmount <= 0) return;

    saveForUndo({}, t("undo_balance_transaction_edit") || "Edit balance transaction");
    adjustBalanceForTransaction(oldTransaction, -1);
    const revisedTransaction = {
      ...oldTransaction,
      originalAmount: oldTransaction.originalAmount ?? oldTransaction.amount,
      originalCurrency: oldTransaction.originalCurrency ?? oldTransaction.currency,
      amount: newAmount,
      currency: editingBalanceTransaction.currency,
      editedAt: new Date().toISOString(),
    };
    adjustBalanceForTransaction(revisedTransaction, 1);
    updateScopedBalanceTransactions((prev) => prev.map((item) => item.id === revisedTransaction.id ? revisedTransaction : item));
    setShowBalanceEditConfirm(false);
    setEditingBalanceTransaction(null);
  };

  const moveBalanceTransactionToTrash = (id) => {
    const transaction = activeBalanceTransactions.find((item) => item.id === id);
    if (!transaction) return;
    saveForUndo({}, t("undo_balance_transaction_delete") || "Delete balance transaction");
    adjustBalanceForTransaction(transaction, -1);
    updateScopedBalanceTransactions((prev) => prev.filter((item) => item.id !== id));
    updateScopedDeletedBalanceTransactions((prev) => [{ ...transaction, deletedAt: new Date().toISOString() }, ...prev]);
  };

  const restoreBalanceTransaction = (id) => {
    const transaction = activeDeletedBalanceTransactions.find((item) => item.id === id);
    if (!transaction) return;
    saveForUndo({}, t("undo_balance_transaction_restore") || "Restore balance transaction");
    adjustBalanceForTransaction(transaction, 1);
    const restoredTransaction = { ...transaction };
    delete restoredTransaction.deletedAt;
    updateScopedBalanceTransactions((prev) => [restoredTransaction, ...prev]);
    updateScopedDeletedBalanceTransactions((prev) => prev.filter((item) => item.id !== id));
  };

  const confirmPermanentlyDeleteBalanceTransaction = () => {
    updateScopedDeletedBalanceTransactions((prev) =>
      prev.filter((item) => item.id !== permanentlyDeletingBalanceId),
    );
    setPermanentlyDeletingBalanceId(null);
  };

  const confirmBalanceAction = () => {
    if (!pendingBalanceAction) return;
    if (pendingBalanceAction.type === "trash") {
      moveBalanceTransactionToTrash(pendingBalanceAction.id);
    } else if (pendingBalanceAction.type === "restore") {
      restoreBalanceTransaction(pendingBalanceAction.id);
    }
    setPendingBalanceAction(null);
  };

  const performAddOrUpdateContract = (shouldClose = false, targetObjectId = activeWorkerObjectId) => {
    const newAmount = parseFloat(balanceAmount || 0);
    if (balanceAmount.trim() === "" || !Number.isFinite(newAmount) || newAmount < 0) return;
    saveForUndo({}, t("contract_action_label") || "Contract change");

    const targetCurrency = balanceCurrency === "all" ? "dollar" : balanceCurrency;
    const baseContracts = activeContracts.filter((contract) =>
      targetObjectId === null
        ? contract.objectId == null
        : String(contract.objectId) === String(targetObjectId),
    );
    const trimmedName = contractNameInput.trim();

    let nextContracts;
    if (editingContractId !== null) {
      nextContracts = baseContracts.map((c) =>
        String(c.id) === String(editingContractId)
          ? {
              ...c,
              name: trimmedName || c.name || (t("contract_default_name") || "Shartnoma"),
              amount: newAmount,
              currency: targetCurrency,
            }
          : c,
      );
    } else {
      const nextName =
        trimmedName || `${t("contract_default_name") || "Shartnoma"} #${baseContracts.length + 1}`;
      nextContracts = [
        ...baseContracts,
        {
          id: String(Date.now()),
          name: nextName,
          amount: newAmount,
          currency: targetCurrency,
          createdAt: new Date().toISOString(),
        },
      ];
    }

    updateContractsForObject(targetObjectId, nextContracts);
    setContractNameInput("");
    setBalanceAmount("");
    setEditingContractId(null);
    setEditingContractObjectId(null);
    if (shouldClose) {
      handleBalansModalClose();
    }
  };

  const handleEditContractClick = (contract) => {
    setEditingContractId(contract.id);
    setEditingContractObjectId(
      contract.objectId !== undefined ? contract.objectId : activeWorkerObjectId,
    );
    setContractNameInput(contract.name || "");
    setBalanceAmount(String(contract.amount ?? ""));
    setBalanceCurrency(contract.currency || "dollar");
  };

  const requestContractSave = (shouldClose = false) => {
    const newAmount = parseFloat(balanceAmount || 0);
    if (balanceAmount.trim() === "" || !Number.isFinite(newAmount) || newAmount < 0) return;
    setPendingContractAction({
      type: "save",
      shouldClose,
      objectId: editingContractId !== null ? editingContractObjectId : activeWorkerObjectId,
    });
  };

  const handleDeleteContract = (contract) => {
    setPendingContractAction({
      type: "delete",
      contractId: contract.id,
      contractName: contract.name,
      objectId: contract.objectId !== undefined ? contract.objectId : activeWorkerObjectId,
    });
  };

  const confirmContractAction = () => {
    if (!pendingContractAction) return;
    const action = pendingContractAction;
    setPendingContractAction(null);
    if (action.type === "save") {
      performAddOrUpdateContract(action.shouldClose, action.objectId);
      return;
    }

    saveForUndo(
      {},
      `${t("contract_delete_label") || "Contract deletion"}: ${action.contractName || ""}`,
    );
    const baseContracts = activeContracts.filter((contract) =>
      action.objectId === null
        ? contract.objectId == null
        : String(contract.objectId) === String(action.objectId),
    );
    const nextContracts = baseContracts.filter(
      (contract) => String(contract.id) !== String(action.contractId),
    );
    updateContractsForObject(action.objectId, nextContracts);
    if (
      String(editingContractId) === String(action.contractId) &&
      String(editingContractObjectId) === String(action.objectId)
    ) {
      setEditingContractId(null);
      setEditingContractObjectId(null);
      setContractNameInput("");
      setBalanceAmount("");
    }
  };

  const handleSaveContract = () => {
    if (balanceAmount.trim() === "" && editingContractId === null) {
      handleBalansModalClose();
      return;
    }
    requestContractSave(true);
  };

  const handleUpdateBalans = () => {
    const newAmount = parseFloat(balanceAmount || 0);
    if (!Number.isFinite(newAmount) || newAmount < 0) return;
    saveForUndo({}, t("undo_balance_reset") || "Reset balance");

    const nowIso = new Date().toISOString();
    updateScopedBalanceTransactions((prev) => [
      {
        id: Date.now(),
        type: "update",
        amount: newAmount,
        currency: balanceCurrency,
        createdAt: nowIso,
      },
      ...prev,
    ]);

    const calculateExpenses = (curr) => {
      return currentWorkers.reduce((acc, worker) => {
        if (worker.currencyToReceive !== curr) {
          return acc;
        }
        const currentCost = parseFloat(worker.amountToReceive) || 0;
        const historyCost = (worker.history || []).reduce(
          (hAcc, hCurr) =>
            !hCurr.isCurrentPaymentRecord && hCurr.currency === curr
              ? hAcc + (parseFloat(hCurr.amount) || 0)
              : hAcc,
          0,
        );
        const lastMonthPaid =
          worker.currencyAlreadyReceived === curr
            ? parseFloat(worker.amountAlreadyReceived) || 0
            : 0;
        return acc + currentCost + historyCost + lastMonthPaid;
      }, 0);
    };

    if (balanceCurrency === "all") {
      const sumExpenses = calculateExpenses("sum");
      const dollarExpenses = calculateExpenses("dollar");

      updateScopedInitialBalance({
        sum: newAmount,
        dollar: newAmount,
      });

      updateScopedTotalBalance({
        sum: newAmount === 0 ? 0 : newAmount - sumExpenses,
        dollar: newAmount === 0 ? 0 : newAmount - dollarExpenses,
      });
    } else {
      const totalExpenses = calculateExpenses(balanceCurrency);

      updateScopedInitialBalance((prev) => ({
        ...prev,
        [balanceCurrency]: newAmount,
      }));

      updateScopedTotalBalance((prev) => ({
        ...prev,
        [balanceCurrency]: newAmount === 0 ? 0 : newAmount - totalExpenses,
      }));
    }

    handleBalansModalClose();
  };

  const getChartData = () => {
    const now = new Date();
    let data = [];

    // Aggregating historical and current payments
    let allPayments = [];
    const workersList = statsWorkers.length > 0 ? statsWorkers : currentWorkers;
    workersList.forEach((w) => {
      // Add current month's payment if it exists
      const currentReceived = parseFloat(w.amountAlreadyReceived);
      if (currentReceived > 0) {
        const paymentDate = w.dateAlreadyReceived ? new Date(w.dateAlreadyReceived) : new Date(w.createdAt);
        const amountInMode = currencyDisplayMode === "dollar"
          ? convertToDollar(currentReceived, w.currencyAlreadyReceived)
          : convertToSum(currentReceived, w.currencyAlreadyReceived);
        allPayments.push({
          date: isNaN(paymentDate.getTime()) ? new Date(w.createdAt) : paymentDate,
          amount: amountInMode,
          currency: w.currencyAlreadyReceived,
        });
      }
      // Add archived payments
      (w.history || []).forEach((h) => {
        const hAmount = parseFloat(h.amount);
        if (hAmount > 0) {
          const hDate = new Date(h.date);
          const amountInMode = currencyDisplayMode === "dollar"
            ? convertToDollar(hAmount, h.currency)
            : convertToSum(hAmount, h.currency);
          allPayments.push({
            date: isNaN(hDate.getTime()) ? new Date() : hDate,
            amount: amountInMode,
            currency: h.currency,
          });
        }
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

  const getCircularData = () => {
    let list;
    if (activeWorkerObjectId !== null) {
      list = currentWorkers;
    } else {
      const objectWorkers = workerObjects.flatMap((obj) => (Array.isArray(obj.workers) ? obj.workers : []));
      const objectWorkerIds = new Set(objectWorkers.map((w) => String(w.id)));
      const unassignedWorkers = currentWorkers.filter((w) => !objectWorkerIds.has(String(w.id)));
      list = [...objectWorkers, ...unassignedWorkers];
    }
    const totalCount = list.length;
    if (totalCount === 0) return { paid: 0, unpaid: 0, percent: 0 };
    const paidCount = list.filter((w) => w.isPaid).length;
    const percent = Math.round((paidCount / totalCount) * 100);
    return { paid: paidCount, unpaid: totalCount - paidCount, percent };
  };

  /* const isFormValid = activeWorkerObjectId === null
    ? Boolean(workerName.trim())
    : Boolean(
        workerName.trim() &&
        amountToReceive &&
        dateToGive &&
        amountAlreadyReceived &&
        dateAlreadyReceived
      ); */

  const isFormValid = activeWorkerObjectId === null
    ? Boolean(workerName.trim())
    : Boolean(
        workerName.trim() &&
        amountToReceive
      );
  const changeLanguage = (lng) => {
    i18n.changeLanguage(lng);
  };
  const handleAddProject = () => {
    if (!newFileName.trim()) return;
    const nextName = newFileName.trim();
    if (editingItem) {
      if (editingItem.type !== fileModalType) {
        console.error("The item type changed while its name was being edited.");
        return;
      }

      if (editingItem.type === "project") {
        setProjectFiles((items) =>
          items.map((item) =>
            String(item.id) === String(editingItem.id)
              ? { ...item, name: nextName }
              : item,
          ),
        );
      } else if (editingItem.type === "branch") {
        setOfficeBranches((items) =>
          items.map((item) =>
            String(item.id) === String(editingItem.id)
              ? { ...item, name: nextName }
              : item,
          ),
        );
      } else if (editingItem.type === "object") {
        const existingObject = workerObjects.find(
          (object) => String(object.id) === String(editingItem.id),
        );
        if (!existingObject) {
          console.error("Could not rename a worker object that no longer exists.");
          setEditingItem(null);
          setNewFileName("");
          setIsFileModalOpen(false);
          return;
        }

        const previousName = existingObject.name;
        const hasUniqueName = workerObjects.filter(
          (object) => object.name === previousName,
        ).length === 1;
        const belongsToObject = (item) =>
          String(item.workerObjectId) === String(existingObject.id) ||
          (hasUniqueName &&
            (item.workerObjectId === undefined || item.workerObjectId === null) &&
            item.objectName === previousName);
        const updateObjectWorkerHistory = (worker) => {
          if (!Array.isArray(worker.history)) return worker;
          let changed = false;
          const history = worker.history.map((item) => {
            if (!belongsToObject(item)) return item;
            changed = true;
            return { ...item, objectName: nextName };
          });
          return changed ? { ...worker, history } : worker;
        };

        setWorkerObjects((objects) =>
          objects.map((object) =>
            String(object.id) !== String(existingObject.id)
              ? object
              : {
                  ...object,
                  name: nextName,
                  workers: (Array.isArray(object.workers) ? object.workers : [])
                    .map(updateObjectWorkerHistory),
                },
          ),
        );
        setWorkers((rootWorkers) =>
          rootWorkers.map(updateObjectWorkerHistory),
        );
      }

      setNewFileName("");
      setIsFileModalOpen(false);
      setEditingItem(null);
      return;
    }

    const newItem = {
      id: Date.now(),
      name: nextName,
    };

    if (fileModalType === "project") {
      setProjectFiles([...projectFiles, newItem]);
      setActiveProjectId(newItem.id);
      setActiveBranchId(null);
      setActiveWorkerObjectId(null);
      setActiveReportSection("construction");
      setIsReportSelectionActive(true);
    } else if (fileModalType === "branch") {
      setOfficeBranches([...officeBranches, newItem]);
      setActiveBranchId(newItem.id);
      setActiveProjectId(null);
      setActiveWorkerObjectId(null);
      setActiveReportSection("office");
      setIsReportSelectionActive(true);
    } else if (fileModalType === "object") {
      setWorkerObjects([
        ...workerObjects,
        {
          ...newItem,
          workers: workers.map(createNewWorkerObjectCopy),
          totalBalance: { sum: 0, dollar: 0 },
          initialBalance: { sum: 0, dollar: 0 },
          contractAmount: { sum: 0, dollar: 0 },
          contracts: [],
          balanceTransactions: [],
          deletedBalanceTransactions: [],
        },
      ]);
      setActiveWorkerObjectId(newItem.id);
      setActiveProjectId(null);
      setActiveBranchId(null);
      setActiveReportSection("workers");
      setIsReportSelectionActive(true);
      setChartPeriod("week");
    }

    setNewFileName("");
    setIsFileModalOpen(false);
    setEditingItem(null);
  };

  const handleRequestAddProject = () => {
    if (!newFileName.trim()) return;
    if (editingItem) {
      setShowRenameConfirm(true);
      return;
    }
    handleAddProject();
  };

  const confirmDeleteProject = () => {
    if (deleteProjectId) {
      setProjectFiles(projectFiles.filter(p => p.id !== deleteProjectId));
      if (activeProjectId === deleteProjectId) {
        setActiveProjectId(null);
        setIsReportSelectionActive(false);
      }
      setDeleteProjectId(null);
    }
  };

  const hasBossAccess = (localStorage.getItem("role") === "boss" || isAssistant)
    && Boolean(username)
    && auth.currentUser?.email?.toLowerCase() === username;

  const canRestoreDeletedHistoryStats = (() => {
    if (!deleteHistoryData?.item) return false;
    const sourceWorker =
      deleteHistoryData.objectId !== null && deleteHistoryData.objectId !== undefined
        ? workerObjects
            .find((object) => String(object.id) === String(deleteHistoryData.objectId))
            ?.workers?.find((worker) => String(worker.id) === String(deleteHistoryData.workerId))
        : currentWorkers.find((worker) => String(worker.id) === String(deleteHistoryData.workerId));
    const item = deleteHistoryData.item;
    const hasRestoreData =
      item.restoreData &&
      typeof item.restoreData === "object" &&
      !Array.isArray(item.restoreData);
    return hasRestoreData || isMatchingProjectWorkStats(sourceWorker, item);
  })();

  return (
    <div className={`Hisobot ${isAssistant ? "assistant-role" : ""}`}>
      {hasBossAccess ? ( <> {/* Left sidebar open button */}
      {assistantManagerOpen && (
        <AssistantManager
          bossEmail={username}
          onClose={() => setAssistantManagerOpen(false)}
        />
      )}
      <button
        className="mobile-menu-btn"
        onClick={() => setIsSidebarOpen(true)}
      >
        <HiMenu />
      </button>

      {/* Right panel open button */}
      <button
        className="right-panel-toggle-btn"
        onClick={() => setIsRightPanelOpen(true)}
      >
        ‹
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
            {/* <p>{username}</p> */}
            <p>{isAssistant ? t("assistant_role_label") : "BOSS"}</p>
            {isOffline && (
              <div style={{ color: '#ffa500', fontSize: '10px', marginTop: '5px' }}>
                ⚠️ {t("Working Offline")}
              </div>
            )}
            {/* <Link to="/profil" onClick={() => setIsSidebarOpen(false)}>
              <h3>{t("profil")}</h3>
            </Link> */}
            <div className="calc-sidebar-btn" onClick={() => { setShowFloatingCalc(!showFloatingCalc); setIsSidebarOpen(false); }}>
              <h3>{t("Kalkulator")}</h3>
            </div>

            {(!isAssistant || assistantSections.includes("workers")) && (
            <div className={`QurilishXarajatlari ${isWorkersExpanded ? "expanded" : ""}`}>
              <h2 onClick={() => {
                if (activeReportSection !== "workers") {
                  setActiveReportSection("workers");
                  setActiveProjectId(null);
                  setActiveBranchId(null);
                  setActiveWorkerObjectId(null);
                  setIsReportSelectionActive(false);
                }
                setIsWorkersExpanded(!isWorkersExpanded);
              }}>
                {t("Ishchilar hisoboti") || "Ishchilar hisoboti"} <span>{">"}</span>
              </h2>
              <div className="project-list-container">
                {!isAssistant && (
                  <h4
                    onClick={() => {
                      setEditingItem(null);
                      setNewFileName("");
                      setFileModalType("object");
                      setIsFileModalOpen(true);
                    }}
                  >
                    + {t("ob'ekt") || "Ob'ekt"}
                  </h4>
                )}
                <div className="project-items">
                  <div
                    className={`project-sidebar-item ${activeProjectId === null && activeBranchId === null && activeWorkerObjectId === null ? "active" : ""}`}
                    onClick={() => {
                      setActiveProjectId(null);
                      setActiveBranchId(null);
                      setActiveWorkerObjectId(null);
                      setActiveReportSection("workers");
                      setIsReportSelectionActive(true);
                      setChartPeriod("week");
                      setIsSidebarOpen(false);
                    }}
                  >
                    <span className="project-name">{t("barcha_ishchilar") || "Barcha ishchilar"}</span>
                  </div>
                  {workerObjects.map((obj) => (
                    <div
                      key={obj.id}
                      className={`project-sidebar-item davomat-tooltip ${activeWorkerObjectId === obj.id ? "active" : ""}`}
                      data-tooltip={obj.name}
                      onClick={() => {
                        setActiveWorkerObjectId(obj.id);
                        setActiveProjectId(null);
                        setActiveBranchId(null);
                        setActiveReportSection("workers");
                        setIsReportSelectionActive(true);
                        setChartPeriod("week");
                        setIsSidebarOpen(false);
                      }}
                    >
                      <span className="project-name">{obj.name}</span>
                      {!isAssistant && (
                        <div className="project-sidebar-actions">
                          <button
                            type="button"
                            className="edit-project-btn"
                            title={t("tahrirlash")}
                            aria-label={t("tahrirlash")}
                            onClick={(event) => {
                              event.stopPropagation();
                              setEditingItem({ type: "object", id: obj.id });
                              setNewFileName(obj.name || "");
                              setFileModalType("object");
                              setIsFileModalOpen(true);
                            }}
                          >
                            ✎
                          </button>
                          <button
                            type="button"
                            className="delete-project-btn"
                            title={t("ochirish_btn")}
                            aria-label={t("ochirish_btn")}
                            onClick={(event) => {
                              event.stopPropagation();
                              setDeleteItemId({ type: "object", id: obj.id });
                            }}
                          >
                            🗑️
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </div>
            )}

            {(!isAssistant || assistantSections.includes("office")) && (
            <div className={`QurilishXarajatlari ${isOfficeExpanded ? "expanded" : ""}`}>
              <h2 onClick={() => {
                if (activeReportSection !== "office") {
                  setActiveReportSection("office");
                  setActiveProjectId(null);
                  setActiveBranchId(null);
                  setActiveWorkerObjectId(null);
                  setIsReportSelectionActive(false);
                }
                setIsOfficeExpanded(!isOfficeExpanded);
              }}>
                {t("o'fisxarajatlari")} <span>{">"}</span>
              </h2>
              <div className="project-list-container">
                {!isAssistant && (
                  <h4
                    onClick={() => {
                      setEditingItem(null);
                      setNewFileName("");
                      setFileModalType("branch");
                      setIsFileModalOpen(true);
                    }}
                  >
                    + {t("filial") || "Filial"}
                  </h4>
                )}
                <div className="project-items">
                  {officeBranches.map((branch) => (
                    <div
                      key={branch.id}
                      className={`project-sidebar-item davomat-tooltip ${activeBranchId === branch.id ? "active" : ""}`}
                      data-tooltip={branch.name}
                      onClick={() => {
                        setActiveBranchId(branch.id);
                        setActiveProjectId(null);
                        setActiveWorkerObjectId(null);
                        setActiveReportSection("office");
                        setIsReportSelectionActive(true);
                        setIsSidebarOpen(false);
                      }}
                    >
                      <span className="project-name">{branch.name}</span>
                      {!isAssistant && (
                        <div className="project-sidebar-actions">
                          <button
                            type="button"
                            className="edit-project-btn"
                            title={t("tahrirlash")}
                            aria-label={t("tahrirlash")}
                            onClick={(event) => {
                              event.stopPropagation();
                              setEditingItem({ type: "branch", id: branch.id });
                              setNewFileName(branch.name || "");
                              setFileModalType("branch");
                              setIsFileModalOpen(true);
                            }}
                          >
                            ✎
                          </button>
                          <button
                            type="button"
                            className="delete-project-btn"
                            title={t("ochirish_btn")}
                            aria-label={t("ochirish_btn")}
                            onClick={(event) => {
                              event.stopPropagation();
                              setDeleteItemId({ type: "branch", id: branch.id });
                            }}
                          >
                            🗑️
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </div>
            )}

            {(!isAssistant || assistantSections.includes("construction")) && (
            <div className={`QurilishXarajatlari ${isConstructionExpanded ? "expanded" : ""}`}>
              <h2 onClick={() => {
                if (activeReportSection !== "construction") {
                  setActiveReportSection("construction");
                  setActiveProjectId(null);
                  setActiveBranchId(null);
                  setActiveWorkerObjectId(null);
                  setIsReportSelectionActive(false);
                }
                setIsConstructionExpanded(!isConstructionExpanded);
              }}>
                {t("qurilishxarajatlari")} <span>{">"}</span>
              </h2>
              <div className="project-list-container">
                {!isAssistant && (
                  <h4
                    onClick={() => {
                      setEditingItem(null);
                      setNewFileName("");
                      setFileModalType("project");
                      setIsFileModalOpen(true);
                    }}
                  >
                    + {t("fayl") || "Fayl"}
                  </h4>
                )}
                <div className="project-items">
                  {projectFiles.map((project) => (
                    <div
                      key={project.id}
                      className={`project-sidebar-item davomat-tooltip ${activeProjectId === project.id ? "active" : ""}`}
                      data-tooltip={project.name}
                      onClick={() => {
                        setActiveProjectId(project.id);
                        setActiveBranchId(null);
                        setActiveWorkerObjectId(null);
                        setActiveReportSection("construction");
                        setIsReportSelectionActive(true);
                        setIsSidebarOpen(false);
                      }}
                    >
                      <span className="project-name">{project.name}</span>
                      {!isAssistant && (
                        <div className="project-sidebar-actions">
                          <button
                            type="button"
                            className="edit-project-btn"
                            title={t("tahrirlash")}
                            aria-label={t("tahrirlash")}
                            onClick={(event) => {
                              event.stopPropagation();
                              setEditingItem({ type: "project", id: project.id });
                              setNewFileName(project.name || "");
                              setFileModalType("project");
                              setIsFileModalOpen(true);
                            }}
                          >
                            ✎
                          </button>
                          <button
                            type="button"
                            className="delete-project-btn"
                            title={t("ochirish_btn")}
                            aria-label={t("ochirish_btn")}
                            onClick={(event) => {
                              event.stopPropagation();
                              setDeleteProjectId(project.id);
                            }}
                          >
                            🗑️
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </div>
            )}

            {!isAssistant && <button
              type="button"
              className="assistant-manage-button"
              onClick={() => setAssistantManagerOpen(true)}
            >
              {t("assistant_manage_button")}
            </button>}
            {!isAssistant && (
              <button
                type="button"
                className="assistant-export-button"
                onClick={handleExportCurrentPage}
                disabled={
                  activeProjectId !== null || activeBranchId !== null
                    ? !pageExporterReady
                    : activeReportSection === "workers"
                      ? !cloudLoadComplete || !isReportSelectionActive
                      : true
                }
              >
                {t("report_export_button")}
              </button>
            )}

            {!isAssistant && <div className="global-email-section" style={{ padding: "10px 0", marginBottom: "25px" }}>
              <p style={{ fontSize: "14px", color: "rgba(255,255,255,0.7)", marginBottom: "8px" }}>{t("global_worker_email") || "Ishchilar uchun umumiy email"}</p>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                
                <input
                  type="email"
                  placeholder={t("global_worker_email_placeholder") || "example@gmail.com"}
                  value={globalWorkerEmail}
                  onChange={(e) => {
                    setGlobalWorkerEmail(e.target.value);
                    if (emailError) setEmailError(false);
                  }}
                  style={{
                    width: "100%",
                    padding: "10px",
                    borderRadius: "8px",
                    border: emailError ? "1px solid #ff4d4d" : "1px solid rgba(255,255,255,0.2)",
                    background: "rgba(255,255,255,0.1)",
                    color: globalWorkerEmail ? "rgba(204, 194, 255, 0.5)" : "#fff",
                    outline: "none",
                    boxSizing: "border-box",
                    fontSize: "14px",
                    fontWeight: globalWorkerEmail ? "500" : "400"
                  }}
                />
                {emailError && (
                  <p style={{ color: "#ff4d4d", fontSize: "12px", margin: "4px 0 0 0" }}>
                    {t("email_xato") || "Email noto'g'ri kiritilgan"}
                  </p>
                )}
                <button
                  onClick={handleSaveGlobalEmail}
                  disabled={globalWorkerEmail === savedGlobalWorkerEmail || !globalWorkerEmail.trim()}
                  style={{
                    width: "100%",
                    padding: "10px 15px",
                    borderRadius: "8px",
                    border: "none",
                    background: globalWorkerEmail === savedGlobalWorkerEmail ? "rgba(0, 0, 0, 0.3)" : "rgb(146, 151, 223)",
                    color: globalWorkerEmail === savedGlobalWorkerEmail ? "rgba(255, 255, 255, 0.2)" : "#fff",
                    cursor: globalWorkerEmail === savedGlobalWorkerEmail ? "default" : "pointer",
                    fontWeight: "600",
                    whiteSpace: "nowrap",
                    fontSize: "13px",
                    transition: "all 0.3s ease",
                    border: globalWorkerEmail === savedGlobalWorkerEmail ? "1px solid rgba(255, 255, 255, 0.05)" : "none"
                  }}
                  onMouseOver={(e) => {
                    if (globalWorkerEmail !== savedGlobalWorkerEmail && globalWorkerEmail.trim()) {
                      e.target.style.opacity = "0.8";
                    }
                  }}
                  onMouseOut={(e) => {
                    if (globalWorkerEmail !== savedGlobalWorkerEmail && globalWorkerEmail.trim()) {
                      e.target.style.opacity = "1";
                    }
                  }}
                >
                  {t("saqlash") || "Saqlash"}
                </button>
              </div>
            </div>}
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
                <option className="languageOption" value={"uz"}>
                  UZ
                </option>
                <option className="languageOption" value={"ru"}>
                  RU
                </option>
                <option className="languageOption" value={"en"}>
                  EN
                </option>
              </select>
            </div>
          </div>
        </div>
      </div>

      {(isSidebarOpen || isRightPanelOpen) && (
        <div
          className="sidebar-overlay"
          onClick={() => {
            setIsSidebarOpen(false);
            setIsRightPanelOpen(false);
          }}
        ></div>
      )}

      {activeProjectId !== null ? (
        <ProjectReport
          projectId={activeProjectId}
          projectName={projectFiles.find(p => p.id === activeProjectId)?.name}
          bossEmail={isAssistant ? assistantBossEmail : username}
          dollarRate={dollarRate}
          currencyDisplayMode={currencyDisplayMode}
          readOnly={isAssistant}
          onRegisterExport={!isAssistant ? registerPageExporter : undefined}
          onBack={() => { setActiveProjectId(null); setIsReportSelectionActive(false); }}
        />
      ) : activeBranchId !== null ? ( 
        <BranchReport
          branchId={activeBranchId}
          branchName={officeBranches.find(b => b.id === activeBranchId)?.name}
          bossEmail={isAssistant ? assistantBossEmail : username}
          dollarRate={dollarRate}
          currencyDisplayMode={currencyDisplayMode}
          readOnly={isAssistant}
          onRegisterExport={!isAssistant ? registerPageExporter : undefined}
          onBack={() => { setActiveBranchId(null); setIsReportSelectionActive(false); }}
        />
      ) : 
      // !isReportSelectionActive || (isAssistant && activeReportSection !== "workers") ? (
      //   <div className="HisobotRight assistant-section-placeholder">
      //     <p>{t("report_select_file_prompt") || t("assistant_choose_branch_or_project")}</p>
      //   </div>
      // ) : 
      (
        <div className="HisobotRight">
          <div className="rightTop">
            {(!isAssistant || assistantSections.includes("workers")) && (
            <h3 className="addH3 toolbar-action" onClick={handleAddWorkerClick}>
              + {t("qo'shish")}
            </h3>
            )}
            {!isAssistant && activeWorkerObjectId !== null && (
            <h3 className="addH3 toolbar-action" onClick={handleBalansClick}>
              + {t("balans")}
            </h3>
            )}
            <div className="ql">
              <div className="qoshishLine"></div>
            </div>
            <button
              className="filter-open-btn"
              onClick={() => setIsFilterModalOpen(true)}
            >
              {t("filtrlash")}
            </button>

            {/* <div className="davomat">
              <button
                className="davomat_btn davomat-tooltip"
                data-tooltip={t("attendance_page_title")}
                aria-label={t("attendance_page_title")}
              >
                <Link to="/davomat">
                <div className="davomat_ico">
                  <SiLibreofficecalc />
                </div>
                <div className="davomt_text"> */}
                  {/* <h3 className="davomat_t">
                  {t("davomat")}
                </h3> */}
                {/* </div>
                </Link>
              </button>
            </div> */}

            {undoState && !isUndoToastDismissed && (
              <div className="undo-group desktop-undo-group">
                <button
                  className="undo-btn icon-only"
                  onClick={handleUndoClick}
                  title={t("undo_title")}
                >
                  ↩️
                </button>
                <button
                  className="undo-close-btn"
                  onClick={handleDismissUndoToast}
                  title={t("undo_dismiss_title")}
                >
                  ✕
                </button>
              </div>
            )}
          </div>

          <div className="rightBottom">
            {!cloudLoadComplete ? <Loading /> : (() => {
              let filtered = currentWorkers.filter((w) =>
                w.workerName.toLowerCase().includes(searchTerm.toLowerCase()),
              );

              if (activeFilter === "oldest") {
                filtered = [...filtered].sort(
                  (a, b) => getWorkerTimeForSort(a) - getWorkerTimeForSort(b),
                );
              } else if (activeFilter === "high") {
                filtered = [...filtered].sort(
                  (a, b) => getWorkerSalaryForSort(b) - getWorkerSalaryForSort(a),
                );
              }

              if (filtered.length === 0) {
                return (
                  <div className="no-workers">
                    <p>
                      {searchTerm
                        ? t("hisobot_no_results")
                        : t("hisobot_no_workers")}
                    </p>
                  </div>
                );
              }

              return (
                <div className="worker-list">
                  {filtered.map((worker) => {
                    const canManageWorker = !isAssistant || (
                      worker.assistantRecordId && worker.createdByEmail === username
                    );
                    const toReceiveAmount = parseAmount(worker.amountToReceive);
                    const receivedAmount = parseAmount(worker.amountAlreadyReceived);
                    const toReceiveDisplay =
                      currencyDisplayMode === "sum"
                        ? `${convertToSum(toReceiveAmount, worker.currencyToReceive).toLocaleString()} ${t("som")}`
                        : currencyDisplayMode === "dollar"
                        ? `${convertToDollar(toReceiveAmount, worker.currencyToReceive).toLocaleString()} $`
                        : `${toReceiveAmount.toLocaleString()} ${worker.currencyToReceive === "sum" ? t("som") : "$"}`;
                    const receivedDisplay =
                      currencyDisplayMode === "sum"
                        ? `${convertToSum(receivedAmount, worker.currencyAlreadyReceived).toLocaleString()} ${t("som")}`
                        : currencyDisplayMode === "dollar"
                        ? `${convertToDollar(receivedAmount, worker.currencyAlreadyReceived).toLocaleString()} $`
                        : `${receivedAmount.toLocaleString()} ${worker.currencyAlreadyReceived === "sum" ? t("som") : "$"}`;
                    return (
                    <div
                      key={worker.id}
                      className={`worker-item ${worker.isPaid ? "paid-row" : ""}`}
                      onClick={isAssistant || worker.assistantRecordId ? undefined : () => handleOpenDetail(worker)}
                    >
                      <div className="worker-item-main">
                        <div className="worker-info">
                          {activeWorkerObjectId !== null && (
                            <input
                              type="checkbox"
                              className="paid-checkbox"
                              checked={worker.isPaid}
                              onChange={() => handleTogglePaid(worker.id)}
                              onClick={(e) => e.stopPropagation()}
                              disabled={!canManageWorker}
                            />
                          )}
                          <div className="name-date">
                            {activeWorkerObjectId !== null && worker.createdByEmail && (
                              <small className="assistant-author-label">{worker.createdByEmail}</small>
                            )}
                            <h3 style={{ display: 'flex', alignItems: 'center' }}>
                              {worker.workerName}
                              <span
                                className={`worker-access-status ${worker.workerCode ? "has-access-code" : "no-access-code"}`}
                                title={worker.workerCode ? "Has Access Code" : "No Access Code"}
                                aria-label={worker.workerCode ? "Has access code" : "No access code"}
                              />
                            </h3>
                            <span>{new Date(worker.createdAt).toLocaleDateString()}</span>
                          </div>
                        </div>

                        {activeWorkerObjectId !== null && <div className="worker-values">
                            <div className="val-group-procent">
                              <p>{t("qilayotganishi")}</p>
                            {activeWorkerObjectId === null ? (
                              <div className="worker-object-work-list">
                                {[...new Set(
                                  getWorkerObjectWorkHistory(worker.id)
                                    .filter((item) => !item.isCurrent)
                                    .map((item) => item.objectName)
                                    .filter(Boolean),
                                )].map((objectName) => (
                                  <span className="worker-object-name" key={objectName}>
                                    {objectName}
                                  </span>
                                ))}
                              </div>
                            ) : (
                              <strong>
                                {worker.currentWork || t("yo'q")} ({worker.workPercent || "0%"})
                              </strong>
                            )}
                          </div>
                            <div className="val-group">
                              <p>{t("olishikerak")}:</p>
                              <strong className="to-receive">{toReceiveDisplay}</strong>
                              <span className="small-date">
                                {t("sana")}: {worker.dateToGive}
                              </span>
                              {!worker.isPaid && parseAmount(worker.givenThisMonthAmount) > 0 && (() => {
                                const givenAmt = parseAmount(worker.givenThisMonthAmount);
                                const givenDisp =
                                  currencyDisplayMode === "sum"
                                    ? `${convertToSum(givenAmt, worker.currencyToReceive).toLocaleString()} ${t("som")}`
                                    : currencyDisplayMode === "dollar"
                                    ? `${convertToDollar(givenAmt, worker.currencyToReceive).toLocaleString()} $`
                                    : `${givenAmt.toLocaleString()} ${worker.currencyToReceive === "sum" ? t("som") : "$"}`;
                                const remAmt = Math.max(0, toReceiveAmount - givenAmt);
                                const remDisp =
                                  currencyDisplayMode === "sum"
                                    ? `${convertToSum(remAmt, worker.currencyToReceive).toLocaleString()} ${t("som")}`
                                    : currencyDisplayMode === "dollar"
                                    ? `${convertToDollar(remAmt, worker.currencyToReceive).toLocaleString()} $`
                                    : `${remAmt.toLocaleString()} ${worker.currencyToReceive === "sum" ? t("som") : "$"}`;
                                const givenPctLabel =
                                  worker.givenThisMonthPercent ||
                                  (toReceiveAmount > 0 ? `${Math.round((givenAmt / toReceiveAmount) * 10000) / 100}%` : "0%");
                                return (
                                  <>
                                    <span className="small-date" style={{ color: "rgba(40, 236, 112, 0.9)" }}>
                                      {t("berilgan_qisqa")}: {givenDisp} ({givenPctLabel})
                                    </span>
                                    <span className="small-date" style={{ color: "rgba(255, 193, 7, 0.9)" }}>
                                      {t("qoldiq_oylik")}: {remDisp}
                                    </span>
                                  </>
                                );
                              })()}
                            </div>
                                <div className="val-group">
                                  <p>{t("olgansumma")}:</p>
                                  <strong className="received">{receivedDisplay}</strong>
                                  <span className="small-date">
                                    {t("olgan")}: {worker.dateAlreadyReceived}
                                  </span>
                                </div>
                        </div>}

                        <div className="worker-actions">
                          {activeWorkerObjectId !== null && !isAssistant && !worker.assistantRecordId && <>
                              <button
                                className="month-btn"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleNextMonth(worker.id);
                                }}
                                title={t("yangi_oy_sikl") || "Yangi oy/Sikl"}
                              >
                                🔄
                              </button>

                              {/* <button
                                className="addnewproject"
                                onClick={(e) => handleNewProject(e, worker.id)}
                                title={t("yangi_loyiha")}
                              >
                                <img src={NewProject} alt="NewProject" />
                              </button> */}

                              <button
                                className="history-toggle-btn"
                                style={{ position: "relative" }}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  toggleHistory(worker.id);
                                }}
                                title={t("tarixni_korish") || "Tarixni ko'rish"}
                              >
                                📜
                                {(worker.history || []).some((h) => h.type === "monthly_salary" && !h.isPaid) && (
                                  <span className="history-unpaid-badge">
                                    {(worker.history || []).filter((h) => h.type === "monthly_salary" && !h.isPaid).length}
                                  </span>
                                )}
                              </button>
                          </>}
                          {canManageWorker && <button
                            className="edit-btn"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleEditWorkerClick(worker);
                            }}
                            title={t("tahrirlash") || "Tahrirlash"}
                          >
                            ✏️
                          </button>}
                          {canManageWorker && <button
                            className="delete-btn"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDeleteWorkerClick(worker.id);
                            }}
                            title={t("o'chirish") || "O'chirish"}
                          >
                            🗑️
                          </button>}
                        </div>
                      </div>

                      {/* History Section */}
                      {expandedHistory.includes(worker.id) && (
                        <div className="history-section">
                          <h4>{t("to'lovlartarixi")}:</h4>
                          {(() => {
                            const paymentEntries = (worker.history || [])
                              .map((h, idx) => ({ h, idx }))
                              .filter(
                                ({ h }) =>
                                  h.type === "monthly_salary" ||
                                  h.type === "paid" ||
                                  h.type === "archived" ||
                                  (parseAmount(h.amount) > 0 && h.type !== "project_completed"),
                              );

                            if (paymentEntries.length === 0) {
                              return worker.isPaid && parseAmount(worker.amountToReceive) > 0 ? (
                                <div className="history-item">
                                  <span>
                                    {worker.dateToGive || new Date(worker.createdAt).toLocaleDateString()}
                                  </span>
                                  <span>
                                    {normalizeAmountString(worker.amountToReceive)}
                                    {worker.currencyToReceive === "sum" ? "so'm" : "$"}
                                  </span>
                                  <span className="h-type">{t("tolandi")}</span>
                                </div>
                              ) : (
                                <p className="no-history">{t("tarix_mavjud_emas")}</p>
                              );
                            }

                            return paymentEntries.map(({ h, idx }) => (
                              <div key={h.id || idx} className={`history-item ${h.type === "monthly_salary" ? "monthly-history-cell" : ""} ${h.type === "monthly_salary" && h.isPaid ? "history-paid-row" : ""}`}>
                                {h.type === "monthly_salary" && (
                                  <input
                                    type="checkbox"
                                    className="paid-checkbox history-paid-checkbox"
                                    checked={Boolean(h.isPaid)}
                                    onChange={() => handleToggleHistoryPaid(worker.id, idx)}
                                    onClick={(e) => e.stopPropagation()}
                                    disabled={!canManageWorker}
                                    aria-label={h.isPaid ? t("worker_paid_status") : t("worker_unpaid_status")}
                                  />
                                )}
                                <span>{h.date}</span>
                                <span>
                                  {normalizeAmountString(h.amount)}{h.currency === "sum" ? "so'm" : "$"}
                                  {h.type === "monthly_salary" && parseAmount(h.givenAmount) > 0 && (
                                    <small style={{ color: "rgba(204,194,255,0.65)", marginLeft: "6px" }}>
                                      ({t("berilgan_qisqa")}: {normalizeAmountString(h.givenAmount)}/{normalizeAmountString(h.totalAmount)})
                                    </small>
                                  )}
                                </span>
                                <span
                                  className="h-type"
                                  style={
                                    h.type === "monthly_salary"
                                      ? { color: h.isPaid ? "rgb(40, 236, 112)" : "#ff8a8a", fontWeight: 600 }
                                      : undefined
                                  }
                                >
                                  {h.type === "monthly_salary"
                                    ? (h.isPaid ? t("tolandi") : t("worker_unpaid_status"))
                                    : h.type === "archived"
                                      ? t("arxivlandi")
                                      : t("tolandi")}
                                </span>
                                <div
                                  className="history-actions"
                                  style={{
                                    display: "flex",
                                    gap: "5px",
                                    marginLeft: "auto",
                                  }}
                                >
                                  <button
                                    className="edit-btn"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setEditingHistoryData({
                                        workerId: worker.id,
                                        index: idx,
                                        ...h,
                                      });
                                    }}
                                    style={{
                                      padding: "5px",
                                      background: "none",
                                      border: "none",
                                      cursor: "pointer",
                                      fontSize: "16px",
                                    }}
                                    title={t("tahrirlash") || "Tahrirlash"}
                                  >
                                    ✏️
                                  </button>
                                  <button
                                    className="delete-btn"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setDeleteHistoryData({
                                        workerId: worker.id,
                                        index: idx,
                                      });
                                    }}
                                    style={{
                                      padding: "5px",
                                      background: "none",
                                      border: "none",
                                      cursor: "pointer",
                                      fontSize: "16px",
                                    }}
                                    title={t("o'chirish") || "O'chirish"}
                                  >
                                    🗑️
                                  </button>
                                </div>
                              </div>
                            ));
                          })()}
                        </div>
                      )}
                    </div>
                  );
                })}
                </div>
              );
            })()}
          </div>

          <div className={`rightRight ${isRightPanelOpen ? "open" : ""}`}>
            <button
              className="right-panel-close-btn"
              onClick={() => setIsRightPanelOpen(false)}
            >
              ›
            </button>
            <div className="lrLine"></div>
            <div className="statistic">
              <h2>{t("statistika")}</h2>
              <div className="statistic1">
                <h3>{t("qolganbalans")}:</h3>
                <p>{getTotalBalanceDisplay()}</p>
              </div>
              <div className="statistic2">
                <h3>{t("jamiishchilar")}:</h3>
                <p>
                  {activeWorkerObjectId === null
                    ? new Set([
                        ...workers.map((w) => String(w.id)),
                        ...workerObjects.flatMap((o) =>
                          (Array.isArray(o.workers) ? o.workers : [])
                            .filter((w) => w.includeInAllWorkers === true)
                            .map((w) => String(w.id)),
                        ),
                        ...assistantRecords.filter((r) => r.type === "worker").map((r) => String(r.id)),
                      ]).size
                    : currentWorkers.length}
                </p>
              </div>
              <div className="statistic3">
                <h3>{t("engbalandmaosh")}:</h3>
                <p>{getHighestSalaryDisplay()}</p>
              </div>
              <div className="statistic4">
                <h3>{t("jamimaoshlaruchunxarajat")}:</h3>
                <p>{getTotalExpensesDisplay()}</p>
              </div>
              <div className="statistic5">
                <h3>{t("to'lanishikerakbo'lganqoldiq")}:</h3>
                <p>{getRemainingUnpaidDisplay()}</p>
              </div>
              <div
                className="statistic6 balance-history-statistic"
                role="button"
                tabIndex={0}
                onClick={() => {
                  setBalanceHistoryTab("active");
                  setIsBalanceHistoryOpen(true);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    setBalanceHistoryTab("active");
                    setIsBalanceHistoryOpen(true);
                  }
                }}
              >
                <h3>{t("balance_last_transaction")}:</h3>
                <p>{getLastBalanceTransactionDisplay()}</p>
              </div>
              <div className="statistic7">
                <h3>{t("boshlang'ichbalans")}:</h3>
                <p>{getInitialBalanceDisplay()}</p>
              </div>
              <div
                className="statistic8 contract-summary-statistic"
                role="button"
                tabIndex={0}
                onClick={() => setIsContractListModalOpen(true)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    setIsContractListModalOpen(true);
                  }
                }}
              >
                <h3>{t("shartnoma_summasi")}:</h3>
                <p>{getContractAmountDisplay()}</p>
                <small className="contract-view-hint">
                  {t("click_to_view_contracts") || "Click to view contracts"}
                </small>
              </div>
              <div className="statistic9">
                <h3>{t("shartnoma_qoldiq")}:</h3>
                <p>{getContractRemainingDisplay()}</p>
              </div>

              <div className="linear-stats">
                <h2>{t("chiziqlistatistika")}</h2>
                <div className="chart-controls">
                  <button
                    className={chartPeriod === "day" ? "active" : ""}
                    onClick={() => setChartPeriod("day")}
                  >
                    {t("kun")}
                  </button>
                  <button
                    className={chartPeriod === "week" ? "active" : ""}
                    onClick={() => setChartPeriod("week")}
                  >
                    {t("hafta")}
                  </button>
                  <button
                    className={chartPeriod === "month" ? "active" : ""}
                    onClick={() => setChartPeriod("month")}
                  >
                    {t("oy")}
                  </button>
                  <button
                    className={chartPeriod === "year" ? "active" : ""}
                    onClick={() => setChartPeriod("year")}
                  >
                    {t("yil")}
                  </button>
                </div>
                <div className="chart-container">
                  <svg className="chart-svg" viewBox="0 0 300 150">
                    <defs>
                      <linearGradient
                        id="chartGradient"
                        x1="0%"
                        y1="0%"
                        x2="0%"
                        y2="100%"
                      >
                        <stop
                          offset="0%"
                          stopColor="rgb(86, 86, 255)"
                          stopOpacity="1"
                        />
                        <stop
                          offset="100%"
                          stopColor="rgb(204, 194, 255)"
                          stopOpacity="0.2"
                        />
                      </linearGradient>
                    </defs>
                    <path className="chart-path" d={getChartData()} />
                  </svg>
                </div>
              </div>

              <div className="circular-stats">
                <h2>{t("aylanastatistika")}</h2>
                <div className="pie-container">
                  <svg className="pie-chart" viewBox="0 0 100 100">
                    <circle
                      className="pie-bg"
                      cx="50"
                      cy="50"
                      r="40"
                      fill="transparent"
                      stroke="rgba(161, 161, 241, 0.1)"
                      strokeWidth="10"
                    />
                    <circle
                      className="pie-segment"
                      cx="50"
                      cy="50"
                      r="40"
                      fill="transparent"
                      stroke="rgb(86, 86, 255)"
                      strokeWidth="10"
                      strokeDasharray={`${getCircularData().percent * 2.51} 251.2`}
                      strokeDashoffset="0"
                      strokeLinecap="round"
                      transform="rotate(-90 50 50)"
                    />
                    <text x="50" y="55" className="pie-text">
                      {getCircularData().percent}%
                    </text>
                  </svg>
                  <div className="pie-legend">
                    <div className="legend-item">
                      <span className="dot paid"></span>
                      <span>
                        {t("to'langan")}: {getCircularData().paid}
                      </span>
                    </div>
                    <div className="legend-item">
                      <span className="dot unpaid"></span>
                      <span>
                        {t("qolgan")}: {getCircularData().unpaid}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Floating Calculator */}
      <AnimatePresence>
        {showFloatingCalc && (
          <FloatingCalculator 
            isOpen={showFloatingCalc} 
            onClose={() => setShowFloatingCalc(false)} 
          />
        )}
      </AnimatePresence>

      {/* Item Delete Confirmation Modal (Branch/Object) */}
      {deleteItemId && (
        <div className="confirm-overlay" onClick={() => setDeleteItemId(null)}>
          <div className="confirm-modal" onClick={(e) => e.stopPropagation()}>
            <div className="confirm-message">
              {t("Haqiqatdan ham o'chirishni xohlaysizmi?")}
            </div>
            <div className="confirm-buttons">
              <button className="confirm-btn confirm-cancel" onClick={() => setDeleteItemId(null)}>
                {t("bekorqilish")}
              </button>
              <button className="confirm-btn confirm-delete" onClick={() => {
                if (deleteItemId.type === 'branch') {
                  setOfficeBranches(officeBranches.filter(b => b.id !== deleteItemId.id));
                  if (activeBranchId === deleteItemId.id) {
                    setActiveBranchId(null);
                    setIsReportSelectionActive(false);
                  }
                } else if (deleteItemId.type === 'object') {
                  setWorkerObjects(workerObjects.filter(o => o.id !== deleteItemId.id));
                  if (activeWorkerObjectId === deleteItemId.id) {
                    setActiveWorkerObjectId(null);
                    setIsReportSelectionActive(false);
                  }
                }
                setDeleteItemId(null);
              }}>
                {t("o'chirish")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Logout Dialog */}
      {logoutDialog && (
        <div className="confirm-overlay" onClick={handleLogoutCancel}>
          <div className="confirm-modal" onClick={(e) => e.stopPropagation()}>
            <div className="confirm-message">
              {t("Haqiqatdan ham chiqishni xohlaysizmi?")}
            </div>
            <div className="confirm-buttons">
              <button
                className="confirm-btn confirm-cancel"
                onClick={handleLogoutCancel}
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

      {/* Add Worker Modal */}
      {addWorkerModal && (
        <div className="modal-overlay">
          <div className="modal-container" onClick={(e) => e.stopPropagation()}>
            {/* HEADER */}
            <div className="modal-header">
              <div>
                <h2>{editMode ? t("ishchini_tahrirlash") : t("ishchi_qoshish")}</h2>
                <p>
                  {editMode
                    ? t("malumotlarni_ozgartiring")
                    : t("barcha_malumotlarni_kiriting")}
                </p>
              </div>
              <button className="close-btn" onClick={handleAddWorkerModalClose}>
                ✕
              </button>
            </div>

            {/* BODY */}
            <div className="modal-body">
              {/* LEFT */}
              <div className="form-section">
                <div className="input-group">
                  <label>{t("ishchiningismi")}</label>
                  <input
                    type="text"
                    value={workerName}
                    onChange={handleWorkerNameChange}
                    placeholder={t("ism_kiriting_placeholder")}
                  />
                </div>

                <div className="input-group">
                  <label>{t("worker_code_label") || "Ishchi kodi (Parol)"}</label>
                  <input
                    type="text"
                    value={workerCode}
                    onChange={(e) => setWorkerCode(e.target.value)}
                    placeholder={t("worker_code_placeholder") || "Enter worker code"}
                  />
                </div>

                {activeWorkerObjectId !== null && (
                  <>
                {activeContracts.length > 0 && (
                  <div className="input-group">
                    <label>{t("shartnoma_tanlash") || "Qaysi shartnomadan hisoblash"}</label>
                    <select
                      value={selectedContractId}
                      onChange={(e) => handleContractSelectionChange(e.target.value)}
                    >
                      <option value="">{t("tanlang")}</option>
                      {activeContracts.map((contract) => (
                        <option key={contract.id} value={contract.id}>
                          {contract.name} ({(parseFloat(contract.amount) || 0).toLocaleString()}{" "}
                          {contract.currency === "sum" ? t("som") : "$"})
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div className="row">
                  <div className="input-group">
                    <label>{t("olishikerak")}</label>
                    <input
                      type="number"
                      value={amountToReceive}
                      onChange={(e) => handleAmountToReceiveInput(e.target.value)}
                      placeholder="0"
                    />
                  </div>

                  <div className="input-group small">
                    <label>{t("valyuta")}</label>
                    <select
                      value={currencyToReceive}
                      onChange={(e) => handleCurrencyToReceiveSelect(e.target.value)}
                    >
                      <option value="dollar">$</option>
                      <option value="sum">{t("som")}</option>
                    </select>
                  </div>
                </div>



                <div className="row">
                  <div className="input-group">
                    <label>{t("qilayotganishi")}</label>
                    <select
                      value={currentWork}
                      onChange={(e) => {
                        setCurrentWork(e.target.value);
                        setIsOtherWork(e.target.value === "Boshqasi");
                      }}
                    >
                      <option value="">{t("tanlang")}</option>
                      <option value="Dizayn">{t("dizayn")}</option>
                      <option value="Plan">{t("plan")}</option>
                      <option value="Barchasi">{t("barchasi")}</option>
                      <option value="Boshqasi">{t("Boshqasi")}</option>
                    </select>
                    {isOtherWork && (
                      <input
                        type="text"
                        className="custom-input"
                        value={customWork}
                        onChange={(e) => setCustomWork(e.target.value)}
                        placeholder={t("ish_nomi_placeholder")}
                        autoFocus
                      />
                    )}
                  </div>

                  <div className="input-group">
                    <label>{t("qilinayotganishfoizi")}</label>
                    <select
                      value={workPercent}
                      onChange={(e) => handleWorkPercentSelect(e.target.value)}
                    >
                      <option value="">{t("tanlang")}</option>
                      {["5%", "10%", "15%", "20%", "25%", "30%", "35%", "40%", "45%", "50%", "55%", "60%", "65%", "70%", "75%", "80%", "85%", "90%", "95%", "100%"].map(p => (
                        <option key={p} value={p}>{p}</option>
                      ))}
                      <option value="Boshqasi">{t("Boshqasi")}</option>
                    </select>
                    {isOtherWorkPercent && (
                      <div className="custom-input-wrapper">
                        <input
                          type="text"
                          className="custom-input percent-input"
                          value={customWorkPercent}
                          onChange={(e) => handleCustomWorkPercentInput(e.target.value)}
                          placeholder="0"
                          autoFocus
                        />
                        <span className="percent-symbol">%</span>
                      </div>
                    )}
                  </div>
                </div>

                <div className="input-group">
                  <label>{t("berishsanasi")}</label>
                  <input
                    type="date"
                    value={dateToGive}
                    onChange={(e) => setDateToGive(e.target.value)}
                  />
                </div>

                <div className="row">
                  <div className="input-group">
                    <label>
                      {t("shu_oy_berilgan") || "Bu oy berilgan summa"} ({currencyToReceive === "sum" ? t("som") : "$"})
                    </label>
                    <input
                      type="number"
                      value={givenThisMonthAmount}
                      onChange={(e) => handleGivenThisMonthAmountInput(e.target.value)}
                      placeholder="0"
                    />
                  </div>

                  <div className="input-group small">
                    <label>{t("berilgan_foiz") || "Berilgan foiz (%)"}</label>
                    <div className="custom-input-wrapper">
                      <input
                        type="number"
                        value={givenThisMonthPercent}
                        onChange={(e) => handleGivenThisMonthPercentInput(e.target.value)}
                        placeholder="0"
                        style={{ paddingRight: "26px" }}
                      />
                      <span className="percent-symbol">%</span>
                    </div>
                  </div>
                </div>
                {parseAmount(amountToReceive) > 0 && parseAmount(givenThisMonthAmount) > 0 && (
                  <div className="balance-preview-box" style={{ marginBottom: "10px" }}>
                    <span>{t("qoldiq_oylik") || "Qolgan summa"}:</span>
                    <strong>
                      {Math.max(0, parseAmount(amountToReceive) - parseAmount(givenThisMonthAmount)).toLocaleString()}{" "}
                      {currencyToReceive === "sum" ? t("som") : "$"}
                    </strong>
                  </div>
                )}

                {/* <div className="row">
                  <div className="input-group">
                    <label>{t("olgansumma")}</label>
                    <input
                      type="number"
                      value={amountAlreadyReceived}
                      onChange={(e) => setAmountAlreadyReceived(e.target.value)}
                      placeholder="0"
                    />
                  </div>

                  <div className="input-group small">
                    <label>{t("valyuta")}</label>
                    <select
                      value={currencyAlreadyReceived}
                      onChange={(e) =>
                        setCurrencyAlreadyReceived(e.target.value)
                      }
                    >
                      <option value="dollar">$</option>
                      <option value="sum">{t("som")}</option>
                    </select>
                  </div>
                </div>

                <div className="row">
                  <div className="input-group">
                    <label>{t("oxirgi_qilingan_ish") || "Oldin qilingan ish"}</label>
                    <select
                      value={prevWork}
                      onChange={(e) => {
                        setPrevWork(e.target.value);
                        setIsOtherPrevWork(e.target.value === "Boshqasi");
                      }}
                    >
                      <option value="">{t("tanlang")}</option>
                      <option value="Dizayn">{t("dizayn")}</option>
                      <option value="Plan">{t("plan")}</option>
                      <option value="Barchasi">{t("barchasi")}</option>
                      <option value="Boshqasi">{t("Boshqasi")}</option>
                    </select>
                    {isOtherPrevWork && (
                      <input
                        type="text"
                        className="custom-input"
                        value={customPrevWork}
                        onChange={(e) => setCustomPrevWork(e.target.value)}
                        placeholder={t("ish_nomi_placeholder")}
                        autoFocus
                      />
                    )}
                  </div>

                  <div className="input-group">
                    <label>{t("oxirgi_qilingan_foiz") || "Oldin qilingan foiz"}</label>
                    <select
                      value={prevWorkPercent}
                      onChange={(e) => {
                        setPrevWorkPercent(e.target.value);
                        setIsOtherPrevWorkPercent(e.target.value === "Boshqasi");
                      }}
                    >
                      <option value="">{t("tanlang")}</option>
                      {["5%", "10%", "15%", "20%", "25%", "30%", "35%", "40%", "45%", "50%", "55%", "60%", "65%", "70%", "75%", "80%", "85%", "90%", "95%", "100%"].map(p => (
                        <option key={p} value={p}>{p}</option>
                      ))}
                      <option value="Boshqasi">{t("Boshqasi")}</option>
                    </select>
                    {isOtherPrevWorkPercent && (
                      <div className="custom-input-wrapper">
                        <input
                          type="text"
                          className="custom-input percent-input"
                          value={customPrevWorkPercent}
                          onChange={(e) => setCustomPrevWorkPercent(e.target.value)}
                          placeholder="0"
                          autoFocus
                        />
                        <span className="percent-symbol">%</span>
                      </div>
                    )}
                  </div>
                </div>

                <div className="input-group">
                  <label>{t("olgansana")}</label>
                  <input
                    type="date"
                    value={dateAlreadyReceived}
                    onChange={(e) => setDateAlreadyReceived(e.target.value)}
                  />
                </div> */}


                <div className="input-group" style={{ marginTop: "10px" }}>
                  <label
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "10px",
                      cursor: "pointer",
                      userSelect: "none",
                      marginBottom: 0,
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={includeInAllWorkers}
                      onChange={(e) => setIncludeInAllWorkers(e.target.checked)}
                      style={{ width: "18px", height: "18px", cursor: "pointer", accentColor: "#6c63ff" }}
                    />
                    <span>
                      {t("include_in_all_workers") || "Barcha ishchilar sahifasiga ham qo'shish"}
                    </span>
                  </label>
                </div>

                  </>
                )}
              </div>
            </div>

            {/* FOOTER */}
            <div className="modal-footer">
              <button
                className="btn cancel"
                onClick={handleAddWorkerModalClose}
              >
                {t("bekorqilish")}
              </button>

              <button
                className={`btn add ${!isFormValid ? "disabled" : ""}`}
                onClick={isFormValid ? handleAddWorker : null}
                disabled={!isFormValid}
              >
                {editMode ? t("saqlash_btn") : t("qoshish_btn")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* EXPORT OPTIONS MODAL */}
      {isExportModalOpen && (
        <div className="modal-overlay" onClick={() => setIsExportModalOpen(false)}>
          <div className="modal-container export-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div>
                <h2>{t("excel_export_modal_title") || "Excelga eksport qilish"}</h2>
                <p>{t("excel_export_option_selected_desc") || "Faqat ochiq hisobot eksport qilinadi"}</p>
              </div>
              <button className="close-btn" onClick={() => setIsExportModalOpen(false)}>✕</button>
            </div>

            <div className="modal-body export-modal-body">
              <div className="export-option-card selected">
                <div className="export-option-info">
                  <h4>📄 {t("excel_export_option_selected") || "Tanlangan faylni eksport qilish"}</h4>
                  <p className="export-current-name">
                    {activeProjectId !== null
                      ? (projectFiles.find((project) => project.id === activeProjectId)?.name || t("fayl") || "Fayl")
                      : activeBranchId !== null
                        ? (officeBranches.find((branch) => branch.id === activeBranchId)?.name || t("filial") || "Filial")
                        : activeReportSection === "workers"
                          ? (workerObjects.find((object) => object.id === activeWorkerObjectId)?.name || t("barcha_ishchilar") || "Barcha ishchilar")
                          : t(activeReportSection === "construction" ? "qurilishxarajatlari" : "o'fisxarajatlari")}
                  </p>
                </div>
              </div>
            </div>

            <div className="modal-footer">
              <button
                type="button"
                className="btn cancel"
                onClick={() => setIsExportModalOpen(false)}
              >
                {t("bekorqilish")}
              </button>
              <button
                type="button"
                className="btn add"
                onClick={handleExecuteExport}
                disabled={isExporting}
              >
                📥 {t("excel_export_btn") || "Yuklab olish"}
              </button>
            </div>
          </div>
        </div>
      )}

      {balansQoshish && (
        <div className="modal-overlay">
          <div className="modal-container" onClick={(e) => e.stopPropagation()}>
            {/* HEADER */}
            <div className="modal-header">
              <div>
                <h2>
                  {balanceMode === "add"
                    ? (t("balans_qoshish_tab") || "Balansga qo'shish")
                    : balanceMode === "contract"
                      ? (t("shartnoma_summasi_tab") || "Shartnoma summasi")
                    : balanceMode === "subtract"
                      ? (t("balans_ayirish_tab") || "Balansdan ayirish")
                    : (t("balansyangilash") || "Balansni yangilash")}
                </h2>
                <p>
                  {balanceMode === "add"
                    ? (t("balans_qoshish_desc") || "Mavjud balans miqdoriga qo'shish")
                    : balanceMode === "contract"
                      ? (t("shartnoma_summasi_desc") || "Shartnoma summasini kiritish yoki o'zgartirish")
                    : balanceMode === "subtract"
                      ? (t("balans_ayirish_desc") || "Balansdan summa ayirish")
                    : (t("yangibalansmiqdorinikiriting") || "Yangi balans miqdorini kiriting")}
                </p>
              </div>
              <button className="close-btn" onClick={handleBalansModalClose}>
                ✕
              </button>
            </div>

            {/* BODY */}
            <div className="modal-body">
              {/* TABS FOR ADD / CONTRACT / SUBTRACT / UPDATE */}
              <div className="balance-tabs-container">
                <button
                  type="button"
                  className={`balance-tab ${balanceMode === "add" ? "active tab-add" : ""}`}
                  onClick={() => {
                    setBalanceMode("add");
                    if (balanceCurrency === "all") setBalanceCurrency("sum");
                  }}
                >
                  ➕ {t("balans_qoshish_tab") || "Balansga qo'shish"}
                </button>
                <button
                  type="button"
                  className={`balance-tab ${balanceMode === "contract" ? "active tab-contract" : ""}`}
                  onClick={() => setBalanceMode("contract")}
                >
                  📝 {t("shartnoma_summasi_tab") || "Shartnoma summasi"}
                </button>
                <button
                  type="button"
                  className={`balance-tab ${balanceMode === "subtract" ? "active tab-subtract" : ""}`}
                  onClick={() => {
                    setBalanceMode("subtract");
                    if (balanceCurrency === "all") setBalanceCurrency("sum");
                  }}
                >
                  ➖ {t("balans_ayirish_tab") || "Balansdan ayirish"}
                </button>
                <button
                  type="button"
                  className={`balance-tab ${balanceMode === "update" ? "active" : ""}`}
                  onClick={() => setBalanceMode("update")}
                >
                  🔄 {t("balans_yangilash_tab") || "Balansni yangilash"}
                </button>
              </div>

              {/* CURRENT STANDING BALANCE INFO */}
              <div className="current-balance-info-card">
                <span className="info-title">
                  {balanceMode === "contract"
                    ? (t("shartnoma_holati") || "Shartnoma holati")
                    : (t("joriy_balans") || "Joriy balans")}:
                </span>
                <div className="info-values">
                  {balanceMode === "contract" ? (
                    <>
                      <div className="info-badge">
                        <span>{t("shartnoma_summasi") || "Shartnoma"}:</span>
                        {getContractAmountDisplay()}
                      </div>
                      <div className="info-badge">
                        <span>{t("boshlang'ichbalans") || "Olingan"}:</span>
                        {getInitialBalanceDisplay()}
                      </div>
                      <div className="info-badge">
                        <span>{t("shartnoma_qoldiq") || "Qolgan"}:</span>
                        {getContractRemainingDisplay()}
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="info-badge">
                        <span>{t("boshlang'ichbalans") || "Boshlang'ich"}:</span>
                        {getInitialBalanceDisplay()}
                      </div>
                      <div className="info-badge">
                        <span>{t("qolganbalans") || "Qolgan"}:</span>
                        {getTotalBalanceDisplay()}
                      </div>
                    </>
                  )}
                </div>
              </div>

              <div className="form-section">
                {balanceMode === "contract" && (
                  <div className="input-group">
                    <label>{t("shartnoma_nomi") || "Shartnoma nomi"}</label>
                    <input
                      type="text"
                      value={contractNameInput}
                      onChange={(e) => setContractNameInput(e.target.value)}
                      placeholder={t("shartnoma_nomi_placeholder") || "Masalan: Asosiy shartnoma"}
                    />
                  </div>
                )}
                <div className="row">
                  <div className="input-group">
                    <label>
                      {balanceMode === "add"
                        ? (t("qoshiladigan_miqdor") || "Qo'shiladigan miqdor")
                        : balanceMode === "contract"
                          ? (t("shartnoma_summasi") || "Shartnoma summasi")
                        : balanceMode === "subtract"
                          ? (t("ayiriladigan_miqdor") || "Ayiriladigan miqdor")
                        : (t("balansmiqdori") || "Balans miqdori")}
                    </label>
                    <input
                      type="number"
                      value={balanceAmount}
                      onChange={(e) => {
                        const val = e.target.value;
                        setBalanceAmount(val);
                        if (balanceMode === "update" && (val === "0" || parseFloat(val) === 0)) {
                          setBalanceCurrency("all");
                        }
                      }}
                      placeholder="0"
                      autoFocus
                    />
                  </div>
                  <div className="input-group small">
                    <label>{t("valyuta")}</label>
                    <select
                      value={balanceMode === "contract" && balanceCurrency === "all" ? "dollar" : balanceCurrency}
                      onChange={(e) => setBalanceCurrency(e.target.value)}
                    >
                      {balanceMode === "update" && (
                        <option value="all">{t("barchasi") || "Barchasi"}</option>
                      )}
                      <option value="dollar">$</option>
                      <option value="sum">{t("som")}</option>
                    </select>
                  </div>
                </div>

                {balanceMode === "contract" && (
                  <div style={{ display: "flex", gap: "8px", marginBottom: "12px" }}>
                    <button
                      type="button"
                      className="btn contract"
                      style={{ flex: 1, padding: "10px 14px", borderRadius: "10px", cursor: "pointer", fontWeight: 600 }}
                      disabled={balanceAmount.trim() === "" || isNaN(parseFloat(balanceAmount)) || parseFloat(balanceAmount) < 0}
                      onClick={() => requestContractSave(false)}
                    >
                      {editingContractId
                        ? (t("saqlash_btn") || "Saqlash")
                        : `+ ${t("shartnoma_qoshish") || "Shartnoma qo'shish"}`}
                    </button>
                    {editingContractId && (
                      <button
                        type="button"
                        className="btn cancel"
                        style={{ padding: "10px 14px", borderRadius: "10px", cursor: "pointer" }}
                        onClick={() => {
                          setEditingContractId(null);
                          setEditingContractObjectId(null);
                          setContractNameInput("");
                          setBalanceAmount("");
                        }}
                      >
                        {t("bekorqilish")}
                      </button>
                    )}
                  </div>
                )}

                {/* PREVIEW OF STANDING SUM + ADDED AMOUNT */}
                {parseFloat(balanceAmount) > 0 && balanceMode === "add" && (
                  <div className="balance-preview-box">
                    <span>{t("yangi_boshlangich_balans") || "Yangi Umumiy olingan summa"}:</span>
                    <strong>
                      {((parseFloat(activeInitialBalance[balanceCurrency]) || 0) + parseFloat(balanceAmount)).toLocaleString()} {balanceCurrency === "sum" ? t("som") : "$"}
                    </strong>
                  </div>
                )}
                {balanceAmount.trim() !== "" && !isNaN(parseFloat(balanceAmount)) && parseFloat(balanceAmount) >= 0 && balanceMode === "contract" && (
                  <div className="balance-preview-box">
                    <span>{contractNameInput.trim() || (t("yangi_shartnoma_summasi") || "Yangi shartnoma summasi")}:</span>
                    <strong>
                      {parseFloat(balanceAmount).toLocaleString()}{" "}
                      {balanceCurrency === "sum" ? t("som") : "$"}
                    </strong>
                  </div>
                )}
                {balanceMode === "contract" && activeContracts.length > 0 && (
                  <div className="contracts-list-box">
                    <span className="contracts-list-title">
                      {t("shartnomalar_royxati") || "Shartnomalar ro'yxati"} ({activeContracts.length})
                    </span>
                    <div className="contracts-list-items">
                      {activeContracts.map((contract) => (
                        <div key={contract.id} className="contract-list-item">
                          <div className="contract-list-info">
                            <strong>{contract.name}</strong>
                            <span>
                              {(parseFloat(contract.amount) || 0).toLocaleString()}{" "}
                              {contract.currency === "sum" ? t("som") : "$"}
                            </span>
                          </div>
                          <div className="contract-list-actions">
                            <button
                              type="button"
                              title={t("tahrirlash")}
                              onClick={() => handleEditContractClick(contract)}
                            >
                              ✏️
                            </button>
                            <button
                              type="button"
                              title={t("o'chirish")}
                              onClick={() => handleDeleteContract(contract)}
                            >
                              🗑️
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                {parseFloat(balanceAmount) > 0 && balanceMode === "subtract" && (
                  <div className="balance-preview-box preview-subtract">
                    <span>{t("yangi_boshlangich_balans") || "Yangi Umumiy olingan summa"}:</span>
                    <strong>
                      {((parseFloat(activeInitialBalance[balanceCurrency]) || 0) - parseFloat(balanceAmount)).toLocaleString()} {balanceCurrency === "sum" ? t("som") : "$"}
                    </strong>
                  </div>
                )}
                {balanceAmount.trim() !== "" && !isNaN(parseFloat(balanceAmount)) && parseFloat(balanceAmount) >= 0 && balanceMode === "update" && (
                  <div className="balance-preview-box preview-update">
                    <span>{t("yangi_boshlangich_balans") || "Yangi Umumiy olingan summa"}:</span>
                    <strong>
                      {parseFloat(balanceAmount).toLocaleString()}{" "}
                      {balanceCurrency === "all"
                        ? (t("barchasi") || "Barchasi")
                        : balanceCurrency === "sum"
                          ? t("som")
                          : "$"}
                    </strong>
                  </div>
                )}
              </div>
            </div>

            {/* FOOTER */}
            <div className="modal-footer">
              <button className="btn cancel" onClick={handleBalansModalClose}>
                {t("bekorqilish")}
              </button>
              <button
                className={`btn ${
                  balanceMode === "add"
                    ? "add"
                    : balanceMode === "contract"
                      ? "contract"
                    : balanceMode === "subtract"
                      ? "subtract"
                    : "update"
                } ${
                  balanceMode === "contract"
                    ? ""
                    : balanceMode === "update"
                      ? (balanceAmount.trim() === "" || isNaN(parseFloat(balanceAmount)) || parseFloat(balanceAmount) < 0 ? "disabled" : "")
                      : (!(parseFloat(balanceAmount) > 0) ? "disabled" : "")
                }`}
                onClick={
                  balanceMode === "contract"
                    ? handleSaveContract
                    : balanceMode === "update"
                      ? (balanceAmount.trim() !== "" && !isNaN(parseFloat(balanceAmount)) && parseFloat(balanceAmount) >= 0
                          ? handleUpdateBalans
                          : null)
                      : (parseFloat(balanceAmount) > 0
                          ? (balanceMode === "add" ? handleAddBalans : handleSubtractBalans)
                          : null)
                }
                disabled={
                  balanceMode === "contract"
                    ? false
                    : balanceMode === "update"
                      ? (balanceAmount.trim() === "" || isNaN(parseFloat(balanceAmount)) || parseFloat(balanceAmount) < 0)
                      : !(parseFloat(balanceAmount) > 0)
                }
              >
                {balanceMode === "add"
                  ? (t("qoshish_btn") || "Qo'shish")
                  : balanceMode === "contract"
                    ? (t("saqlash") || "Saqlash")
                  : balanceMode === "subtract"
                    ? (t("balans_ayirish_tab") || "Balansdan ayirish")
                  : (t("yangilash") || "Yangilash")}
              </button>
            </div>
          </div>
        </div>
      )}
      {isContractListModalOpen && (
        <div
          className="modal-overlay contract-list-overlay"
          onClick={() => setIsContractListModalOpen(false)}
        >
          <div
            className="modal-container contract-list-modal"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-header">
              <div>
                <h2>{t("shartnomalar_royxati") || "Contracts"}</h2>
                <p>{t("shartnoma_summasi_desc") || "Contract details"}</p>
              </div>
              <button
                className="close-btn"
                onClick={() => setIsContractListModalOpen(false)}
              >
                ✕
              </button>
            </div>
            <div className="modal-body contract-list-modal-body">
              {activeContracts.length > 0 ? (
                <div className="contracts-list-items">
                  {activeContracts.map((contract) => (
                    <div
                      key={`${contract.objectId ?? "root"}-${contract.id}`}
                      className="contract-list-item"
                    >
                      <div className="contract-list-info">
                        <strong>{contract.name}</strong>
                        {contract.objectName && <small>{contract.objectName}</small>}
                        <span>
                          {(parseFloat(contract.amount) || 0).toLocaleString()}{" "}
                          {contract.currency === "sum" ? t("som") : "$"}
                        </span>
                      </div>
                      {!isAssistant && (
                        <div className="contract-list-actions">
                          <button
                            type="button"
                            title={t("tahrirlash")}
                            onClick={() => {
                              setIsContractListModalOpen(false);
                              setBalanceMode("contract");
                              setBalansQoshish(true);
                              handleEditContractClick(contract);
                            }}
                          >
                            ✏️
                          </button>
                          <button
                            type="button"
                            title={t("o'chirish")}
                            onClick={() => handleDeleteContract(contract)}
                          >
                            🗑️
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <p className="contract-list-empty">
                  {t("contracts_empty") || "No contracts yet."}
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      {isBalanceHistoryOpen && (
        <div className="modal-overlay balance-history-overlay" onClick={() => setIsBalanceHistoryOpen(false)}>
          <div className="modal-container balance-history-modal" onClick={(event) => event.stopPropagation()}>
            <div className="modal-header">
              <div>
                <h2>{t("balance_history_title")}</h2>
                <p>{t("balance_history_description")}</p>
              </div>
              <button className="close-btn" onClick={() => setIsBalanceHistoryOpen(false)}>✕</button>
            </div>
            <div className="balance-history-tabs">
              <button className={balanceHistoryTab === "active" ? "active" : ""} onClick={() => setBalanceHistoryTab("active")}>
                {t("balance_history_tab")} ({activeBalanceTransactions.length})
              </button>
              <button className={balanceHistoryTab === "trash" ? "active" : ""} onClick={() => setBalanceHistoryTab("trash")}>
                🗑️ {t("balance_trash_tab")} ({activeDeletedBalanceTransactions.length})
              </button>
            </div>
            <div className="balance-history-list">
              {(balanceHistoryTab === "active" ? activeBalanceTransactions : activeDeletedBalanceTransactions)
                .slice()
                .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
                .map((transaction) => {
                  const wasEdited = transaction.originalAmount !== undefined &&
                    (Number(transaction.originalAmount) !== Number(transaction.amount) || transaction.originalCurrency !== transaction.currency);
                  const originalDisplay = transaction.type === "update"
                    ? formatBalanceTransaction({ ...transaction, amount: transaction.originalAmount, currency: transaction.originalCurrency })
                    : `${transaction.type === "subtract" ? "−" : "+"}${parseFloat(transaction.originalAmount || 0).toLocaleString()} ${transaction.originalCurrency === "sum" ? t("som") : "$"}`;
                  return (
                    <div className="balance-history-item" key={transaction.id}>
                      <div className="balance-history-item-main">
                        <span className={`balance-transaction-type ${transaction.type}`}>
                          {transaction.type === "subtract"
                            ? t("balance_subtracted")
                            : transaction.type === "update"
                              ? (t("balansyangilash") || "Balansni yangilash")
                              : t("balance_added")}
                        </span>
                        <span className="balance-transaction-date">{new Date(transaction.createdAt).toLocaleString()}</span>
                        <div className="balance-transaction-amount">
                          {wasEdited && <del>{originalDisplay}</del>}
                          <strong>{formatBalanceTransaction(transaction)}</strong>
                        </div>
                      </div>
                      <div className="balance-history-actions">
                        {balanceHistoryTab === "active" ? (
                          <>
                            <button title={t("tahrirlash")} onClick={() => setEditingBalanceTransaction({ id: transaction.id, amount: String(transaction.amount), currency: transaction.currency })}>✏️</button>
                            <button title={t("o'chirish")} onClick={() => setPendingBalanceAction({ type: "trash", id: transaction.id })}>🗑️</button>
                          </>
                        ) : (
                          <>
                            <button title={t("balance_restore")} onClick={() => setPendingBalanceAction({ type: "restore", id: transaction.id })}>↩️</button>
                            <button title={t("balance_delete_permanently")} onClick={() => setPermanentlyDeletingBalanceId(transaction.id)}>❌</button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              {(balanceHistoryTab === "active" ? activeBalanceTransactions : activeDeletedBalanceTransactions).length === 0 && (
                <p className="balance-history-empty">{t("balance_history_empty")}</p>
              )}
            </div>
          </div>
        </div>
      )}

      {editingBalanceTransaction && (
        <div className="modal-overlay balance-edit-overlay" onClick={() => setEditingBalanceTransaction(null)}>
          <div className="modal-container balance-edit-modal" onClick={(event) => event.stopPropagation()}>
            <div className="modal-header">
              <div>
                <h2>{t("balance_edit_title")}</h2>
                <p>{t("balance_edit_description")}</p>
              </div>
              <button className="close-btn" onClick={() => setEditingBalanceTransaction(null)}>✕</button>
            </div>
            <div className="modal-body form-section">
              <div className="row">
                <div className="input-group">
                  <label>{t("summa")}</label>
                  <input type="number" min="0.01" value={editingBalanceTransaction.amount} onChange={(event) => setEditingBalanceTransaction((prev) => ({ ...prev, amount: event.target.value }))} />
                </div>
                <div className="input-group small">
                  <label>{t("valyuta")}</label>
                  <select value={editingBalanceTransaction.currency} onChange={(event) => setEditingBalanceTransaction((prev) => ({ ...prev, currency: event.target.value }))}>
                    <option value="dollar">$</option>
                    <option value="sum">{t("som")}</option>
                  </select>
                </div>
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn cancel" onClick={() => setEditingBalanceTransaction(null)}>{t("bekorqilish")}</button>
              <button className="btn add" disabled={!(parseFloat(editingBalanceTransaction.amount) > 0)} onClick={() => setShowBalanceEditConfirm(true)}>{t("saqlash_btn")}</button>
            </div>
          </div>
        </div>
      )}

      {showBalanceEditConfirm && (
        <div className="confirm-overlay balance-action-confirm" onClick={() => setShowBalanceEditConfirm(false)}>
          <div className="confirm-modal" onClick={(event) => event.stopPropagation()}>
            <div className="confirm-message">{t("balance_confirm_edit")}</div>
            <div className="confirm-buttons">
              <button className="confirm-btn confirm-cancel" onClick={() => setShowBalanceEditConfirm(false)}>{t("bekorqilish")}</button>
              <button className="confirm-btn confirm-logout" onClick={confirmEditBalanceTransaction}>{t("balance_confirm_button")}</button>
            </div>
          </div>
        </div>
      )}

      {permanentlyDeletingBalanceId !== null && (
        <div className="confirm-overlay balance-action-confirm" onClick={() => setPermanentlyDeletingBalanceId(null)}>
          <div className="confirm-modal" onClick={(event) => event.stopPropagation()}>
            <div className="confirm-message">{t("balance_confirm_permanent_delete")}</div>
            <div className="confirm-buttons">
              <button className="confirm-btn confirm-cancel" onClick={() => setPermanentlyDeletingBalanceId(null)}>{t("bekorqilish")}</button>
              <button className="confirm-btn confirm-logout" onClick={confirmPermanentlyDeleteBalanceTransaction}>{t("o'chirish")}</button>
            </div>
          </div>
        </div>
      )}

      {pendingBalanceAction && (
        <div className="confirm-overlay balance-action-confirm" onClick={() => setPendingBalanceAction(null)}>
          <div className="confirm-modal" onClick={(event) => event.stopPropagation()}>
            <div className="confirm-message">
              {pendingBalanceAction.type === "trash"
                ? t("balance_confirm_move_to_trash")
                : t("balance_confirm_restore")}
            </div>
            <div className="confirm-buttons">
              <button className="confirm-btn confirm-cancel" onClick={() => setPendingBalanceAction(null)}>
                {t("bekorqilish")}
              </button>
              <button className="confirm-btn confirm-logout" onClick={confirmBalanceAction}>
                {t("balance_confirm_button")}
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteWorkerId && (
        <div
          className="confirm-overlay"
          onClick={() => setDeleteWorkerId(null)}
        >
          <div className="confirm-modal" onClick={(e) => e.stopPropagation()}>
            <div className="confirm-message">
              {t("Haqiqatan ham ushbu ishchini o'chirmoqchimisiz?")}
              <br />
              <small style={{ color: "rgba(204,194,255,0.6)" }}>
                {/* {activeWorkerObjectId === null &&
                !isAssistant &&
                !currentWorkers.find((worker) => worker.id === deleteWorkerId)?.assistantRecordId
                  ? t("worker_delete_permanent_warning")
                  : t("Ushbu amalni bekor qilish imkoniyati bo'ladi.")} */}
                {t("Ushbu amalni bekor qilish imkoniyati bo'ladi.")}
              </small>
            </div>
            <div className="confirm-buttons">
              <button
                className="confirm-btn confirm-cancel"
                onClick={() => setDeleteWorkerId(null)}
              >
                {t("bekorqilish")}
              </button>
              <button
                className="confirm-btn confirm-logout"
                onClick={confirmDeleteWorker}
              >
                {t("o'chirish")}
              </button>
            </div>
          </div>
        </div>
      )}

      {isUndoHistoryModalOpen && (
        <div className="modal-overlay" onClick={() => setIsUndoHistoryModalOpen(false)}>
          <div className="modal-container undo-history-modal" onClick={(event) => event.stopPropagation()}>
            <div className="modal-header">
              <div>
                <h2>{t("undo_history_title") || "Undo history"}</h2>
                <p>{t("undo_history_description") || "Select an action; it and all newer actions will be undone."}</p>
              </div>
              <button className="close-btn" onClick={() => setIsUndoHistoryModalOpen(false)}>✕</button>
            </div>
            <div className="modal-body undo-history-list">
              {[...undoHistory].reverse().map((entry) => (
                <label
                  className={`undo-history-entry ${selectedUndoHistoryIds.includes(entry.id) ? "selected" : ""}`}
                  key={entry.id}
                >
                  <input
                    type="checkbox"
                    checked={selectedUndoHistoryIds.includes(entry.id)}
                    onChange={(event) => handleUndoRangeChange(entry.id, event.target.checked)}
                  />
                  <span>
                    <strong>{entry.label}</strong>
                    <small>
                      {entry.scopeName} · {new Date(entry.createdAt).toLocaleString()}
                    </small>
                  </span>
                </label>
              ))}
            </div>
            <div className="modal-footer">
              <button className="btn cancel" onClick={() => setIsUndoHistoryModalOpen(false)}>
                {t("bekorqilish")}
              </button>
              <button
                className="btn add"
                onClick={requestPerformUndo}
                disabled={selectedUndoHistoryIds.length === 0}
              >
                {t("undo_restore_selected") || "Undo selected actions"}
              </button>
            </div>
          </div>
        </div>
      )}

      {pendingContractAction && (
        <div className="confirm-overlay" onClick={() => setPendingContractAction(null)}>
          <div className="confirm-modal" onClick={(event) => event.stopPropagation()}>
            <div className="confirm-message">
              {pendingContractAction.type === "delete"
                ? (t("contract_delete_confirm") || "Delete this contract?")
                : (t("contract_save_confirm") || "Save this contract?")}
              {pendingContractAction.contractName && (
                <>
                  <br />
                  <strong>{pendingContractAction.contractName}</strong>
                </>
              )}
            </div>
            <div className="confirm-buttons">
              <button className="confirm-btn confirm-cancel" onClick={() => setPendingContractAction(null)}>
                {t("bekorqilish")}
              </button>
              <button className="confirm-btn confirm-logout" onClick={confirmContractAction}>
                {pendingContractAction.type === "delete" ? t("o'chirish") : t("saqlash_btn")}
              </button>
            </div>
          </div>
        </div>
      )}

      {showPerformUndoConfirm && (
        <div
          className="confirm-overlay"
          onClick={() => setShowPerformUndoConfirm(false)}
        >
          <div className="confirm-modal" onClick={(e) => e.stopPropagation()}>
            <div className="confirm-message">
              {t("undo_selected_confirm") || "Undo the selected action and all newer actions?"}
            </div>
            <div className="confirm-buttons">
              <button
                className="confirm-btn confirm-cancel"
                onClick={() => setShowPerformUndoConfirm(false)}
              >
                {t("yoq")}
              </button>
              <button
                className="confirm-btn confirm-logout"
                onClick={confirmPerformUndo}
              >
                {t("Ha, bekor qilish")}
              </button>
            </div>
          </div>
        </div>
      )}

      {showUndoConfirm && (
        <div
          className="confirm-overlay"
          onClick={() => setShowUndoConfirm(false)}
        >
          <div className="confirm-modal" onClick={(e) => e.stopPropagation()}>
            <div className="confirm-message">
              {t("clear_undo_confirm") || t("Ushbu amalni qaytarish imkoniyatini o'chirib tashlamoqchimisiz?")}
            </div>
            <div className="confirm-buttons">
              <button
                className="confirm-btn confirm-cancel"
                onClick={() => setShowUndoConfirm(false)}
              >
                {t("bekorqilish")}
              </button>
              <button
                className="confirm-btn confirm-logout"
                onClick={confirmDismissUndo}
              >
                {t("o'chirish")}
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteHistoryData && (
        <div
          className="confirm-overlay"
          onClick={() => setDeleteHistoryData(null)}
        >
          <div className="confirm-modal" onClick={(e) => e.stopPropagation()}>
            <div className="confirm-message">
              {canRestoreDeletedHistoryStats
                ? t("history_delete_restore_prompt")
                : t("Haqiqatan ham ushbu tarixni o'chirmoqchimisiz?")}
              <br />
              <small style={{ color: "rgba(204,194,255,0.6)" }}>
                {t("Ushbu amalni bekor qilish imkoniyati bo'ladi.")}
              </small>
            </div>
            <div className={`confirm-buttons${canRestoreDeletedHistoryStats ? " history-delete-buttons" : ""}`}>
              <button
                className="confirm-btn confirm-cancel"
                onClick={() => setDeleteHistoryData(null)}
              >
                {t("bekor_qilish_btn")}
              </button>
              {canRestoreDeletedHistoryStats ? (
                <>
                  <button
                    className="confirm-btn confirm-logout"
                    onClick={() => confirmDeleteHistory(false)}
                  >
                    {t("history_delete_only")}
                  </button>
                  <button
                    className="confirm-btn confirm-delete-restore"
                    onClick={() => confirmDeleteHistory(true)}
                  >
                    {t("history_delete_restore")}
                  </button>
                </>
              ) : (
                <button
                  className="confirm-btn confirm-logout"
                  onClick={() => confirmDeleteHistory(false)}
                >
                  {t("ochirish_btn")}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {editingHistoryData && (
        <div
          className="modal-overlay"
          onClick={() => setEditingHistoryData(null)}
        >
          <div className="modal-container" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div>
                <h2>{t("Tarixni tahrirlash")}</h2>
                <p>{t("O'zgartirishlarni kiriting")}</p>
              </div>
              <button
                className="close-btn"
                onClick={() => setEditingHistoryData(null)}
              >
                ✕
              </button>
            </div>
            <div className="modal-body">
              <div className="form-section">
                <div className="row">
                  <div className="input-group">
                    <label>{t("summa")}</label>
                    <input
                      type="number"
                      value={editingHistoryData.amount}
                      onChange={(e) =>
                        setEditingHistoryData({
                          ...editingHistoryData,
                          amount: e.target.value,
                        })
                      }
                    />
                  </div>
                  <div className="input-group small">
                    <label>{t("valyuta")}</label>
                    <select
                      value={editingHistoryData.currency}
                      onChange={(e) =>
                        setEditingHistoryData({
                          ...editingHistoryData,
                          currency: e.target.value,
                        })
                      }
                    >
                      <option value="dollar">$</option>
                      <option value="sum">{t("som")}</option>
                    </select>
                  </div>
                </div>
                <div className="input-group">
                  <label>{t("sana")}</label>
                  <input
                    type="date"
                    value={editingHistoryData.date}
                    onChange={(e) =>
                      setEditingHistoryData({
                        ...editingHistoryData,
                        date: e.target.value,
                      })
                    }
                  />
                </div>
              </div>
            </div>
            <div className="modal-footer">
              <button
                className="btn cancel"
                onClick={() => setEditingHistoryData(null)}
              >
                {t("bekor_qilish_btn")}
              </button>
              <button className="btn add" onClick={handleEditHistorySave}>
                {t("saqlash_btn")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Filter Modal for Mobile */}
      {isFilterModalOpen && (
        <div
          className="modal-overlay"
          onClick={() => setIsFilterModalOpen(false)}
        >
          <div className="modal-container" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div>
                <h2>{t("Filtrlash")}</h2>
                <p>{t("Ishchilarni izlash va saralash")}</p>
              </div>
              <button
                className="close-btn"
                onClick={() => setIsFilterModalOpen(false)}
              >
                ✕
              </button>
            </div>
            <div className="modal-body filter-modal-body">
              <div className="input-group">
                <label>{t("Qidiruv")}</label>
                <input
                  className="modal-search"
                  type="search"
                  placeholder={t("ishchini_izlash_placeholder")}
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                />
              </div>
              <div className="filter-options">
                <label>{t("Saralash turi")}</label>
                <button
                  className={`filter-btn ${activeFilter === "oldest" ? "active" : ""}`}
                  onClick={() => {
                    handleActiveFilterChange(
                      activeFilter === "oldest" ? "all" : "oldest",
                    );
                    setIsFilterModalOpen(false);
                  }}
                >
                  {t("first_added_workers")}
                </button>
                <button
                  className={`filter-btn ${activeFilter === "high" ? "active" : ""}`}
                  onClick={() => {
                    handleActiveFilterChange(activeFilter === "high" ? "all" : "high");
                    setIsFilterModalOpen(false);
                  }}
                >
                  {t("Katta oylikli ishchilar")}
                </button>
              </div>
              <div className="filter-options currency-filter-options">
                <label>{t("valyuta")}</label>
                <button
                  className={`filter-btn ${currencyDisplayMode === "sum" ? "active" : ""}`}
                  onClick={() => handleCurrencyDisplayModeChange("sum")}
                >
                  {t("currency_mode_sum_short")}
                </button>
                <button
                  className={`filter-btn ${currencyDisplayMode === "dollar" ? "active" : ""}`}
                  onClick={() => handleCurrencyDisplayModeChange("dollar")}
                >
                  {t("currency_mode_dollar_short")}
                </button>
                <button
                  className={`filter-btn ${currencyDisplayMode === "combined" ? "active" : ""}`}
                  onClick={() => handleCurrencyDisplayModeChange("combined")}
                >
                  {t("currency_mode_combined_short")}
                </button>
                {currencyDisplayMode !== "combined" && (
                  <div className="rate-row mobile-rate-row">
                    <label>{t("dollar_rate_short")}</label>
                    <div className="rate-input-wrap">
                      <input
                        type="number"
                        className="rate-input"
                        min="1"
                        inputMode="decimal"
                        aria-label={t("dollar_rate_short")}
                        value={dollarRate}
                        onChange={(e) => handleDollarRateChange(e.target.value)}
                        onBlur={handleDollarRateCommit}
                      />
                      <span>UZS / USD</span>
                    </div>
                  </div>
                )}
              </div>
              <div className="filter-options mobile-filter-actions">
                <label>{t("filter_actions") || "Actions"}</label>
                {(!isAssistant || assistantSections.includes("workers")) && (
                  <button
                    className="filter-btn"
                    onClick={() => {
                      setIsFilterModalOpen(false);
                      handleAddWorkerClick();
                    }}
                  >
                    + {t("qo'shish")}
                  </button>
                )}
                {!isAssistant && activeWorkerObjectId !== null && (
                  <button
                    className="filter-btn"
                    onClick={() => {
                      setIsFilterModalOpen(false);
                      handleBalansClick();
                    }}
                  >
                    + {t("balans")}
                  </button>
                )}
              </div>
              {!isAssistant && (
                <div className="filter-options undo-filter-options">
                  <label>{t("undo_history_title") || t("undo_title")}</label>
                  <div className="undo-group undo-filter-group">
                    <button
                      className="undo-btn"
                      onClick={handleUndoClick}
                      disabled={undoHistory.length === 0}
                    >
                      ↩️ {t("undo_history_title") || t("undo_title")}
                    </button>
                    {undoHistory.length > 0 && (
                      <button
                        className="undo-close-btn"
                        onClick={handleDismissUndoClick}
                        title={t("clear_undo_title")}
                      >
                        ✕
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Project Creation Modal */}
      {isFileModalOpen && (
        <div
          className="confirm-overlay"
          onClick={() => {
            setIsFileModalOpen(false);
            setShowRenameConfirm(false);
            setEditingItem(null);
            setNewFileName("");
          }}
        >
          <div className="confirm-modal" onClick={(e) => e.stopPropagation()}>
            <h2 className="confirm-message">
              {editingItem?.type === fileModalType
                ? t("tahrirlash")
                : fileModalType === "project"
                  ? t("Yangi fayl qo'shish")
                  : fileModalType === "branch"
                    ? t("Yangi filial qo'shish")
                    : t("Yangi ob'ekt qo'shish")}
            </h2>
            <input
              className="modal-input"
              type="text"
              placeholder={fileModalType === "project" ? t("Fayl nomi...") : 
                           fileModalType === "branch" ? t("Filial nomi...") : 
                           t("Ob'ekt nomi...")}
              value={newFileName}
              onChange={(e) => setNewFileName(e.target.value)}
              autoFocus
            />
            <div className="confirm-buttons">
              <button
                className="confirm-btn confirm-cancel"
                onClick={() => {
                  setIsFileModalOpen(false);
                  setShowRenameConfirm(false);
                  setEditingItem(null);
                  setNewFileName("");
                }}
              >
                {t("bekorqilish")}
              </button>
              <button className="confirm-btn confirm-logout" style={{ backgroundColor: 'rgba(40, 236, 112, 0.1)', borderColor: 'rgba(40, 236, 112, 0.4)', color: 'rgb(40, 236, 112)' }} onClick={handleRequestAddProject}>
                {editingItem?.type === fileModalType
                  ? t("saqlash_btn")
                  : t("qo'shish")}
              </button>
            </div>
          </div>
        </div>
      )}

      {showRenameConfirm && isFileModalOpen && editingItem && (
        <div
          className="confirm-overlay"
          onClick={() => setShowRenameConfirm(false)}
        >
          <div className="confirm-modal" onClick={(event) => event.stopPropagation()}>
            <h2 className="confirm-message">{t("sidebar_rename_confirm_title")}</h2>
            <p className="confirm-message">
              {t("sidebar_rename_confirm_message", { name: newFileName.trim() })}
            </p>
            <div className="confirm-buttons">
              <button
                className="confirm-btn confirm-cancel"
                onClick={() => setShowRenameConfirm(false)}
              >
                {t("yo'q")}
              </button>
              <button
                className="confirm-btn confirm-logout"
                style={{ backgroundColor: 'rgba(40, 236, 112, 0.1)', borderColor: 'rgba(40, 236, 112, 0.4)', color: 'rgb(40, 236, 112)' }}
                onClick={() => {
                  setShowRenameConfirm(false);
                  handleAddProject();
                }}
              >
                {t("ha")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Project Deletion Modal */}
      {deleteProjectId && (
        <div className="confirm-overlay" onClick={() => setDeleteProjectId(null)}>
          <div className="confirm-modal" onClick={(e) => e.stopPropagation()}>
            <h2 className="confirm-message">{t("Ushbu faylni o'chirmoqchimisiz?")}</h2>
            <div className="confirm-buttons">
              <button className="confirm-btn confirm-cancel" onClick={() => setDeleteProjectId(null)}>
                {t("yo'q")}
              </button>
              <button className="confirm-btn confirm-logout" onClick={confirmDeleteProject}>
                {t("ha")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* New Project Confirmation Modal */}
      {newProjectConfirmId && (
        <div className="confirm-overlay" onClick={() => setNewProjectConfirmId(null)}>
          <div className="confirm-modal" onClick={(e) => e.stopPropagation()}>
            <h2 className="confirm-message">{t("tasdiqlash_yangiprojekt")}</h2>
            <div className="confirm-buttons">
              <button className="confirm-btn confirm-cancel" onClick={() => setNewProjectConfirmId(null)}>
                {t("yo'q")}
              </button>
              <button
                className="confirm-btn confirm-logout"
                style={{ backgroundColor: 'rgba(40, 236, 112, 0.1)', borderColor: 'rgba(40, 236, 112, 0.4)', color: 'rgb(40, 236, 112)' }}
                onClick={confirmNewProject}
              >
                {t("ha")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Worker Detail Modal (About Worker) */}
      {isDetailModalOpen && selectedWorker && (
        <div className="modal-overlay" onClick={() => setIsDetailModalOpen(false)}>
          <div className="modal-container finishedworks" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: '15px' }}>
                <h2 style={{ margin: 0 }}>{selectedWorker.workerName}</h2>
                {selectedWorker.workerCode && (
                  <span style={{
                    fontSize: '0.8rem',
                    color: 'rgb(146, 151, 223)',
                    fontWeight: '600',
                    background: 'rgba(146, 151, 223, 0.15)',
                    padding: '4px 10px',
                    borderRadius: '12px',
                    marginLeft: '10px'
                  }}>
                    Password: {selectedWorker.workerCode}
                  </span>
                )}
              </div>
              <button className="close-btn" onClick={() => setIsDetailModalOpen(false)}>✕</button>
            </div>

            <div className="modal-body">
              <div className="aboutTop">
                <div className="aboutTopLeft">
                  <div className="val-group">
                    <p>{t("olishikerak")}:</p>
                    <strong className="to-receive">
                      {normalizeAmountString(selectedWorker.amountToReceive) || "0"} {selectedWorker.currencyToReceive === "sum" ? t("som") : "$"}
                    </strong>
                    <span className="small-date">{t("sana")}: {selectedWorker.dateToGive}</span>
                  </div>
                  <div className="work-field">
                    <label>{t("qilayotganishi")}:</label>
                    {(() => {
                      const currentWorkItems = getWorkerObjectWorkHistory(
                        selectedWorker.id,
                        activeWorkerObjectId,
                      ).filter((item) => item.isCurrent);

                      if (activeWorkerObjectId === null && currentWorkItems.length > 0) {
                        return (
                          <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
                            {currentWorkItems.map((item, idx) => (
                              <div key={`${item.workerObjectId ?? "obj"}-${idx}`}>
                                <span style={{ color: "#fff", fontWeight: "600" }}>
                                  {item.work} ({item.percent || "0%"})
                                </span>
                                {item.objectName && (
                                  <small style={{ display: 'block', fontWeight: '400', fontSize: '11px', color: 'rgba(146,151,223,0.85)', marginTop: '1px' }}>
                                    {item.objectName}
                                  </small>
                                )}
                              </div>
                            ))}
                          </div>
                        );
                      }

                      const objectWork = getWorkerObjectCurrentWork(selectedWorker.id);
                      const currentWork = selectedWorker.currentWork || objectWork?.work;
                      const objectName = objectWork?.objectName || getWorkerObjectName(selectedWorker.id);
                      return (
                        <>
                          <span style={{ color: "#fff", fontWeight: "600" }}>{currentWork || t("yo'q")}</span>
                          {objectName && (
                            <small style={{ display: 'block', fontWeight: '400', fontSize: '11px', color: 'rgba(146,151,223,0.85)', marginTop: '2px' }}>
                              {objectName}
                            </small>
                          )}
                        </>
                      );
                    })()}
                  </div>
                  <div className="work-field">
                    <label>{t("qilinayotganishfoizi")}:</label>
                    <strong className="progress-text">{selectedWorker.workPercent || "0%"}</strong>
                  </div>
                </div>

                <div className="aboutTopRight">
                  <div className="val-group">
                    <p>{t("olgansumma")}:</p>
                    <strong className="received">
                      {normalizeAmountString(selectedWorker.amountAlreadyReceived) || "0"} {selectedWorker.currencyAlreadyReceived === "sum" ? t("som") : "$"}
                    </strong>
                    <span className="small-date">{t("olgan")}: {selectedWorker.dateAlreadyReceived}</span>
                  </div>
                  <div className="work-field">
                    <label>{t("oldin_qilingan_ish")}:</label>
                    <span style={{ color: "#fff", fontWeight: "600" }}>{selectedWorker.prevWork || t("yo'q")}</span>
                  </div>
                  <div className="work-field">
                    <label>{t("oldin_qilingan_foiz")}:</label>
                    <strong className="progress-text">{selectedWorker.prevWorkPercent || "0%"}</strong>
                  </div>
                </div>
              </div>

              {(() => {
                const currentWorkItems = getWorkerObjectWorkHistory(
                  selectedWorker.id,
                  activeWorkerObjectId,
                ).filter((item) => item.isCurrent);
                const displayedCurrentWork =
                  selectedWorker.currentWork || currentWorkItems[0]?.work;
                const detailMediaWork =
                  currentWorkItems.find((item) => item.work === displayedCurrentWork) ||
                  currentWorkItems[0] ||
                  (activeWorkerObjectId === null && displayedCurrentWork
                    ? {
                        id: getCurrentWorkEntryId(
                          selectedWorker.id,
                          null,
                          displayedCurrentWork,
                          selectedWorker.currentWorkEntryId,
                        ),
                        work: displayedCurrentWork,
                        isCurrent: true,
                      }
                    : null);
                return (
                  <CompletedWorkMediaGallery
                    work={detailMediaWork}
                    works={activeWorkerObjectId === null ? currentWorkItems : undefined}
                    ownerUid={auth.currentUser?.uid}
                    workerId={selectedWorker.id}
                    bossEmail={username}
                  />
                );
              })()}

              <div className="aboutBottom">
                <h3>{t("loyiha_tarixi")}</h3>
                <div className="project-history-list">
                  {(() => {
                    if (activeWorkerObjectId === null) {
                      const rootHistory = (Array.isArray(selectedWorker.history)
                        ? selectedWorker.history
                        : [])
                        .map((item, historyIndex) => ({
                          ...item,
                          historyIndex,
                          workerObjectId: null,
                        }))
                        .filter(
                          (item) =>
                            item.type === "project_completed" || item.type === "archived",
                        );
                      /* const completedHistory = [
                        ...rootHistory,
                        ...getWorkerObjectWorkHistory(selectedWorker.id),
                      ].filter((item) => !item.isCurrent); */
                      const completedHistory = [
                        ...rootHistory,
                        ...getWorkerObjectWorkHistory(selectedWorker.id),
                      ];

                      if (completedHistory.length === 0) {
                        return <p className="no-history">{t("tarix_mavjud_emas")}</p>;
                      }

                      return completedHistory.slice().reverse().map((item, index) => (
                        <div
                          key={`${item.workerObjectId ?? "root"}-${item.id || item.historyIndex || index}`}
                          className="project-history-item"
                          role="button"
                          tabIndex={0}
                          aria-label={t("completed_work_attach_files")}
                          onClick={(event) => {
                            if (event.target.closest?.("button")) return;
                            openCompletedWorkAttachments(
                              selectedWorker.id,
                              item,
                              item.historyIndex,
                              item.workerObjectId,
                            );
                          }}
                          onKeyDown={(event) =>
                            handleCompletedWorkCardKeyDown(
                              event,
                              selectedWorker.id,
                              item,
                              item.workerObjectId,
                            )
                          }
                        >
                          <div className="history-main">
                            <div className="history-text">
                              <strong>{item.work || t("noma'lum_ish")}</strong>
                              <span>{item.percent || "100%"}</span>
                              <span className="worker-object-name">
                                {item.objectName || t("barcha_ishchilar")}
                              </span>
                            </div>
                            {!isAssistant && (
                              <button
                                type="button"
                                className="work-attachment-button"
                                onClick={() =>
                                  openCompletedWorkAttachments(
                                    selectedWorker.id,
                                    item,
                                    item.historyIndex,
                                    item.workerObjectId,
                                    "upload",
                                  )
                                }
                                title={t("completed_work_attach_files")}
                                aria-label={t("completed_work_attach_files")}
                              >
                                +
                              </button>
                            )}
                          </div>
                          {item.date && (
                            <div className="history-details">
                              <small>{item.date}</small>
                            </div>
                          )}
                          {/* <CompletedWorkMediaGallery
                            work={item}
                            ownerUid={auth.currentUser?.uid}
                            workerId={selectedWorker.id}
                            bossEmail={username}
                            compact
                          /> */}
                        </div>
                      ));
                    }

                    const objectHistory = getWorkerObjectWorkHistory(
                      selectedWorker.id,
                      activeWorkerObjectId,
                    );

                    if (objectHistory.length === 0) {
                      return <p className="no-history">{t("tarix_mavjud_emas")}</p>;
                    }

                    return objectHistory.slice().reverse().map((item, index) => (
                      <div
                        key={`${item.workerObjectId}-${item.id || item.date || "work"}-${item.historyIndex ?? index}`}
                        className="project-history-item"
                        role="button"
                        tabIndex={0}
                        aria-label={t("completed_work_attach_files")}
                        onClick={(event) => {
                          if (event.target.closest?.("button")) return;
                          openCompletedWorkAttachments(
                            selectedWorker.id,
                            item,
                            item.historyIndex,
                            activeWorkerObjectId,
                          );
                        }}
                        onKeyDown={(event) =>
                          handleCompletedWorkCardKeyDown(
                            event,
                            selectedWorker.id,
                            item,
                            activeWorkerObjectId,
                          )
                        }
                      >
                        <div className="history-main">
                          <div className="history-text">
                            <strong>
                              {item.work || t("noma'lum_ish")}
                            </strong>
                            <span>{item.percent || "100%"}</span>
                            <span className="worker-object-name">{item.objectName}</span>
                          </div>
                          <div className="project-history-actions">
                            {!isAssistant && (
                              <button
                                type="button"
                                className="work-attachment-button"
                                onClick={() =>
                                  openCompletedWorkAttachments(
                                    selectedWorker.id,
                                    item,
                                    item.historyIndex,
                                    activeWorkerObjectId,
                                    "upload",
                                  )
                                }
                                title={t("completed_work_attach_files")}
                                aria-label={t("completed_work_attach_files")}
                              >
                                +
                              </button>
                            )}
                            {!item.isCurrent && !isAssistant && (
                              <button
                                className="delete-history-btn"
                                onClick={() =>
                                  handleDeleteHistoryProject(
                                    selectedWorker.id,
                                    item.historyIndex,
                                    activeWorkerObjectId,
                                    item,
                                  )
                                }
                                title={t("ochirish_btn")}
                              >
                                ✕
                              </button>
                            )}
                          </div>
                        </div>
                        <div className="history-details">
                          {item.date && <small>{item.date}</small>}
                        </div>
                        {/* <CompletedWorkMediaGallery
                          work={item}
                          ownerUid={auth.currentUser?.uid}
                          workerId={selectedWorker.id}
                          bossEmail={username}
                          compact
                        /> */}
                      </div>
                    ));
                  })()}
                </div>
              </div>
            </div>

            <div className="modal-footer">
              <button
                className="btn edit"
                onClick={() => {
                  setIsDetailModalOpen(false);
                  handleEditWorkerClick(selectedWorker);
                }}
              >
                {t("tahrirlash")}
              </button>
              <button className="btn cancel" onClick={() => setIsDetailModalOpen(false)}>
                {t("yopish")}
              </button>
            </div>
          </div>
        </div>
      )}

      {selectedCompletedWork &&
        createPortal(
        <div
          className="completed-work-attachment-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closeCompletedWorkAttachmentManager();
          }}
        >
          <section
            className="completed-work-attachment-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="completed-work-attachment-title"
          >
            <header className="completed-work-attachment-header">
              <div>
                <h2 id="completed-work-attachment-title">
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
                disabled={
                  isUploadingCompletedWorkFiles || Boolean(deletingCompletedWorkAttachmentId)
                }
                onClick={closeCompletedWorkAttachmentManager}
                aria-label={t("yopish")}
              >
                ×
              </button>
            </header>

            <div className="completed-work-attachment-body">
              <div className="completed-work-attachment-section">
                <h3>{t("completed_work_attachment_existing")}</h3>
                {selectedCompletedWork.attachments.length ? (() => {
                  const mediaAttachments = selectedCompletedWork.attachments.filter(
                    isCompletedWorkMediaAttachment,
                  );
                  const documentAttachments = selectedCompletedWork.attachments.filter(
                    (attachment) => !isCompletedWorkMediaAttachment(attachment),
                  );
                  const ownerUid = auth.currentUser?.uid;
                  return (
                    <>
                      {mediaAttachments.length > 0 && (
                        <div className="worker-completed-work-media-grid">
                          {mediaAttachments.map((attachment, index) => {
                            const type = getCompletedWorkAttachmentType(attachment);
                            const media = loadedCompletedWorkMedia.find(
                              (item) => item.attachment === attachment,
                            );
                            const key =
                              attachment.localId ||
                              attachment.id ||
                              `${attachment.name || "media"}-${index}`;
                            const canDelete = Boolean(
                              !isAssistant &&
                                ownerUid &&
                                (attachment.localId?.startsWith(`${ownerUid}:`) ||
                                  (attachment.storageType === "backend" && attachment.id)),
                            );
                            return (
                              <article className="worker-completed-work-media-card" key={key}>
                                <div className="worker-completed-work-media-frame">
                                  {!media ? (
                                    <div className="worker-completed-work-media-loading" />
                                  ) : media.unavailable ? (
                                    <p className="worker-completed-work-media-error">
                                      {t("completed_work_attachment_local_only")}
                                    </p>
                                  ) : media.error ? (
                                    <p className="worker-completed-work-media-error">
                                      {t("completed_work_attachment_backend_failed")}
                                    </p>
                                  ) : type.startsWith("image/") ? (
                                    <button
                                      type="button"
                                      className="worker-completed-work-media-open"
                                      onClick={() => {
                                        setSelectedCompletedWorkAttachmentPreview({
                                          attachment,
                                          objectUrl: media.objectUrl,
                                        });
                                        setIsCompletedWorkImageLightboxOpen(true);
                                      }}
                                      aria-label={attachment.name}
                                      title={attachment.name}
                                    >
                                      <img src={media.objectUrl} alt={attachment.name} />
                                    </button>
                                  ) : (
                                    <video
                                      src={media.objectUrl}
                                      controls
                                      preload="metadata"
                                      playsInline
                                      aria-label={attachment.name}
                                    >
                                      {t("completed_work_attachment_preview_unsupported")}
                                    </video>
                                  )}
                                </div>
                                <div className="worker-completed-work-media-caption">
                                  <span title={attachment.name}>{attachment.name}</span>
                                  {canDelete && (
                                    <button
                                      type="button"
                                      className="completed-work-attachment-chip-delete"
                                      disabled={Boolean(deletingCompletedWorkAttachmentId)}
                                      onClick={(event) => {
                                        event.stopPropagation();
                                        handleRequestDeleteCompletedWorkAttachment(attachment);
                                      }}
                                      title={t("completed_work_attachment_delete")}
                                      aria-label={`${t("completed_work_attachment_delete")} ${attachment.name}`}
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
                      {renderCompletedWorkAttachments(documentAttachments)}
                    </>
                  );
                })() : (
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

              {selectedCompletedWorkAttachmentPreview &&
                !selectedCompletedWorkAttachmentPreview.attachment.type?.startsWith("image/") &&
                !selectedCompletedWorkAttachmentPreview.attachment.type?.startsWith("video/") && (
                <section className="completed-work-attachment-preview">
                  <div className="completed-work-attachment-preview-header">
                    <h3 title={selectedCompletedWorkAttachmentPreview.attachment.name}>
                      {selectedCompletedWorkAttachmentPreview.attachment.name}
                    </h3>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedCompletedWorkAttachmentPreview(null);
                        setIsCompletedWorkImageLightboxOpen(false);
                      }}
                      aria-label={t("yopish")}
                    >
                      ×
                    </button>
                  </div>
                  {selectedCompletedWorkAttachmentPreview.attachment.type?.startsWith(
                    "image/",
                  ) ? (
                    <>
                      <div
                        className="completed-work-attachment-image-stage"
                        onClick={() => setIsCompletedWorkImageLightboxOpen(true)}
                      >
                        <img
                          className="completed-work-attachment-preview-image"
                          src={selectedCompletedWorkAttachmentPreview.objectUrl}
                          alt={selectedCompletedWorkAttachmentPreview.attachment.name}
                        />
                      </div>
                    </>
                  ) : selectedCompletedWorkAttachmentPreview.attachment.type?.startsWith(
                      "video/",
                    ) ? (
                    <video
                      className="completed-work-attachment-preview-video"
                      src={selectedCompletedWorkAttachmentPreview.objectUrl}
                      controls
                      preload="metadata"
                    >
                      {t("completed_work_attachment_preview_unsupported")}
                    </video>
                  ) : selectedCompletedWorkAttachmentPreview.attachment.type ===
                    "application/pdf" ? (
                    <iframe
                      className="completed-work-attachment-preview-pdf"
                      src={selectedCompletedWorkAttachmentPreview.objectUrl}
                      title={selectedCompletedWorkAttachmentPreview.attachment.name}
                    />
                  ) : (
                    <div className="completed-work-attachment-preview-download">
                      <p>{t("completed_work_attachment_preview_unsupported")}</p>
                      <a
                        href={selectedCompletedWorkAttachmentPreview.objectUrl}
                        download={selectedCompletedWorkAttachmentPreview.attachment.name}
                      >
                        {t("completed_work_attachment_download")}
                      </a>
                    </div>
                  )}
                </section>
              )}

              {completedWorkAttachmentMode === "upload" && !isAssistant && (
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
                      onChange={handleCompletedWorkFileSelection}
                      disabled={
                        isUploadingCompletedWorkFiles ||
                        Boolean(deletingCompletedWorkAttachmentId) ||
                        !isAttachmentApiConfigured()
                      }
                    />
                    <span className="completed-work-attachment-picker-icon">+</span>
                    <span>
                      <strong>{t("completed_work_attachment_choose")}</strong>
                      <small>{t("completed_work_attachment_limit")}</small>
                    </span>
                  </label>

                  {selectedCompletedWorkFiles.length > 0 && (
                    <div className="completed-work-selected-files">
                      {selectedCompletedWorkFiles.map((file, index) => (
                        <div className="completed-work-selected-file" key={`${file.name}-${index}`}>
                          <span className="completed-work-selected-file-name" title={file.name}>
                            {file.name}
                          </span>
                          <small>{(file.size / (1024 * 1024)).toFixed(1)} MB</small>
                          {!isUploadingCompletedWorkFiles && !deletingCompletedWorkAttachmentId && (
                            <button
                              type="button"
                              onClick={() =>
                                setSelectedCompletedWorkFiles((files) =>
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

              {completedWorkUploadError && (
                <p className="completed-work-attachment-error" role="alert">
                  {completedWorkUploadError}
                </p>
              )}

              {isUploadingCompletedWorkFiles && (
                <div
                  className="completed-work-upload-progress"
                  role="progressbar"
                  aria-valuemin="0"
                  aria-valuemax="100"
                  aria-valuenow={completedWorkUploadProgress}
                  aria-label={t("completed_work_attachment_uploading")}
                >
                  <div>
                    <span>{t("completed_work_attachment_uploading")}</span>
                    <span>{completedWorkUploadProgress}%</span>
                  </div>
                  <div className="completed-work-upload-progress-track">
                    <span style={{ width: `${completedWorkUploadProgress}%` }} />
                  </div>
                </div>
              )}
            </div>

            <footer className="completed-work-attachment-footer">
              <button
                type="button"
                className="completed-work-attachment-cancel"
                disabled={
                  isUploadingCompletedWorkFiles || Boolean(deletingCompletedWorkAttachmentId)
                }
                onClick={closeCompletedWorkAttachmentManager}
              >
                {t("yopish")}
              </button>
              {completedWorkAttachmentMode === "upload" && !isAssistant && (
                <button
                  type="button"
                  className="completed-work-attachment-save"
                  disabled={
                    !selectedCompletedWorkFiles.length ||
                    isUploadingCompletedWorkFiles ||
                    Boolean(deletingCompletedWorkAttachmentId) ||
                    !isAttachmentApiConfigured()
                  }
                  onClick={handleUploadCompletedWorkFiles}
                >
                  {isUploadingCompletedWorkFiles
                    ? t("completed_work_attachment_uploading")
                    : t("completed_work_attachment_upload")}
                </button>
              )}
            </footer>
          </section>
        </div>,
        document.body,
      )}
      {completedWorkAttachmentDeleteConfirmation &&
        createPortal(
          <div
            className="completed-work-attachment-confirm-overlay"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) {
                setCompletedWorkAttachmentDeleteConfirmation(null);
              }
            }}
          >
            <section
              className="completed-work-attachment-confirm-dialog"
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="completed-work-attachment-confirm-title"
              aria-describedby="completed-work-attachment-confirm-message"
              onMouseDown={(event) => event.stopPropagation()}
            >
              <div className="completed-work-attachment-confirm-icon" aria-hidden="true">
                !
              </div>
              <h3 id="completed-work-attachment-confirm-title">
                {t("completed_work_attachment_delete")}
              </h3>
              <p id="completed-work-attachment-confirm-message">
                {t("completed_work_attachment_delete_confirm")}
              </p>
              <p className="completed-work-attachment-confirm-filename">
                {completedWorkAttachmentDeleteConfirmation.name}
              </p>
              <div className="completed-work-attachment-confirm-actions">
                <button
                  type="button"
                  onClick={() => setCompletedWorkAttachmentDeleteConfirmation(null)}
                >
                  {t("Cancel")}
                </button>
                <button
                  type="button"
                  className="is-danger"
                  onClick={() =>
                    handleDeleteCompletedWorkAttachment(
                      completedWorkAttachmentDeleteConfirmation,
                    )
                  }
                >
                  {t("Delete")}
                </button>
              </div>
            </section>
          </div>,
          document.body,
        )}
      {isCompletedWorkImageLightboxOpen &&
        selectedCompletedWorkAttachmentPreview &&
        createPortal(
          <div
            className="completed-work-image-lightbox"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) {
                setIsCompletedWorkImageLightboxOpen(false);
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
                onClick={() => setIsCompletedWorkImageLightboxOpen(false)}
                aria-label={t("yopish")}
              >
                ×
              </button>
              <img
                src={selectedCompletedWorkAttachmentPreview.objectUrl}
                alt={selectedCompletedWorkAttachmentPreview.attachment.name}
              />
            </div>
          </div>,
          document.body,
        )}
      </> ) : null}
    </div>
  );
}

export default Hisobot;