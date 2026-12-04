import { formatJalali, toPersianDigits } from "../lib/jalali";
import type { GraphEdge, GraphNode } from "../types";

interface InspectorPanelProps {
  selectedNode: GraphNode | null;
  selectedEdge: GraphEdge | null;
  nodeMap: Map<string, GraphNode>;
  edges: GraphEdge[];
  onSelectNode: (id: string) => void;
  onSelectEdge: (id: string) => void;
  onClose: () => void;
}

export function InspectorPanel({
  selectedNode,
  selectedEdge,
  nodeMap,
  edges,
  onSelectNode,
  onSelectEdge,
  onClose,
}: InspectorPanelProps) {
  if (selectedEdge) {
    const sourceNode = nodeMap.get(selectedEdge.source_id);
    const targetNode = nodeMap.get(selectedEdge.target_id);
    const closeness =
      selectedEdge.similarity !== null
        ? toPersianDigits(Math.round(selectedEdge.similarity * 100))
        : null;

    return (
      <div className="inspector">
        <div className="inspector-header">
          <div>
            <h3 className="inspector-title">پیوند خام کشف‌شده</h3>
            {closeness !== null && (
              <p className="inspector-subtitle">نزدیکی معنایی {closeness} درصد</p>
            )}
          </div>
          <button type="button" className="ghost-btn" onClick={onClose}>
            بستن
          </button>
        </div>

        <p className="inspector-hint">
          هر دو نوشته را کنار هم بخوان. در برش بعدی می‌توانی به این خط نام و جنس بدهی یا آن را
          رد کنی.
        </p>

        <div className="pair-stack">
          {[sourceNode, targetNode].map(
            (node) =>
              node && (
                <article key={node.id} className="pair-node">
                  <div className="pair-node-head">
                    <button
                      type="button"
                      className="link-heading"
                      onClick={() => onSelectNode(node.id)}
                    >
                      {node.title || node.label}
                    </button>
                    <span className="note-row-date">
                      {formatJalali(node.occurred_at, node.occurred_precision)}
                    </span>
                  </div>
                  <p className="full-note-body">{node.content}</p>
                </article>
              )
          )}
        </div>
      </div>
    );
  }

  if (!selectedNode) return null;

  const connectedEdges = edges.filter(
    (edge) => edge.source_id === selectedNode.id || edge.target_id === selectedNode.id
  );

  return (
    <div className="inspector">
      <div className="inspector-header">
        <div>
          <h3 className="inspector-title">{selectedNode.title || "متن کامل دل‌نوشته"}</h3>
          <p className="inspector-subtitle">
            {formatJalali(selectedNode.occurred_at, selectedNode.occurred_precision)}
          </p>
        </div>
        <button type="button" className="ghost-btn" onClick={onClose}>
          بستن
        </button>
      </div>

      <div className="inspector-badges">
        {selectedNode.is_exception && <span className="tag-exception">لحظهٔ استثنا</span>}
        {selectedNode.impact !== null && (
          <span className="tag-muted">شدت اثر {toPersianDigits(selectedNode.impact)} از ۵</span>
        )}
        {selectedNode.embedding_chunk_count > 1 && (
          <span className="tag-muted">
            پردازش‌شده در {toPersianDigits(selectedNode.embedding_chunk_count)} بخش
          </span>
        )}
        {!selectedNode.has_embedding && (
          <span className="tag-pending">در انتظار ساخت بردار معنایی</span>
        )}
      </div>

      <div className="full-note-body">{selectedNode.content}</div>

      <div className="inspector-connections">
        <h4 className="connections-heading">
          پیوندهای قابل مشاهده ({toPersianDigits(connectedEdges.length)})
        </h4>
        {connectedEdges.length === 0 ? (
          <p className="empty-copy">
            در آستانهٔ حساسیت فعلی، خطی به این نوشته وصل نیست. می‌توانی اسلایدر را به سمت ظریف‌تر
            حرکت دهی.
          </p>
        ) : (
          <ul className="connection-list">
            {connectedEdges.map((edge) => {
              const otherId =
                edge.source_id === selectedNode.id ? edge.target_id : edge.source_id;
              const otherNode = nodeMap.get(otherId);
              const pct =
                edge.similarity !== null
                  ? toPersianDigits(Math.round(edge.similarity * 100))
                  : null;
              return (
                <li key={edge.id}>
                  <button
                    type="button"
                    className="connection-btn"
                    onClick={() => onSelectEdge(edge.id)}
                  >
                    <span>{otherNode?.label ?? "نوشته"}</span>
                    {pct !== null && <span className="connection-score">{pct}٪</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
