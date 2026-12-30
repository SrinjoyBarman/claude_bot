import { useCallback, useEffect, useState } from "react";
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from "recharts";
import type { MonthSummary } from "../../shared/types";

// Reference categorical palette, dark-surface steps (validated set; fixed order, never cycled).
const SERIES = ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef", "#eb6263"];
const MAX_SLICES = 7; // the 8th slot becomes "Other" so no hue is ever generated

const inr = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;

function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function monthLabel(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleString("en-IN", { month: "long", year: "numeric" });
}

interface Slice { name: string; value: number; color: string }

function Donut({ data, total, center }: { data: Slice[]; total: number; center: string }) {
  return (
    <div className="donut">
      <ResponsiveContainer width="100%" height={170}>
        <PieChart>
          <Pie data={data} dataKey="value" nameKey="name" innerRadius={44} outerRadius={72} paddingAngle={data.length > 1 ? 2 : 0} stroke="none" isAnimationActive={false}>
            {data.map((d) => <Cell key={d.name} fill={d.color} />)}
          </Pie>
          <Tooltip
            formatter={(v, n) => [`${inr(Number(v))} · ${total ? Math.round((Number(v) / total) * 100) : 0}%`, String(n)]}
            contentStyle={{ background: "var(--solid)", border: "1px solid var(--border)", borderRadius: 10, color: "var(--text)", fontSize: 12 }}
            itemStyle={{ color: "var(--text)" }}
          />
        </PieChart>
      </ResponsiveContainer>
      <div className="donut-center">{center}</div>
    </div>
  );
}

/** Legend that doubles as the table view: name, amount and share for every slice. */
function LegendTable({ data, total }: { data: Slice[]; total: number }) {
  return (
    <table className="legend-table">
      <tbody>
        {data.map((d) => (
          <tr key={d.name}>
            <td><span className="swatch" style={{ background: d.color }} />{d.name}</td>
            <td className="num">{inr(d.value)}</td>
            <td className="num muted">{total ? Math.round((d.value / total) * 100) : 0}%</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function FinanceDashboard({ month, onMonth }: { month: string; onMonth: (m: string) => void }) {
  const [s, setS] = useState<MonthSummary | null>(null);
  const load = useCallback(() => void window.bot.financeSummary(month).then(setS), [month]);
  useEffect(load, [load]);
  useEffect(() => window.bot.on("finance:changed", load), [load]);
  if (!s) return <div className="muted pad">Loading…</div>;

  // Expenses by category, folding the tail into "Other".
  const cats = s.byCategory.slice(0, MAX_SLICES).map((c, i) => ({ name: c.category, value: c.amount, color: SERIES[i] }));
  const rest = s.byCategory.slice(MAX_SLICES).reduce((n, c) => n + c.amount, 0);
  if (rest > 0) cats.push({ name: "Other", value: rest, color: "#8a8a8a" });

  const overspent = s.savings < 0;
  const split: Slice[] = [
    { name: "Expenses", value: s.expenses, color: SERIES[1] },
    { name: "Investments", value: s.investments, color: SERIES[0] },
    { name: "Savings", value: Math.max(0, s.savings), color: SERIES[2] },
  ].filter((d) => d.value > 0);
  const pct = (n: number) => (s.income ? `${Math.round((n / s.income) * 100)}%` : "—");

  return (
    <div className="finance">
      <div className="finance-head">
        <button className="icon-btn" onClick={() => onMonth(shiftMonth(month, -1))} aria-label="Previous month">‹</button>
        <div className="finance-month">{monthLabel(month)}</div>
        <button className="icon-btn" onClick={() => onMonth(shiftMonth(month, 1))} aria-label="Next month">›</button>
      </div>

      <div className="tiles">
        <div className="tile"><div className="tile-label">Income{s.incomeAssumed ? "*" : ""}</div><div className="tile-value">{inr(s.income)}</div></div>
        <div className="tile"><div className="tile-label">Spent</div><div className="tile-value">{inr(s.expenses)}</div><div className="tile-sub">{pct(s.expenses)}</div></div>
        <div className="tile"><div className="tile-label">Invested</div><div className="tile-value">{inr(s.investments)}</div><div className="tile-sub">{pct(s.investments)}</div></div>
        <div className="tile"><div className="tile-label">Saved</div><div className={`tile-value ${overspent ? "warn" : ""}`}>{inr(s.savings)}</div><div className="tile-sub">{pct(s.savings)}</div></div>
      </div>
      {s.incomeAssumed && <div className="note">* No income logged this month — using your saved monthly salary.</div>}
      {overspent && <div className="note warn">⚠︎ Overspent: expenses and investments exceed income by {inr(-s.savings)}.</div>}

      <h4>Where the salary went</h4>
      {s.income > 0 && split.length ? (
        <div className="chart-block">
          <Donut data={split} total={split.reduce((n, d) => n + d.value, 0)} center={`${pct(s.investments + Math.max(0, s.savings))} kept`} />
          <LegendTable data={split} total={split.reduce((n, d) => n + d.value, 0)} />
        </div>
      ) : (
        <div className="muted">Log your salary ("salary credited 1 lakh") to see the split.</div>
      )}

      <h4>Expenses by category</h4>
      {cats.length ? (
        <div className="chart-block">
          <Donut data={cats} total={s.expenses} center={inr(s.expenses)} />
          <LegendTable data={cats} total={s.expenses} />
        </div>
      ) : (
        <div className="muted">No expenses yet. Try "add 2000 rupees for groceries".</div>
      )}

      <h4>Entries ({s.entries.length})</h4>
      <div className="entries">
        {[...s.entries].reverse().map((e) => (
          <div key={e.id} className="entry">
            <span className="entry-date">{e.date.slice(8)}</span>
            <span className="entry-cat">{e.category}{e.note ? <span className="muted"> · {e.note}</span> : null}</span>
            <span className={`num entry-amt ${e.type}`}>{e.type === "expense" ? "−" : "+"}{inr(e.amount)}</span>
            <button className="icon-btn small" title="Delete" onClick={() => window.bot.financeDelete(e.id)}>×</button>
          </div>
        ))}
      </div>
      <div className="row">
        <button className="btn" onClick={() => window.bot.financeCsv(month)}>Export CSV</button>
      </div>
    </div>
  );
}
