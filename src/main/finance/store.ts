import fs from "node:fs";
import path from "node:path";
import type { EntryType, FinanceEntry, MonthSummary } from "../../shared/types.js";
import { localDate, newId } from "../util.js";

interface FinanceFile {
  version: 1;
  settings: { monthlySalary: number | null; salaryDay: number | null };
  entries: FinanceEntry[];
}

/**
 * Local finance data in a JSON file (atomic writes). Personal expense volumes are small,
 * so a single file is simpler and dependency-free compared to SQLite.
 */
export class FinanceStore {
  private data: FinanceFile;

  constructor(private file: string) {
    this.data = { version: 1, settings: { monthlySalary: null, salaryDay: null }, entries: [] };
    try {
      this.data = { ...this.data, ...(JSON.parse(fs.readFileSync(file, "utf8")) as FinanceFile) };
    } catch {
      /* new file */
    }
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }

  add(e: { date?: string; type: EntryType; amount: number; category: string; note?: string }): FinanceEntry {
    const entry: FinanceEntry = { id: newId().slice(0, 8), date: e.date ?? localDate(), type: e.type, amount: e.amount, category: e.category, note: e.note, createdAt: Date.now() };
    this.data.entries.push(entry);
    this.save();
    return entry;
  }

  /** An entry with the same type, amount and category created in the last 2 minutes. */
  findRecentDuplicate(e: { type: EntryType; amount: number; category: string }, windowMs = 120_000): FinanceEntry | undefined {
    const since = Date.now() - windowMs;
    return this.data.entries.find((x) => x.createdAt >= since && x.type === e.type && x.amount === e.amount && x.category === e.category);
  }

  update(id: string, patch: Partial<Omit<FinanceEntry, "id" | "createdAt">>): FinanceEntry | null {
    const entry = this.data.entries.find((x) => x.id === id);
    if (!entry) return null;
    Object.assign(entry, Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)));
    this.save();
    return entry;
  }

  delete(id: string): FinanceEntry | null {
    const i = this.data.entries.findIndex((x) => x.id === id);
    if (i < 0) return null;
    const [removed] = this.data.entries.splice(i, 1);
    this.save();
    return removed;
  }

  last(): FinanceEntry | undefined {
    return [...this.data.entries].sort((a, b) => b.createdAt - a.createdAt)[0];
  }

  setSalary(amount: number | null, day: number | null): void {
    this.data.settings = { monthlySalary: amount, salaryDay: day };
    this.save();
  }

  get salarySettings() {
    return this.data.settings;
  }

  /** Record the monthly salary automatically on/after the salary day if no income was logged this month. */
  autoRecordSalary(today = new Date()): FinanceEntry | null {
    const { monthlySalary, salaryDay } = this.data.settings;
    if (!monthlySalary || !salaryDay) return null;
    const month = localDate(today).slice(0, 7);
    if (today.getDate() < salaryDay) return null;
    if (this.data.entries.some((e) => e.type === "income" && e.category === "Salary" && e.date.startsWith(month))) return null;
    const lastDay = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();
    const day = String(Math.min(salaryDay, lastDay)).padStart(2, "0");
    return this.add({ date: `${month}-${day}`, type: "income", amount: monthlySalary, category: "Salary", note: "auto-recorded monthly salary" });
  }

  entries(month: string): FinanceEntry[] {
    return this.data.entries.filter((e) => e.date.startsWith(month)).sort((a, b) => (a.date === b.date ? a.createdAt - b.createdAt : a.date.localeCompare(b.date)));
  }

  summary(month: string): MonthSummary {
    return summarize(month, this.entries(month), this.data.settings.monthlySalary);
  }

  toCsv(month: string): string {
    const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    const rows = this.entries(month).map((e) => [e.date, e.type, String(e.amount), e.category, e.note ?? ""].map(esc).join(","));
    return ["date,type,amount_inr,category,note", ...rows].join("\n");
  }
}

export function summarize(month: string, entries: FinanceEntry[], monthlySalary: number | null): MonthSummary {
  const sum = (t: EntryType) => entries.filter((e) => e.type === t).reduce((n, e) => n + e.amount, 0);
  const loggedIncome = sum("income");
  const incomeAssumed = loggedIncome === 0 && !!monthlySalary;
  const income = incomeAssumed ? monthlySalary! : loggedIncome;
  const expenses = sum("expense");
  const investments = sum("investment");
  const byCat = new Map<string, number>();
  for (const e of entries) if (e.type === "expense") byCat.set(e.category, (byCat.get(e.category) ?? 0) + e.amount);
  return {
    month,
    income,
    incomeAssumed,
    expenses,
    investments,
    savings: income - expenses - investments,
    byCategory: [...byCat.entries()].map(([category, amount]) => ({ category, amount })).sort((a, b) => b.amount - a.amount),
    entries,
  };
}
