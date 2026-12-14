/**
 * The recharts pie for IssueBreakdownChart. Kept in its own file so the charting library
 * (about 100 KB gzipped) loads only after the page is up (A41); the amounts are plain text in
 * IssueBreakdownChart and are in the first HTML.
 */
"use client";

import React from "react";
import {
  PieChart,
  Pie,
  Cell,
  Tooltip,
  ResponsiveContainer,
  Legend,
} from "recharts";

export const BREAKDOWN_COLORS = {
  freshIssue: "#3B82F6", // Blue
  ofsIssue: "#10B981", // Green
};

const MIN_LABEL_PERCENT = 8;

export interface BreakdownSlice {
  name: string;
  value: number;
  percentage: string;
}

// Labels sit inside their slice so a 360 px phone never clips them (A49); a slice under
// MIN_LABEL_PERCENT is too thin for text and is named by the legend instead.
export function renderSliceLabel(entry: {
  cx?: number;
  cy?: number;
  midAngle?: number;
  innerRadius?: number;
  outerRadius?: number;
  percentage?: string;
}) {
  const pct = Number(entry.percentage);
  if (!Number.isFinite(pct) || pct < MIN_LABEL_PERCENT) return null;
  const radius =
    (entry.innerRadius ?? 0) + ((entry.outerRadius ?? 0) - (entry.innerRadius ?? 0)) * 0.6;
  const angle = (-(entry.midAngle ?? 0) * Math.PI) / 180;
  return (
    <text
      x={(entry.cx ?? 0) + radius * Math.cos(angle)}
      y={(entry.cy ?? 0) + radius * Math.sin(angle)}
      fill="#ffffff"
      fontSize={14}
      fontWeight={600}
      textAnchor="middle"
      dominantBaseline="central"
    >
      {`${entry.percentage}%`}
    </text>
  );
}

export default function IssueBreakdownPie({
  data,
}: {
  data: BreakdownSlice[];
}) {
  // Custom tooltip
  const CustomTooltip = ({
    active,
    payload,
  }: {
    active?: boolean;
    payload?: Array<{
      name: string;
      value: number;
      payload: { percentage: string };
    }>;
  }) => {
    if (active && payload && payload.length) {
      const data = payload[0];
      return (
        <div className="bg-white p-3 border border-gray-200 rounded-lg shadow-lg">
          <p className="font-semibold text-gray-800">{data.name}</p>
          <p className="text-sm text-gray-600">
            ₹{data.value.toFixed(2)} Cr ({data.payload.percentage}%)
          </p>
        </div>
      );
    }
    return null;
  };

  return (
    <ResponsiveContainer width="100%" height={300}>
      <PieChart>
        <Pie
          data={data}
          cx="50%"
          cy="50%"
          labelLine={false}
          label={renderSliceLabel}
          outerRadius={100}
          fill="#8884d8"
          dataKey="value"
        >
          {data.map((entry, index) => (
            <Cell
              key={`cell-${index}`}
              fill={
                entry.name === "Fresh Issue"
                  ? BREAKDOWN_COLORS.freshIssue
                  : BREAKDOWN_COLORS.ofsIssue
              }
            />
          ))}
        </Pie>
        <Tooltip content={<CustomTooltip />} />
        <Legend
          verticalAlign="bottom"
          height={36}
          formatter={(value: string) => (
            <span className="text-sm text-gray-700">{value}</span>
          )}
        />
      </PieChart>
    </ResponsiveContainer>
  );
}
