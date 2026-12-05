import cytoscape, { type Core } from "cytoscape";
import "./index.css";
import { toPersianDigits } from "./lib/jalali";

interface LabChunk {
  cid: string;
  note_id: string;
  note_short: string;
  note_label: string;
  index: number;
  start_line: number;
  end_line: number;
  text: string;
}

interface LabNote {
  id: string;
  short_id: string;
  label: string;
  content: string;
  chunks: LabChunk[];
}

interface LabChunkPair {
  a_cid: string;
  b_cid: string;
  a_note_id: string;
  b_note_id: string;
  similarity: number;
}

interface LabSnapshot {
  models: {
    chunking?: string;
    embedding?: string;
  };
  notes: LabNote[];
  chunks: LabChunk[];
  chunk_pairs: LabChunkPair[];
}

interface DiscoveredEdge {
  id: string;
  source: string;
  target: string;
  similarity: number;
  color: string;
  axisTitle: string;
  chunkA: LabChunk;
  chunkB: LabChunk;
}

interface SharedAxis {
  id: string;
  seed: LabChunk;
  color: string;
  members: Array<{ chunk: LabChunk; simToSeed: number }>;
}

const AXIS_COLORS = [
  "#d4a359",
  "#5fa88e",
  "#ec4899",
  "#60a5fa",
  "#a78bfa",
  "#f59e0b",
  "#34d399",
] as const;

