import { type FormEvent, useEffect, useState } from "react";
import { deleteNote, updateNote } from "../lib/api";
import { formatJalali, toPersianDigits } from "../lib/jalali";
import type { ConceptItem, GraphNode } from "../types";
import { AppLink, NewTabIcon } from "./AppLink";
import {
  JalaliDateFields,
  type JalaliSelection,
  buildJalaliSelection,
  selectionToOccurredPayload,
} from "./JalaliDateFields";
import { NoteBundlePanel } from "./NoteBundlePanel";

interface InspectorPanelProps {
  selectedNode: GraphNode | null;
  concepts: ConceptItem[];
  isStandalone?: boolean;
  standaloneGraphHref?: string;
  newTabHref?: string;
  onRefresh: () => Promise<void>;
  onClose: () => void;
  isFocused?: boolean;
  onToggleFocus?: (nodeId: string) => void;
}

export function InspectorPanel({
  selectedNode,
  concepts,
  isStandalone = false,
  standaloneGraphHref,
  newTabHref,
  onRefresh,
  onClose,
  isFocused = false,
  onToggleFocus,
}: InspectorPanelProps) {
  const [isEditingNode, setIsEditingNode] = useState(false);
  const [editTitle, setEditTitle] = useState("");
  const [editContent, setEditContent] = useState("");
  const [editDateChanged, setEditDateChanged] = useState(false);
  const [editJalali, setEditJalali] = useState<JalaliSelection>(() => buildJalaliSelection());
  const [editImpact, setEditImpact] = useState<number | null>(null);
  const [editException, setEditException] = useState(false);
  const [savingNode, setSavingNode] = useState(false);
  const [confirmDeleteNode, setConfirmDeleteNode] = useState(false);
  const [nodeError, setNodeError] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedNode) return;
    setIsEditingNode(false);
    setConfirmDeleteNode(false);
    setEditTitle(selectedNode.title ?? "");
    setEditContent(selectedNode.content);
    setEditDateChanged(false);
    setEditJalali(
      buildJalaliSelection(selectedNode.occurred_at, selectedNode.occurred_precision)
    );
    setEditImpact(selectedNode.impact);
    setEditException(selectedNode.is_exception);
    setNodeError(null);
  }, [selectedNode]);

  if (!selectedNode) return null;

  const noteUuid = selectedNode.note_id ?? selectedNode.id;

  const handleSaveNodeEdit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!editContent.trim() || savingNode) return;
    setSavingNode(true);
    setNodeError(null);
    try {
      const occurredPayload = editDateChanged ? selectionToOccurredPayload(editJalali) : {};
      await updateNote(noteUuid, {
        title: editTitle.trim() || null,
        content: editContent,
        impact: editImpact,
        is_exception: editException,
        ...occurredPayload,
      });
      setIsEditingNode(false);
      await onRefresh();
    } catch (err: unknown) {
      setNodeError(err instanceof Error ? err.message : "ذخیرهٔ ویرایش انجام نشد.");
    } finally {
      setSavingNode(false);
    }
  };

  const handleDeleteNode = async () => {
    if (savingNode) return;
    setSavingNode(true);
    setNodeError(null);
    try {
      await deleteNote(noteUuid);
      onClose();
      await onRefresh();
    } catch (err: unknown) {
      setNodeError(err instanceof Error ? err.message : "حذف نوشته انجام نشد.");
    } finally {
      setSavingNode(false);
    }
  };

  return (
    <div className="inspector">
      <div className="inspector-header">
        <div>
          <h3 className="inspector-title">{selectedNode.title || "متن کامل دل‌نوشته"}</h3>
          <p className="inspector-subtitle">
            {formatJalali(selectedNode.occurred_at, selectedNode.occurred_precision)}
          </p>
        </div>
        <div className="header-btn-group">
          {isStandalone && standaloneGraphHref ? (
            <AppLink to={standaloneGraphHref} className="ghost-btn">
              در گراف
            </AppLink>
          ) : (
            newTabHref && (
              <a
                href={newTabHref}
                target="_blank"
                rel="noopener noreferrer"
                className="ghost-btn icon-ghost-btn"
                aria-label="باز کردن در تب جدید"
                title="باز کردن در تب جدید"
              >
                <NewTabIcon />
              </a>
            )
          )}
          {onToggleFocus && (
            <button
              type="button"
              className={isFocused ? "filter-pill is-active" : "ghost-btn"}
              onClick={() => onToggleFocus(selectedNode.id)}
            >
              {isFocused ? "خروج از تمرکز" : "تمرکز"}
            </button>
          )}
          {!isEditingNode && (
            <button
              type="button"
              className="ghost-btn"
              onClick={() => {
                setIsEditingNode(true);
                setConfirmDeleteNode(false);
              }}
            >
              ویرایش
            </button>
          )}
          {!confirmDeleteNode && (
            <button
              type="button"
              className="ghost-btn danger-text"
              onClick={() => {
                setConfirmDeleteNode(true);
                setIsEditingNode(false);
              }}
            >
              حذف
            </button>
          )}
          <button type="button" className="ghost-btn" onClick={onClose}>
            {isStandalone ? "بازگشت" : "بستن"}
          </button>
        </div>
      </div>

      {nodeError && (
        <div className="inline-error" role="alert">
          {nodeError}
        </div>
      )}

      {confirmDeleteNode && (
        <div className="confirm-box" role="alert">
          <p className="confirm-text">این دل‌نوشته و بسته‌ها و اتصال‌های آن برای همیشه حذف شوند؟</p>
          <div className="action-row">
            <button
              type="button"
              className="danger-btn"
              disabled={savingNode}
              onClick={() => void handleDeleteNode()}
            >
              {savingNode ? "در حال حذف..." : "تأیید حذف"}
            </button>
            <button
              type="button"
              className="ghost-btn"
              disabled={savingNode}
              onClick={() => setConfirmDeleteNode(false)}
            >
              انصراف
            </button>
          </div>
        </div>
      )}

      {isEditingNode ? (
        <form className="composer-form" onSubmit={handleSaveNodeEdit}>
          <label className="field-block">
            <span className="field-label">عنوان (اختیاری)</span>
            <input
              type="text"
              className="text-input"
              value={editTitle}
              maxLength={250}
              onChange={(e) => setEditTitle(e.target.value)}
            />
          </label>

          <label className="field-block">
            <span className="field-label">متن کامل</span>
            <textarea
              className="textarea-input"
              rows={7}
              value={editContent}
              onChange={(e) => setEditContent(e.target.value)}
            />
          </label>

          <label className="exception-toggle">
            <input
              type="checkbox"
              checked={editDateChanged}
              onChange={(e) => setEditDateChanged(e.target.checked)}
            />
            <span>تغییر تاریخ وقوع (شمسی)</span>
          </label>

          {editDateChanged && (
            <JalaliDateFields value={editJalali} onChange={setEditJalali} />
          )}

          <div className="impact-group">
            <span className="field-label">میزان اثر</span>
            <div className="impact-buttons">
              {[1, 2, 3, 4, 5].map((value) => (
                <button
                  key={value}
                  type="button"
                  className={`impact-btn ${editImpact === value ? "is-active" : ""}`}
                  onClick={() => setEditImpact(editImpact === value ? null : value)}
                >
                  {toPersianDigits(value)}
                </button>
              ))}
            </div>
          </div>

          <label className="exception-toggle">
            <input
              type="checkbox"
              checked={editException}
              onChange={(e) => setEditException(e.target.checked)}
            />
            <span>لحظهٔ استثنا</span>
          </label>

          <div className="action-row">
            <button
              type="submit"
              className="primary-btn"
              disabled={savingNode || !editContent.trim()}
            >
              {savingNode ? "در حال ذخیره..." : "ذخیرهٔ تغییرات"}
            </button>
            <button
              type="button"
              className="ghost-btn"
              disabled={savingNode}
              onClick={() => setIsEditingNode(false)}
            >
              انصراف
            </button>
          </div>
        </form>
      ) : (
        <>
          <div className="inspector-badges">
            {selectedNode.is_exception && <span className="tag-exception">لحظهٔ استثنا</span>}
            {selectedNode.impact !== null && (
              <span className="tag-muted">
                شدت اثر {toPersianDigits(selectedNode.impact)} از ۵
              </span>
            )}
          </div>

          <NoteBundlePanel
            key={`${noteUuid}:${selectedNode.content}`}
            noteId={noteUuid}
            content={selectedNode.content}
            concepts={concepts}
            onRefresh={onRefresh}
          />
        </>
      )}
    </div>
  );
}
