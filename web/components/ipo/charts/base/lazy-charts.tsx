"use client";

/**
 * Chart bases loaded on demand (A41, 14 Dec 2026). recharts is about 100 KB gzipped and the
 * detail page does not need it to show its text and tables, so it is fetched after the page is
 * up. A server render of a recharts chart is empty anyway (ResponsiveContainer measures 0 wide),
 * so nothing a crawler could read is lost.
 *
 * Each export keeps the base's props and reserves the chart's own `height` while the library
 * loads, so the layout does not move when the chart arrives (a 48 px sparkline reserves 48 px).
 */
import dynamic from "next/dynamic";
import type { ComponentProps, ReactNode } from "react";
import type { LineChartBase as LineChartBaseType } from "./LineChartBase";
import type { AreaChartBase as AreaChartBaseType } from "./AreaChartBase";
import type { BarChartBase as BarChartBaseType } from "./BarChartBase";
import type { PieChartBase as PieChartBaseType } from "./PieChartBase";
import type { ComposedChartBase as ComposedChartBaseType } from "./ComposedChartBase";
import type { GaugeChartBase as GaugeChartBaseType } from "./GaugeChartBase";

const EMPTY = () => null;

function Reserve({
  height,
  children,
}: {
  height: number;
  children: ReactNode;
}) {
  return <div style={{ minHeight: height }}>{children}</div>;
}

const LineLazy = dynamic(
  () => import("./LineChartBase").then((m) => m.LineChartBase),
  { ssr: false, loading: EMPTY },
);
const AreaLazy = dynamic(
  () => import("./AreaChartBase").then((m) => m.AreaChartBase),
  { ssr: false, loading: EMPTY },
);
const BarLazy = dynamic(
  () => import("./BarChartBase").then((m) => m.BarChartBase),
  { ssr: false, loading: EMPTY },
);
const PieLazy = dynamic(
  () => import("./PieChartBase").then((m) => m.PieChartBase),
  { ssr: false, loading: EMPTY },
);
const ComposedLazy = dynamic(
  () => import("./ComposedChartBase").then((m) => m.ComposedChartBase),
  {
    ssr: false,
    loading: EMPTY,
  },
);
const GaugeLazy = dynamic(
  () => import("./GaugeChartBase").then((m) => m.GaugeChartBase),
  { ssr: false, loading: EMPTY },
);

// Defaults below are each base's own default `height`.
export function LineChartBase(props: ComponentProps<typeof LineChartBaseType>) {
  return (
    <Reserve height={props.height ?? 300}>
      <LineLazy {...props} />
    </Reserve>
  );
}
export function AreaChartBase(props: ComponentProps<typeof AreaChartBaseType>) {
  return (
    <Reserve height={props.height ?? 300}>
      <AreaLazy {...props} />
    </Reserve>
  );
}
export function BarChartBase(props: ComponentProps<typeof BarChartBaseType>) {
  return (
    <Reserve height={props.height ?? 300}>
      <BarLazy {...props} />
    </Reserve>
  );
}
export function PieChartBase(props: ComponentProps<typeof PieChartBaseType>) {
  return (
    <Reserve height={props.height ?? 300}>
      <PieLazy {...props} />
    </Reserve>
  );
}
export function ComposedChartBase(
  props: ComponentProps<typeof ComposedChartBaseType>,
) {
  return (
    <Reserve height={props.height ?? 300}>
      <ComposedLazy {...props} />
    </Reserve>
  );
}
export function GaugeChartBase(
  props: ComponentProps<typeof GaugeChartBaseType>,
) {
  return (
    <Reserve height={props.height ?? 200}>
      <GaugeLazy {...props} />
    </Reserve>
  );
}