function esc(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

let snapshot: LabSnapshot | null = null;
let cy: Core | null = null;
let selectedNoteId: string | null = null;
let selectedEdgeId: string | null = null;
let currentEdges: DiscoveredEdge[] = [];
let currentAxes: SharedAxis[] = [];

function pairKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

function computeGraphModel(threshold: number, deduplicate: boolean): {
  axes: SharedAxis[];
  edges: DiscoveredEdge[];
} {
  if (!snapshot) return { axes: [], edges: [] };

  const chunkByCid = new Map(snapshot.chunks.map((c) => [c.cid, c]));
  const simLookup = new Map<string, number>();
  for (const pair of snapshot.chunk_pairs) {
    simLookup.set(pairKey(pair.a_cid, pair.b_cid), pair.similarity);
  }

  if (!deduplicate) {
    const rawEdges: DiscoveredEdge[] = [];
    snapshot.chunk_pairs
      .filter((p) => p.similarity >= threshold)
      .forEach((p, idx) => {
        const chunkA = chunkByCid.get(p.a_cid);
        const chunkB = chunkByCid.get(p.b_cid);
        if (!chunkA || !chunkB) return;
        rawEdges.push({
          id: `raw:${p.a_cid}:${p.b_cid}`,
          source: p.a_note_id,
          target: p.b_note_id,
          similarity: p.similarity,
          color: AXIS_COLORS[idx % AXIS_COLORS.length],
          axisTitle: `${chunkA.cid} و ${chunkB.cid}`,
          chunkA,
          chunkB,
        });
      });
    return { axes: [], edges: rawEdges };
  }

  // Deduplicated axis / proto-concept discovery:
  // Chunks from the same note never collapse into each other before cross-note matching.
  const allAxes: SharedAxis[] = [];
  for (const chunk of snapshot.chunks) {
    let bestAxis: SharedAxis | null = null;
    let bestSim = -1;

    for (const axis of allAxes) {
      if (axis.seed.note_id === chunk.note_id) continue;
      const s = simLookup.get(pairKey(chunk.cid, axis.seed.cid)) ?? -1;
      if (s >= threshold && s > bestSim) {
        bestSim = s;
        bestAxis = axis;
      }
    }

    if (bestAxis) {
      bestAxis.members.push({ chunk, simToSeed: bestSim });
    } else {
      allAxes.push({
        id: `axis-${allAxes.length + 1}`,
        seed: chunk,
        color: AXIS_COLORS[allAxes.length % AXIS_COLORS.length],
        members: [{ chunk, simToSeed: 1.0 }],
      });
    }
  }

  const sharedAxes = allAxes.filter(
    (axis) => new Set(axis.members.map((m) => m.chunk.note_id)).size >= 2
  );

  // Re-assign clean distinct colors to visible shared axes
  sharedAxes.forEach((axis, idx) => {
    axis.color = AXIS_COLORS[idx % AXIS_COLORS.length];
  });

  const edges: DiscoveredEdge[] = [];
  for (const axis of sharedAxes) {
    // Pick best representative chunk per note in this axis
    const byNote = new Map<string, { chunk: LabChunk; simToSeed: number }>();
    for (const m of axis.members) {
      const existing = byNote.get(m.chunk.note_id);
      if (!existing || m.simToSeed > existing.simToSeed) {
        byNote.set(m.chunk.note_id, m);
      }
    }
    const reps = Array.from(byNote.values());
    for (let i = 0; i < reps.length; i += 1) {
      for (let j = i + 1; j < reps.length; j += 1) {
        const a = reps[i].chunk;
        const b = reps[j].chunk;
        const pairSim =
          simLookup.get(pairKey(a.cid, b.cid)) ?? Math.min(reps[i].simToSeed, reps[j].simToSeed);
        edges.push({
          id: `${axis.id}:${a.note_id}:${b.note_id}`,
          source: a.note_id,
          target: b.note_id,
          similarity: pairSim,
          color: axis.color,
          axisTitle: `محور ${toPersianDigits(sharedAxes.indexOf(axis) + 1)}`,
          chunkA: a,
          chunkB: b,
        });
      }
    }
  }

  return { axes: sharedAxes, edges };
}

function renderSidebar() {
  const el = document.getElementById("lab-sidebar");
  if (!el || !snapshot) return;

  if (selectedEdgeId) {
    const edge = currentEdges.find((e) => e.id === selectedEdgeId);
    if (edge) {
      const noteA = snapshot.notes.find((n) => n.id === edge.chunkA.note_id);
      const noteB = snapshot.notes.find((n) => n.id === edge.chunkB.note_id);
      const pct = toPersianDigits(Math.round(edge.similarity * 100));
      el.innerHTML = `
        <div class="inspector" style="padding:0">
          <div class="inspector-header">
            <div>
              <h3 class="inspector-title">${esc(edge.axisTitle)} — شباهت ${pct}٪</h3>
              <p class="inspector-subtitle">دو چانکی که این خط را ساختند</p>
            </div>
            <button type="button" class="ghost-btn" id="lab-clear-sel">بستن</button>
          </div>
          <div class="pair-stack">
            <article class="pair-node">
              <div class="pair-node-head">
                <button type="button" class="link-heading lab-open-note" data-note="${esc(edge.chunkA.note_id)}">
                  ${esc(edge.chunkA.cid)} — ${esc(noteA?.label ?? "")}
                </button>
                <span class="note-row-date">خط ${toPersianDigits(edge.chunkA.start_line + 1)} تا ${toPersianDigits(edge.chunkA.end_line + 1)}</span>
              </div>
              <p class="full-note-body">${esc(edge.chunkA.text)}</p>
            </article>
            <article class="pair-node">
              <div class="pair-node-head">
                <button type="button" class="link-heading lab-open-note" data-note="${esc(edge.chunkB.note_id)}">
                  ${esc(edge.chunkB.cid)} — ${esc(noteB?.label ?? "")}
                </button>
                <span class="note-row-date">خط ${toPersianDigits(edge.chunkB.start_line + 1)} تا ${toPersianDigits(edge.chunkB.end_line + 1)}</span>
              </div>
              <p class="full-note-body">${esc(edge.chunkB.text)}</p>
            </article>
          </div>
        </div>
      `;
      bindSidebarActions();
      return;
    }
  }

  if (selectedNoteId) {
    const note = snapshot.notes.find((n) => n.id === selectedNoteId);
    if (note) {
      const chunksHtml = note.chunks
        .map(
          (ch) => `
          <article class="pair-node">
            <div class="pair-node-head">
              <span class="tag-exception">${esc(ch.cid)}</span>
              <span class="note-row-date">خط ${toPersianDigits(ch.start_line + 1)} تا ${toPersianDigits(ch.end_line + 1)}</span>
            </div>
            <p class="full-note-body">${esc(ch.text)}</p>
          </article>
        `
        )
        .join("");

      el.innerHTML = `
        <div class="inspector" style="padding:0">
          <div class="inspector-header">
            <div>
              <h3 class="inspector-title">${esc(note.short_id)} — ${esc(note.label)}</h3>
              <p class="inspector-subtitle">تفکیک‌شده به ${toPersianDigits(note.chunks.length)} چانک توسط LLM (بدون تغییر متن)</p>
            </div>
            <button type="button" class="ghost-btn" id="lab-clear-sel">بستن</button>
          </div>
          <div class="pair-stack">${chunksHtml}</div>
        </div>
      `;
      bindSidebarActions();
      return;
    }
  }

  const axesHtml =
    currentAxes.length > 0
      ? currentAxes
          .map((ax, idx) => {
            const members = ax.members
              .map((m) => `${m.chunk.cid} (${toPersianDigits(Math.round(m.simToSeed * 100))}٪)`)
              .join("، ");
            return `
              <li class="note-list-item" style="padding:0.7rem 0">
                <div style="display:flex;align-items:center;gap:0.5rem;margin-bottom:0.25rem">
                  <span class="dim-dot" style="background:${ax.color}"></span>
                  <strong style="font-size:0.9rem">محور ${toPersianDigits(idx + 1)}</strong>
                </div>
                <div class="note-row-date" style="margin-bottom:0.25rem">${esc(members)}</div>
                <p class="note-row-excerpt">${esc(ax.seed.text.slice(0, 110))}${ax.seed.text.length > 110 ? "…" : ""}</p>
              </li>
            `;
          })
          .join("")
      : `<p class="empty-copy">در این آستانه خطی بین نوشته‌ها تشکیل نشد؛ اسلایدر را کمی به سمت ۷۲٪ بکش.</p>`;

  const notesHtml = snapshot.notes
    .map(
      (n) => `
      <li class="note-list-item">
        <button type="button" class="note-row-btn lab-open-note" data-note="${esc(n.id)}">
          <div class="note-row-top">
            <span class="note-row-title">${esc(n.short_id)} — ${esc(n.label)}</span>
            <span class="tag-muted">${toPersianDigits(n.chunks.length)} چانک</span>
          </div>
        </button>
      </li>
    `
    )
    .join("");

  el.innerHTML = `
    <div class="archive-panel">
      <div>
        <h3 class="inspector-title" style="margin-bottom:0.35rem">محورهای مشترک در این آستانه</h3>
        <p class="muted" style="font-size:0.82rem;margin-bottom:0.75rem">
          روی هر خط توی گراف کلیک کن تا ببینی کدوم چانک‌ها به هم وصل شدن؛ یا روی یک نود بزن تا چانک‌هایش را ببینی.
        </p>
        <ul class="note-list">${axesHtml}</ul>
      </div>
      <div>
        <h3 class="inspector-title" style="margin:0.75rem 0 0.5rem">نوشته‌ها (${toPersianDigits(snapshot.notes.length)})</h3>
        <ul class="note-list">${notesHtml}</ul>
      </div>
    </div>
  `;
  bindSidebarActions();
}

function bindSidebarActions() {
  document.getElementById("lab-clear-sel")?.addEventListener("click", () => {
    selectedEdgeId = null;
    selectedNoteId = null;
    updateHighlights();
    renderSidebar();
  });

  document.querySelectorAll(".lab-open-note").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nid = btn.getAttribute("data-note");
      if (!nid) return;
      selectedEdgeId = null;
      selectedNoteId = nid;
      updateHighlights();
      renderSidebar();
    });
  });
}

