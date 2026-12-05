import { formatJalali } from "../lib/jalali";
import { buildArchiveHref, buildNoteHref } from "../lib/router";
import type { NoteItem } from "../types";
import { AppLink, NewTabIcon } from "./AppLink";

interface NoteListPanelProps {
  notes: NoteItem[];
  selectedNodeId: string | null;
  exceptionOnly: boolean;
}

function getExcerpt(note: NoteItem): string {
  const clean = note.content.replace(/\s+/g, " ").trim();
  return clean.length <= 130 ? clean : `${clean.slice(0, 127).trimEnd()}…`;
}

export function NoteListPanel({
  notes,
  selectedNodeId,
  exceptionOnly,
}: NoteListPanelProps) {
  const visibleNotes = exceptionOnly ? notes.filter((note) => note.is_exception) : notes;

  return (
    <div className="archive-panel">
      <div className="archive-filters">
        <AppLink
          to={buildArchiveHref(false)}
          replace
          className={`filter-pill ${!exceptionOnly ? "is-active" : ""}`}
        >
          همهٔ نوشته‌ها
        </AppLink>
        <AppLink
          to={buildArchiveHref(true)}
          replace
          className={`filter-pill ${exceptionOnly ? "is-active" : ""}`}
        >
          فقط لحظه‌های استثنا
        </AppLink>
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
            const noteHref = buildNoteHref(note.id);
            return (
              <li
                key={note.id}
                className={`note-list-item note-row-card ${isSelected ? "is-selected" : ""}`}
              >
                <AppLink to={noteHref} className="note-row-link">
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
                </AppLink>
                <a
                  href={noteHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="note-row-newtab"
                  aria-label="باز کردن نوشته در تب جدید"
                  title="باز کردن در تب جدید"
                >
                  <NewTabIcon />
                </a>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
