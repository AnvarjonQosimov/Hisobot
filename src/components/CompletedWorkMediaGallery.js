import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import {
  getCompletedWorkAttachmentUrl,
  getCompletedWorkEntryId,
  isAttachmentApiConfigured,
  listCompletedWorkAttachments,
} from "../utils/completedWorkAttachments";

const EMPTY_ATTACHMENTS = [];

const getAttachmentName = (attachment) => {
  if (typeof attachment === "object" && attachment) {
    return attachment.name || attachment.fileName || attachment.filename || "Attachment";
  }
  const rawUrl =
    typeof attachment === "string"
      ? attachment
      : typeof attachment?.url === "string"
        ? attachment.url
        : "";
  if (!rawUrl) return "Attachment";
  try {
    return decodeURIComponent(new URL(rawUrl).pathname.split("/").filter(Boolean).pop() || "");
  } catch (error) {
    return rawUrl.split("/").pop()?.split("?")[0] || "Attachment";
  }
};

const getAttachmentType = (attachment) => {
  if (attachment?.type || attachment?.contentType) {
    return attachment.type || attachment.contentType;
  }
  const filename = getAttachmentName(attachment).toLowerCase();
  if (/\.(png|jpe?g|gif|webp|bmp|svg)$/.test(filename)) return "image/*";
  if (/\.(mp4|webm|mov|m4v)$/.test(filename)) return "video/*";
  return "";
};

const isMediaAttachment = (attachment) => {
  const type = getAttachmentType(attachment);
  return type.startsWith("image/") || type.startsWith("video/");
};

const getWorkEntryId = (work, workerId) => {
  if (work?.id) return String(work.id);
  if (work?.isCurrent) {
    return getCompletedWorkEntryId(workerId, {
      work: work.work,
      objectName: `current:${String(work.workerObjectId ?? "root")}`,
      percent: "",
    });
  }
  return getCompletedWorkEntryId(workerId, work || {});
};

export default function CompletedWorkMediaGallery({
  work,
  ownerUid,
  workerId,
  bossEmail,
  compact = false,
}) {
  const { t } = useTranslation();
  const [media, setMedia] = useState([]);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [lightboxItem, setLightboxItem] = useState(null);
  const attachments = Array.isArray(work?.attachments) ? work.attachments : EMPTY_ATTACHMENTS;
  const entryId = getWorkEntryId(work, workerId);

  useEffect(() => {
    if (!lightboxItem) return undefined;
    const handleKeyDown = (event) => {
      if (event.key === "Escape") setLightboxItem(null);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [lightboxItem]);

  useEffect(() => {
    let cancelled = false;
    const objectUrls = [];

    setMedia([]);
    setErrorMessage("");
    const localMedia = attachments.filter(isMediaAttachment);
    const hasWorkIdentity = Boolean(work?.work || work?.date || localMedia.length > 0);
    if (
      !hasWorkIdentity ||
      !ownerUid ||
      workerId === undefined ||
      workerId === null ||
      !bossEmail ||
      (!isAttachmentApiConfigured() && localMedia.length === 0)
    ) {
      setLoading(false);
      return undefined;
    }

    setLoading(true);
    const loadMedia = async () => {
      try {
        let workAttachments = attachments;
        if (isAttachmentApiConfigured()) {
          const serverAttachments = await listCompletedWorkAttachments({
            ownerUid,
            workerId,
            entryId,
            bossEmail,
          });
          const attachmentsById = new Map(
            attachments
              .filter((attachment) => attachment?.id)
              .map((attachment) => [attachment.id, attachment]),
          );
          serverAttachments.forEach((attachment) => {
            attachmentsById.set(attachment.id, attachment);
          });
          workAttachments = [
            ...attachments.filter((attachment) => !attachment?.id),
            ...attachmentsById.values(),
          ];
        }

        const mediaAttachments = workAttachments.filter(isMediaAttachment);
        const loadedMedia = await Promise.all(
          mediaAttachments.map(async (attachment) => {
            try {
              const objectUrl = await getCompletedWorkAttachmentUrl(attachment, ownerUid, {
                workerId,
                entryId,
                bossEmail,
              });
              objectUrls.push(objectUrl);
              return { attachment, objectUrl };
            } catch (error) {
              console.error("Could not load inline work media:", error);
              return { attachment, error: true };
            }
          }),
        );

        if (cancelled) {
          objectUrls.forEach((objectUrl) => {
            if (objectUrl.startsWith("blob:")) URL.revokeObjectURL(objectUrl);
          });
          return;
        }
        setMedia(loadedMedia);
      } catch (error) {
        console.error("Could not list inline work media:", error);
        if (!cancelled) setErrorMessage(t("completed_work_attachment_load_failed"));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    loadMedia();
    return () => {
      cancelled = true;
      objectUrls.forEach((objectUrl) => {
        if (objectUrl.startsWith("blob:")) URL.revokeObjectURL(objectUrl);
      });
    };
  }, [attachments, bossEmail, entryId, ownerUid, t, work?.date, work?.work, workerId]);

  if ((!work?.work && !work?.date && media.length === 0) || (!loading && !errorMessage && media.length === 0)) {
    return null;
  }

  return (
    <section
      className={`completed-work-inline-media${compact ? " is-compact" : ""}`}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      {!compact && <h3>{t("completed_work_attachment_existing")}</h3>}
      {loading && media.length === 0 && (
        <div className="completed-work-inline-media-loading" aria-hidden="true" />
      )}
      {errorMessage && (
        <p className="completed-work-inline-media-error" role="alert">
          {errorMessage}
        </p>
      )}
      {media.length > 0 && (
        <div className="completed-work-inline-media-grid">
          {media.map(({ attachment, objectUrl, error }, index) => {
            const name = getAttachmentName(attachment);
            const type = getAttachmentType(attachment);
            const key = attachment?.id || attachment?.localId || `${name}-${index}`;
            return (
              <article className="completed-work-inline-media-card" key={key}>
                {error ? (
                  <p className="completed-work-inline-media-error" role="alert">
                    {t("completed_work_attachment_load_failed")}
                  </p>
                ) : type.startsWith("image/") ? (
                  <button
                    type="button"
                    className="worker-completed-work-media-open"
                    onClick={(event) => {
                      event.stopPropagation();
                      setLightboxItem({ name, objectUrl });
                    }}
                    title={name}
                    aria-label={name}
                  >
                    <img src={objectUrl} alt={name} loading="lazy" />
                  </button>
                ) : (
                  <video src={objectUrl} controls preload="metadata" playsInline aria-label={name}>
                    {t("completed_work_attachment_preview_unsupported")}
                  </video>
                )}
                <span title={name}>{name}</span>
              </article>
            );
          })}
        </div>
      )}
      {lightboxItem &&
        createPortal(
          <div
            className="completed-work-image-lightbox"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) setLightboxItem(null);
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
                onClick={() => setLightboxItem(null)}
                aria-label={t("yopish")}
              >
                ×
              </button>
              <img src={lightboxItem.objectUrl} alt={lightboxItem.name} />
            </div>
          </div>,
          document.body,
        )}
    </section>
  );
}
