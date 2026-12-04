import { formatJalali } from "../lib/jalali";
import type { NoteItem } from "../types";

interface NoteListPanelProps {
  notes: NoteItem[];
  selectedNodeId: string | null;
  exceptionOnly: boolean;
  onToggleExceptionOnly: (next: boolean) => void;
  onSelectNode: (id: string) => void;
}

function getExcerpt(note: NoteItem): string {
  const clean = note.content.replace(/\s+/g, " ").trim();
  return clean.length <= 130 ? clean : `${clean.slice(0, 127).trimEnd()}…`;
}

export function NoteListPanel({
  notes,
  selectedNodeId,
  exceptionOnly,
  onToggleExceptionOnly,
  onSelectNode,
}: NoteListPanelProps) {
  const visibleNotes = exceptionOnly ? notes.filter((note) => note.is_exception) : notes;

  return (
    <div className="archive-panel">
      <div className="archive-filters">
        <button
          type="button"
          className={`filter-pill ${!exceptionOnly ? "is-active" : ""}`}
          onClick={() => onToggleExceptionOnly(false)}
        >
          همهٔ نوشته‌ها
        </button>
        <button
          type="button"
          className={`filter-pill ${exceptionOnly ? "is-active" : ""}`}
          onClick={() => onToggleExceptionOnly(true)}
        >
          فقط لحظه‌های استثنا
        </button>
      </div>

      {visibleNotes.length === 0 ? (
        <p className="empty-copy">
          {exceptionOnly
            ? "هنوز هیچ لحظهٔ استثنایی علامت‌گذاری نشده است."
            : "هنوز نوشته‌ای در آرشیو نیست."}
        </p>
      ) : (
        <ul className="note-list">
          {visibleNotes.map((note) => {
            const isSelected = note.id === selectedNodeId;
            return (
              <li key={note.id} className="note-list-item">
                <button
                  type="button"
                  className={`note-row-btn ${isSelected ? "is-selected" : ""}`}
                  onClick={() => onSelectNode(note.id)}
                >
                  <div className="note-row-top">
                    <span className="note-row-title">
                      {note.title || getExcerpt(note).slice(0, 48)}
                    </span>
                    <div className="note-row-badges">
                      {note.is_exception && <span className="tag-exception">استثنا</span>}
                      {!note.has_embedding && <span className="tag-pending">در انتظار بردار</span>}
                    </div>
                  </div>
                  {note.title && <p className="note-row-excerpt">{getExcerpt(note)}</p>}
                  <span className="note-row-date">
                    {formatJalali(note.occurred_at, note.occurred_precision)}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
