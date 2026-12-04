import type { ReactNode } from "react";

export interface Column { label: string; numeric?: boolean }
export interface Row { key: string; cells: readonly ReactNode[] }

// A header row of `<th>` and one `<tr>` per row. Parity classifies a row by
// its cell count (4 summary, 6 daily, 3 merchant list) and rejects any other,
// so a row whose cells do not match the columns fails the render instead of
// shipping a table parity cannot read. Numeric cells get Chapter 0's `n`.
export function DataTable({ columns, rows }: { columns: readonly Column[]; rows: readonly Row[] }) {
  for (const row of rows) {
    if (row.cells.length !== columns.length) throw new Error(`Row ${row.key} has ${row.cells.length} cells for ${columns.length} columns`);
  }
  return (
    <table>
      <tbody>
        <tr>{columns.map((column) => <th key={column.label}>{column.label}</th>)}</tr>
        {rows.map((row) => (
          <tr key={row.key}>{row.cells.map((cell, index) => <td key={columns[index].label} className={columns[index].numeric ? "n" : undefined}>{cell}</td>)}</tr>
        ))}
      </tbody>
    </table>
  );
}
