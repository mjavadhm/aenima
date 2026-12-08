export interface LabelBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LabelMarker {
  id: string;
  text: string;
  x: number;
  y: number;
  radius: number;
  color: string;
  degree: number;
  isConcept: boolean;
  priority: number;
}

export interface PlacedGraphLabel extends LabelBox {
  marker: LabelMarker;
  lines: string[];
  font: string;
  lineHeight: number;
  primary: boolean;
}

function overlaps(a: LabelBox, b: LabelBox, gap = 0): boolean {
  return a.x < b.x + b.width + gap && a.x + a.width + gap > b.x
    && a.y < b.y + b.height + gap && a.y + a.height + gap > b.y;
}

function wrapLabel(
  text: string, maxWidth: number, maxLines: number, measure: (text: string) => number
): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";

  function ellipsize(value: string) {
    const letters = [...value];
    while (letters.length > 0 && measure(letters.join("").trimEnd() + "…") > maxWidth) {
      letters.pop();
    }
    return letters.join("").trimEnd() + "…";
  }

  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (measure(candidate) <= maxWidth) {
      line = candidate;
    } else if (lines.length === maxLines - 1) {
      lines.push(ellipsize(candidate));
      return lines;
    } else if (!line) {
      lines.push(ellipsize(word));
    } else {
      lines.push(line);
      line = measure(word) <= maxWidth ? word : ellipsize(word);
    }
  }
  if (line) lines.push(line);
  return lines;
}

export function placeGraphLabels(
  markers: LabelMarker[],
  bounds: LabelBox,
  closeUp: boolean,
  measure: (font: string, text: string) => number
): PlacedGraphLabel[] {
  const markerBoxes = markers
    .filter((marker) => marker.x >= bounds.x && marker.x <= bounds.x + bounds.width
      && marker.y >= bounds.y && marker.y <= bounds.y + bounds.height)
    .map((marker) => ({
      x: marker.x - marker.radius,
      y: marker.y - marker.radius,
      width: marker.radius * 2,
      height: marker.radius * 2,
    }));
  const candidates = markers
    .filter((marker) => marker.priority >= 0 && marker.text.trim()
      && marker.x >= bounds.x && marker.x <= bounds.x + bounds.width
      && marker.y >= bounds.y && marker.y <= bounds.y + bounds.height)
    .sort((a, b) => b.priority - a.priority || Number(b.isConcept) - Number(a.isConcept)
      || b.degree - a.degree || a.id.localeCompare(b.id));
  const compact = bounds.width < 480;
  const placed: PlacedGraphLabel[] = [];

  nextMarker: for (const marker of candidates) {
    const primary = marker.priority === 2;
    const fontSize = primary ? 15 : marker.isConcept || !compact ? 13 : 12;
    const font = `${primary || marker.isConcept ? 600 : 400} ${fontSize}px "Vazirmatn", sans-serif`;
    const lineHeight = fontSize + 5;
    const maxWidth = Math.min(
      bounds.width - 12,
      primary ? 240 : closeUp ? (compact ? 148 : 190) : compact ? 106 : 146
    );
    if (maxWidth < 20) continue;
    const measureLine = (line: string) => measure(font, line);
    const preferred = wrapLabel(marker.text, maxWidth, primary ? 4 : closeUp ? 3 : 2, measureLine);
    const variants = compact && !primary && preferred.length > 1
      ? [preferred, wrapLabel(marker.text, maxWidth, 1, measureLine)]
      : [preferred];
    for (const lines of variants) {
      const width = Math.ceil(Math.max(...lines.map(measureLine))) + 12;
      const height = lineHeight * lines.length + 6;
      const gap = marker.radius + 6;
      const positions = [
        { x: marker.x - width / 2, y: marker.y + gap },
        { x: marker.x - width / 2, y: marker.y - height - gap },
        { x: marker.x + gap, y: marker.y - height / 2 },
        { x: marker.x - width - gap, y: marker.y - height / 2 },
        { x: marker.x + gap, y: marker.y + gap / 2 },
        { x: marker.x - width - gap, y: marker.y + gap / 2 },
        { x: marker.x + gap, y: marker.y - height - gap / 2 },
        { x: marker.x - width - gap, y: marker.y - height - gap / 2 },
      ];
      for (const position of positions) {
        const candidate = { ...position, width, height };
        if (
          candidate.x < bounds.x || candidate.x + width > bounds.x + bounds.width
          || candidate.y < bounds.y || candidate.y + height > bounds.y + bounds.height
          || markerBoxes.some((box) => overlaps(box, candidate, 3))
          || placed.some((box) => overlaps(box, candidate, 4))
        ) continue;
        placed.push({ ...candidate, marker, lines, font, lineHeight, primary });
        continue nextMarker;
      }
    }
  }
  return placed;
}

export function hitTestGraphLabel(x: number, y: number, labels: PlacedGraphLabel[]) {
  return labels.find((label) =>
    x >= label.x && x <= label.x + label.width && y >= label.y && y <= label.y + label.height
  );
}
