import type React from "react";
import { describe, it, expect } from "vitest";
import { renderSliceLabel } from "@/components/ipo/IssueBreakdownPie";

const base = { cx: 150, cy: 130, innerRadius: 0, outerRadius: 80 };

describe("IssueBreakdownPie labels (A49)", () => {
  it("draws a big slice's label inside the pie, not outside it", () => {
    const el = renderSliceLabel({ ...base, midAngle: 0, percentage: "60" }) as React.ReactElement<{ x: number; y: number; children: string }> | null;
    if (!el) throw new Error("no label");
    expect(el).not.toBeNull();
    const dist = Math.hypot(el.props.x - base.cx, el.props.y - base.cy);
    expect(dist).toBeLessThan(base.outerRadius);
    expect(el.props.children).toBe("60%");
  });

  it("skips a slice too thin for text", () => {
    expect(renderSliceLabel({ ...base, midAngle: 10, percentage: "3" })).toBeNull();
    expect(renderSliceLabel({ ...base, midAngle: 10, percentage: undefined })).toBeNull();
  });
});
