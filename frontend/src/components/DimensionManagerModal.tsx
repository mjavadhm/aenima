import type { DimensionItem } from "../types";
import { DimensionManagerPanel } from "./DimensionManagerPanel";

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
  if (!open) return null;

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

        <DimensionManagerPanel dimensions={dimensions} onChanged={onChanged} />
      </section>
    </div>
  );
}
