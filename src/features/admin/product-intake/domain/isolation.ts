export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface ComponentResult {
  /** 1 where the kept product is, 0 elsewhere. */
  keep: Uint8Array;
  area: number;
  totalForeground: number;
  box: Box | null;
}

/**
 * Keeps the one product in a cut-out mask and drops side objects (a hand, another bottle, a shelf
 * edge). Pieces are scored by size, weighted towards the middle of the photo where the owner aims.
 */
export function mainComponent(
  mask: Uint8Array,
  width: number,
  height: number,
): ComponentResult {
  const labels = new Int32Array(width * height);
  const stack = new Int32Array(width * height);
  const components: Array<{
    label: number;
    area: number;
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    sumX: number;
    sumY: number;
  }> = [];
  let totalForeground = 0;
  let next = 0;
  for (let start = 0; start < mask.length; start += 1) {
    if (!mask[start] || labels[start]) continue;
    next += 1;
    const component = {
      label: next,
      area: 0,
      minX: width,
      minY: height,
      maxX: 0,
      maxY: 0,
      sumX: 0,
      sumY: 0,
    };
    let top = 0;
    stack[top++] = start;
    labels[start] = next;
    while (top) {
      const index = stack[--top]!;
      const x = index % width;
      const y = (index - x) / width;
      component.area += 1;
      component.sumX += x;
      component.sumY += y;
      if (x < component.minX) component.minX = x;
      if (x > component.maxX) component.maxX = x;
      if (y < component.minY) component.minY = y;
      if (y > component.maxY) component.maxY = y;
      const neighbours = [
        x > 0 ? index - 1 : -1,
        x < width - 1 ? index + 1 : -1,
        y > 0 ? index - width : -1,
        y < height - 1 ? index + width : -1,
      ];
      for (const neighbour of neighbours) {
        if (neighbour >= 0 && mask[neighbour] && !labels[neighbour]) {
          labels[neighbour] = next;
          stack[top++] = neighbour;
        }
      }
    }
    totalForeground += component.area;
    components.push(component);
  }
  const keep = new Uint8Array(width * height);
  if (!components.length)
    return { keep, area: 0, totalForeground: 0, box: null };
  const centreX = width / 2;
  const centreY = height / 2;
  const reach = Math.hypot(centreX, centreY);
  const best = components.reduce((winner, component) => {
    const score = (item: typeof component) => {
      const distance = Math.hypot(
        item.sumX / item.area - centreX,
        item.sumY / item.area - centreY,
      );
      return item.area * (1 - 0.5 * (distance / reach));
    };
    return score(component) > score(winner) ? component : winner;
  });
  for (let index = 0; index < labels.length; index += 1)
    if (labels[index] === best.label) keep[index] = 1;
  return {
    keep,
    area: best.area,
    totalForeground,
    box: {
      left: best.minX,
      top: best.minY,
      width: best.maxX - best.minX + 1,
      height: best.maxY - best.minY + 1,
    },
  };
}

export type IsolationIssue =
  "too_small" | "too_large" | "many_objects" | "cut_off";

export const isolationIssueLabels: Record<IsolationIssue, string> = {
  too_small: "المنتج صغير جداً أو لم يُعثر عليه",
  too_large: "لم تُفصل الخلفية جيداً",
  many_objects: "في الصورة أشياء أخرى كبيرة",
  cut_off: "المنتج مقصوص عند أطراف الصورة",
};

export interface IsolationQuality {
  foregroundRatio: number;
  keptShare: number;
  weak: boolean;
  issues: IsolationIssue[];
}

/**
 * Whether the cut-out can be trusted. A product filling almost nothing or almost everything, a big
 * second object, or a product touching three edges all mean the owner should check or keep the original.
 */
export function assessIsolation(input: {
  width: number;
  height: number;
  result: ComponentResult;
}): IsolationQuality {
  const pixels = input.width * input.height;
  const foregroundRatio = pixels ? input.result.area / pixels : 0;
  const keptShare = input.result.totalForeground
    ? input.result.area / input.result.totalForeground
    : 0;
  const issues: IsolationIssue[] = [];
  if (foregroundRatio < 0.03) issues.push("too_small");
  if (foregroundRatio > 0.9) issues.push("too_large");
  if (input.result.totalForeground && keptShare < 0.7)
    issues.push("many_objects");
  const box = input.result.box;
  if (box) {
    const edges = [
      box.left <= 1,
      box.top <= 1,
      box.left + box.width >= input.width - 1,
      box.top + box.height >= input.height - 1,
    ].filter(Boolean).length;
    if (edges >= 3) issues.push("cut_off");
  }
  return {
    foregroundRatio: Math.round(foregroundRatio * 1000) / 1000,
    keptShare: Math.round(keptShare * 1000) / 1000,
    weak: issues.length > 0,
    issues,
  };
}
