"use client";

/**
 * Chart bases loaded on demand (A41, 14 Dec 2026). recharts is about 100 KB gzipped and the
 * detail page does not need it to show its text and tables, so it is fetched after the page is
 * up. A server render of a recharts chart is empty anyway (ResponsiveContainer measures 0 wide),
 * so nothing a crawler could read is lost; the fixed-height box keeps the layout still.
 */
import dynamic from "next/dynamic";

const placeholder = () => <div className="h-[300px]" aria-hidden="true" />;

export const LineChartBase = dynamic(
  () => import("./LineChartBase").then((m) => m.LineChartBase),
  { ssr: false, loading: placeholder },
);
export const AreaChartBase = dynamic(
  () => import("./AreaChartBase").then((m) => m.AreaChartBase),
  { ssr: false, loading: placeholder },
);
export const BarChartBase = dynamic(
  () => import("./BarChartBase").then((m) => m.BarChartBase),
  { ssr: false, loading: placeholder },
);
export const PieChartBase = dynamic(
  () => import("./PieChartBase").then((m) => m.PieChartBase),
  { ssr: false, loading: placeholder },
);
export const ComposedChartBase = dynamic(
  () => import("./ComposedChartBase").then((m) => m.ComposedChartBase),
  { ssr: false, loading: placeholder },
);
export const GaugeChartBase = dynamic(
  () => import("./GaugeChartBase").then((m) => m.GaugeChartBase),
  { ssr: false, loading: placeholder },
);
