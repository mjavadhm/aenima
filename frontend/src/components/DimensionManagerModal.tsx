import { useState } from "react";
import { createDimension, deleteDimension, updateDimension } from "../lib/api";
import { toPersianDigits } from "../lib/jalali";
import { DIMENSION_SWATCH_COLORS } from "../lib/palette";
import type { DimensionItem } from "../types";

interface DimensionManagerModalProps {
  open: boolean;
  dimensions: DimensionItem[];
  onClose: () => void;
  onChanged: () => Promise<void>;
}

export function DimensionManagerModal({
  open,
  dimensions,
  onClose,
  onChanged,
}: DimensionManagerModalProps) {
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editName, setEditName] = useState("");
  const [editColor, setEditColor] = useState("#3B82F6");
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);

  const [newName, setNewName] = useState("");
  const [newColor, setNewColor] = useState<string>(DIMENSION_SWATCH_COLORS[0]);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const startEdit = (dim: DimensionItem) => {
    setEditingId(dim.id);
    setEditName(dim.name);
    setEditColor(dim.color);
    setConfirmDeleteId(null);
    setError(null);
  };

  const handleSaveEdit = async () => {
    if (editingId === null || !editName.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await updateDimension(editingId, {
        name: editName.trim(),
        color: editColor,
      });
      setEditingId(null);
      await onChanged();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "ویرایش بُعد ناموفق بود.");
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (dimensionId: number) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await deleteDimension(dimensionId);
      setConfirmDeleteId(null);
      if (editingId === dimensionId) setEditingId(null);
      await onChanged();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "حذف بُعد ناموفق بود.");
    } finally {
      setBusy(false);
    }
  };

  const handleCreate = async () => {
    if (!newName.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await createDimension({ name: newName.trim(), color: newColor });
      setNewName("");
      await onChanged();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "ساخت بُعد تازه ناموفق بود.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <section
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-label="مدیریت ابعاد ارتباط"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head">
          <h3 className="modal-title">مدیریت ابعاد ارتباط</h3>
          <button type="button" className="ghost-btn" onClick={onClose}>
            بستن
          </button>
        </header>

        <p className="modal-hint">
          با تغییر نام یا رنگ هر بُعد، خط‌های معنادار روی گراف فوراً به‌روز می‌شوند. حذف بُعد خط‌های ثبت‌شده را پاک نمی‌کند و فقط جنس آن‌ها را خالی می‌گذارد.
        </p>

        {error && <p className="form-error">{error}</p>}

        <ul className="dim-manage-list">
          {dimensions.map((dim) => {
            const isEditing = editingId === dim.id;
            const isConfirmingDelete = confirmDeleteId === dim.id;

            return (
              <li key={dim.id} className="dim-manage-item">
                {isEditing ? (
                  <div className="dim-edit-form">
                    <div className="dim-edit-row">
                      <input
                        type="text"
                        className="text-input"
                        value={editName}
                        maxLength={100}
                        onChange={(e) => setEditName(e.target.value)}
                        aria-label="نام بُعد"
                      />
                      <input
                        type="color"
                        className="color-picker-input"
                        value={editColor}
                        onChange={(e) => setEditColor(e.target.value)}
                        aria-label="انتخاب رنگ سفارشی"
                      />
                    </div>
                    <div className="swatch-row">
                      {DIMENSION_SWATCH_COLORS.map((color) => (
                        <button
                          key={color}
                          type="button"
                          className={`swatch-btn ${editColor.toUpperCase() === color ? "is-active" : ""}`}
                          style={{ backgroundColor: color }}
                          onClick={() => setEditColor(color)}
                          aria-label={`رنگ ${color}`}
                        />
                      ))}
                      <div className="dim-edit-actions">
                        <button
                          type="button"
                          className="primary-btn"
                          disabled={busy || !editName.trim()}
                          onClick={() => void handleSaveEdit()}
                        >
                          ذخیره
                        </button>
                        <button
                          type="button"
                          className="ghost-btn"
                          onClick={() => setEditingId(null)}
                        >
                          انصراف
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="dim-manage-row">
                    <div className="dim-manage-info">
                      <span className="dim-dot" style={{ backgroundColor: dim.color }} />
                      <span className="dim-manage-name">{dim.name}</span>
                      <span className="dim-manage-count">
                        {toPersianDigits(dim.edge_count)} خط
                      </span>
                    </div>

                    <div className="dim-manage-actions">
                      {isConfirmingDelete ? (
                        <>
                          <button
                            type="button"
                            className="danger-btn"
                            disabled={busy}
                            onClick={() => void handleDelete(dim.id)}
                          >
                            تأیید حذف
                          </button>
                          <button
                            type="button"
                            className="ghost-btn"
                            onClick={() => setConfirmDeleteId(null)}
                          >
                            انصراف
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="ghost-btn"
                            onClick={() => startEdit(dim)}
                          >
                            ویرایش
                          </button>
                          <button
                            type="button"
                            className="ghost-btn danger-text"
                            onClick={() => setConfirmDeleteId(dim.id)}
                          >
                            حذف
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>

        <div className="new-dim-box">
          <div className="dim-edit-row">
            <input
              type="text"
              className="text-input"
              placeholder="نام بُعد تازه (مثلاً فلسفی)"
              value={newName}
              maxLength={100}
              onChange={(e) => setNewName(e.target.value)}
            />
            <input
              type="color"
              className="color-picker-input"
              value={newColor}
              onChange={(e) => setNewColor(e.target.value)}
              aria-label="رنگ بُعد تازه"
            />
          </div>
          <div className="swatch-row">
            {DIMENSION_SWATCH_COLORS.map((color) => (
              <button
                key={color}
                type="button"
                className={`swatch-btn ${newColor.toUpperCase() === color ? "is-active" : ""}`}
                style={{ backgroundColor: color }}
                onClick={() => setNewColor(color)}
                aria-label={`رنگ ${color}`}
              />
            ))}
            <button
              type="button"
              className="primary-btn"
              disabled={busy || !newName.trim()}
              onClick={() => void handleCreate()}
            >
              افزودن بُعد
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
