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

export interface BreakdownSlice {
  name: string;
  value: number;
  percentage: string;
}

export default function IssueBreakdownPie({
  data,
}: {
  data: BreakdownSlice[];
}) {
  // Custom label renderer to show percentages
  const renderLabel = (entry: { percentage?: string }) => {
    return `${entry.percentage}%`;
  };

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
          label={renderLabel}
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
