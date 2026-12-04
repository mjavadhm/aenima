import { useState } from "react";

interface PreviewNode {
  id: string;
  label: string;
  hint: string;
  x: number;
  y: number;
  radius: number;
}

interface PreviewEdge {
  id: string;
  from: string;
  to: string;
  named?: string;
}

const PREVIEW_NODES: PreviewNode[] = [
  {
    id: "work",
    label: "شبِ پس از جلسه",
    hint: "نوشته‌ای دربارهٔ خستگی و مقایسهٔ مداوم با همکاران.",
    x: 315,
    y: 88,
    radius: 5.5,
  },
  {
    id: "escape",
    label: "پناه به صفحهٔ گوشی",
    hint: "دو ساعت اسکرولِ بی‌هدف وقتی فشار بالا می‌رود.",
    x: 195,
    y: 145,
    radius: 6.5,
  },
  {
    id: "exam",
    label: "خاطرهٔ سال کنکور",
    hint: "ترس از عقب‌ماندن و فرار به بازی موبایل.",
    x: 108,
    y: 78,
    radius: 5,
  },
  {
    id: "sleep",
    label: "بی‌خوابیِ سه نیمه‌شب",
    hint: "نشانهٔ بدنیِ تکراری پیش از روزهای پرفشار.",
    x: 245,
    y: 238,
    radius: 5,
  },
  {
    id: "break",
    label: "پیاده‌روی بدون هدفون",
    hint: "لحظهٔ استثنا: روزی که وسط فشار از الگو بیرون آمدی.",
    x: 96,
    y: 215,
    radius: 6,
  },
];

const PREVIEW_EDGES: PreviewEdge[] = [
  { id: "e1", from: "work", to: "escape", named: "فشار مقایسه" },
  { id: "e2", from: "escape", to: "exam", named: "فرار از تنش" },
  { id: "e3", from: "work", to: "sleep" },
  { id: "e4", from: "escape", to: "sleep" },
  { id: "e5", from: "escape", to: "break" },
];

export function ConstellationPreview() {
  const [activeId, setActiveId] = useState<string>("escape");
  const activeNode = PREVIEW_NODES.find((node) => node.id === activeId);
  const nodeMap = new Map(PREVIEW_NODES.map((node) => [node.id, node]));

  return (
    <figure className="constellation-frame" aria-label="پیش‌نمایش تعاملی گراف ذهن">
      <svg
        className="constellation-svg"
        viewBox="0 0 420 295"
        role="img"
        aria-label="نمونهٔ گره‌ها و خط‌های خام و نام‌گذاری‌شده"
      >
        {PREVIEW_EDGES.map((edge) => {
          const from = nodeMap.get(edge.from);
          const to = nodeMap.get(edge.to);
          if (!from || !to) return null;

          const isConnected = edge.from === activeId || edge.to === activeId;
          const isNamed = Boolean(edge.named);
          const midX = (from.x + to.x) / 2;
          const midY = (from.y + to.y) / 2 - 8;

          const classes = [
            isNamed ? "filament-named" : "filament-raw",
            isNamed ? "filament-reveal" : "",
            activeId && !isConnected ? "filament-dimmed" : "",
            isConnected && !isNamed ? "filament-focused" : "",
          ]
            .filter(Boolean)
            .join(" ");

          return (
            <g key={edge.id}>
              <line x1={from.x} y1={from.y} x2={to.x} y2={to.y} className={classes} />
              {edge.named && isConnected && (
                <text x={midX} y={midY} textAnchor="middle" className="edge-tag">
                  {edge.named}
                </text>
              )}
            </g>
          );
        })}

        {PREVIEW_NODES.map((node) => {
          const isActive = node.id === activeId;
          return (
            <g
              key={node.id}
              className="star-node"
              tabIndex={0}
              role="button"
              aria-pressed={isActive}
              aria-label={node.label}
              onClick={() => setActiveId(node.id)}
              onMouseEnter={() => setActiveId(node.id)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  setActiveId(node.id);
                }
              }}
            >
              <circle
                cx={node.x}
                cy={node.y}
                r={node.radius + 7}
                className={`star-halo ${isActive ? "is-active" : ""}`}
              />
              <circle
                cx={node.x}
                cy={node.y}
                r={isActive ? node.radius + 1.5 : node.radius}
                className={`star-core ${isActive ? "is-active" : ""}`}
              />
              <text
                x={node.x}
                y={node.y + node.radius + 17}
                textAnchor="middle"
                className={`star-label ${isActive ? "is-active" : ""}`}
              >
                {node.label}
              </text>
            </g>
          );
        })}
      </svg>

      <figcaption className="constellation-caption">
        {activeNode
          ? `${activeNode.label}: ${activeNode.hint}`
          : "روی هر گره بایستید تا رشته‌های خام و پیوندهای نام‌گذاری‌شده‌اش روشن شوند."}
      </figcaption>
    </figure>
  );
}