function updateHighlights() {
  if (!cy) return;
  cy.batch(() => {
    cy!.elements().removeClass("is-selected is-dimmed");
    if (selectedEdgeId) {
      const edgeEl = cy!.getElementById(selectedEdgeId);
      if (edgeEl.nonempty()) {
        cy!.elements().addClass("is-dimmed");
        edgeEl.removeClass("is-dimmed").addClass("is-selected");
        edgeEl.connectedNodes().removeClass("is-dimmed").addClass("is-selected");
      }
    } else if (selectedNoteId) {
      const nodeEl = cy!.getElementById(selectedNoteId);
      if (nodeEl.nonempty()) {
        cy!.elements().addClass("is-dimmed");
        nodeEl.removeClass("is-dimmed").addClass("is-selected");
        nodeEl.connectedEdges().removeClass("is-dimmed").addClass("is-selected");
        nodeEl.neighborhood("node").removeClass("is-dimmed");
      }
    }
  });
}

function renderGraph(isInitial: boolean) {
  if (!snapshot) return;
  const slider = document.getElementById("lab-threshold") as HTMLInputElement;
  const dedupBox = document.getElementById("lab-dedup-toggle") as HTMLInputElement;
  const threshold = Number(slider.value);
  const deduplicate = dedupBox.checked;

  document.getElementById("lab-thresh-label")!.textContent =
    toPersianDigits(Math.round(threshold * 100)) + "٪";

  const { axes, edges } = computeGraphModel(threshold, deduplicate);
  currentAxes = axes;
  currentEdges = edges;

  if (selectedEdgeId && !edges.some((e) => e.id === selectedEdgeId)) {
    selectedEdgeId = null;
  }

  document.getElementById("lab-summary")!.textContent =
    `${toPersianDigits(snapshot.notes.length)} نوشته، ${toPersianDigits(snapshot.chunks.length)} چانک و ${toPersianDigits(edges.length)} یال`;

  if (!cy) {
    cy = cytoscape({
      container: document.getElementById("lab-cy"),
      minZoom: 0.4,
      maxZoom: 2.2,
      style: [
        {
          selector: "node",
          style: {
            "background-color": "#263044",
            "border-color": "#eae5dc",
            "border-width": 1.8,
            width: 30,
            height: 30,
            label: "data(label)",
            color: "#eae5dc",
            "font-family": "Vazirmatn, sans-serif",
            "font-size": 11,
            "text-valign": "bottom",
            "text-margin-y": 8,
            "text-wrap": "wrap",
            "text-max-width": "130px",
          },
        },
        {
          selector: "node.is-selected",
          style: {
            "background-color": "#d4a359",
            width: 34,
            height: 34,
          },
        },
        {
          selector: "node.is-dimmed",
          style: { opacity: 0.28 },
        },
        {
          selector: "edge",
          style: {
            "curve-style": "bezier",
            "control-point-step-size": 44,
            width: 2.6,
            "line-color": "data(color)",
            opacity: 0.9,
            label: "data(label)",
            color: "#eae5dc",
            "font-family": "Vazirmatn, sans-serif",
            "font-size": 10,
            "text-background-color": "#141923",
            "text-background-opacity": 0.88,
            "text-background-padding": "3px",
            "text-background-shape": "roundrectangle",
          },
        },
        {
          selector: "edge.is-selected",
          style: {
            width: 3.8,
            opacity: 1,
          },
        },
        {
          selector: "edge.is-dimmed",
          style: { opacity: 0.1 },
        },
      ],
    });

    cy.on("tap", "node", (ev) => {
      selectedEdgeId = null;
      selectedNoteId = ev.target.id();
      updateHighlights();
      renderSidebar();
    });

    cy.on("tap", "edge", (ev) => {
      selectedNoteId = null;
      selectedEdgeId = ev.target.id();
      updateHighlights();
      renderSidebar();
    });

    cy.on("tap", (ev) => {
      if (ev.target === cy) {
        selectedEdgeId = null;
        selectedNoteId = null;
        updateHighlights();
        renderSidebar();
      }
    });
  }

  const positions = new Map<string, { x: number; y: number }>();
  cy.nodes().forEach((el) => {
    positions.set(el.id(), el.position());
  });

  const nodeEls = snapshot.notes.map((n) => ({
    group: "nodes" as const,
    data: { id: n.id, label: `${n.short_id}: ${n.label}` },
    position: positions.get(n.id),
  }));

  const edgeEls = edges.map((e) => ({
    group: "edges" as const,
    data: {
      id: e.id,
      source: e.source,
      target: e.target,
      color: e.color,
      label: `${toPersianDigits(Math.round(e.similarity * 100))}٪`,
    },
  }));

  cy.batch(() => {
    cy!.elements().remove();
    cy!.add([...nodeEls, ...edgeEls]);
  });

  if (isInitial) {
    cy.layout({
      name: "cose",
      animate: false,
      nodeRepulsion: () => 12000,
      idealEdgeLength: () => 160,
      padding: 60,
      fit: true,
    }).run();
  }

  updateHighlights();
  renderSidebar();
}

async function init() {
  const sidebar = document.getElementById("lab-sidebar")!;
  try {
    const res = await fetch("/api/lab/snapshot");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    snapshot = (await res.json()) as LabSnapshot;

    const modelsEl = document.getElementById("lab-models");
    if (modelsEl && snapshot.models.chunking) {
      modelsEl.textContent = `${snapshot.models.chunking} + ${snapshot.models.embedding}`;
    }

    if (!snapshot.notes.length) {
      sidebar.innerHTML = '<p class="empty-copy">هنوز نوشته‌ای در دیتابیس نیست.</p>';
      return;
    }

    renderGraph(true);

    document.getElementById("lab-threshold")?.addEventListener("input", () => renderGraph(false));
    document.getElementById("lab-dedup-toggle")?.addEventListener("change", () => renderGraph(false));
  } catch (err) {
    sidebar.innerHTML = `<div class="inline-error">${esc(
      err instanceof Error ? err.message : "خطا در بارگذاری آزمایشگاه"
    )}</div>`;
  }
}

void init();
