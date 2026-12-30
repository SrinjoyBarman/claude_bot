import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { FinanceStore, summarize } from "../src/main/finance/store";

const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "fin-")), "finance.json");

describe("monthly summary", () => {
  it("computes totals, ratios and categories", () => {
    const s = new FinanceStore(tmpFile());
    s.add({ date: "2026-12-01", type: "income", amount: 100000, category: "Salary" });
    s.add({ date: "2026-12-02", type: "investment", amount: 20000, category: "Mutual Funds" });
    s.add({ date: "2026-12-03", type: "expense", amount: 2000, category: "Groceries" });
    s.add({ date: "2026-12-05", type: "expense", amount: 450, category: "Food" });
    s.add({ date: "2026-12-06", type: "expense", amount: 1550, category: "Groceries" });
    s.add({ date: "2026-11-30", type: "expense", amount: 999, category: "Food" }); // other month
    const m = s.summary("2026-12");
    expect(m.income).toBe(100000);
    expect(m.expenses).toBe(4000);
    expect(m.investments).toBe(20000);
    expect(m.savings).toBe(76000);
    expect(m.expenses + m.investments + m.savings).toBe(m.income);
    expect(m.byCategory).toEqual([
      { category: "Groceries", amount: 3550 },
      { category: "Food", amount: 450 },
    ]);
    expect(m.entries).toHaveLength(5);
  });

  it("uses the saved salary when no income is logged, and flags overspending", () => {
    const m = summarize("2026-12", [{ id: "1", date: "2026-12-02", type: "expense", amount: 60000, category: "Rent", createdAt: 0 }], 50000);
    expect(m.incomeAssumed).toBe(true);
    expect(m.income).toBe(50000);
    expect(m.savings).toBe(-10000);
  });

  it("persists, updates, deletes and undoes the last entry", () => {
    const file = tmpFile();
    const s = new FinanceStore(file);
    const a = s.add({ type: "expense", amount: 2000, category: "Groceries" });
    s.update(a.id, { amount: 2500 });
    const reloaded = new FinanceStore(file);
    expect(reloaded.last()?.amount).toBe(2500);
    expect(reloaded.delete(reloaded.last()!.id)?.amount).toBe(2500);
    expect(new FinanceStore(file).last()).toBeUndefined();
  });

  it("detects a duplicate within 2 minutes", () => {
    const s = new FinanceStore(tmpFile());
    s.add({ type: "expense", amount: 2000, category: "Groceries" });
    expect(s.findRecentDuplicate({ type: "expense", amount: 2000, category: "Groceries" })).toBeDefined();
    expect(s.findRecentDuplicate({ type: "expense", amount: 2000, category: "Food" })).toBeUndefined();
  });

  it("auto-records salary on/after pay day, once per month", () => {
    const s = new FinanceStore(tmpFile());
    s.setSalary(100000, 28);
    expect(s.autoRecordSalary(new Date(2026, 1, 10))).toBeNull(); // before pay day
    const e = s.autoRecordSalary(new Date(2026, 1, 28));
    expect(e?.date).toBe("2026-02-28");
    expect(s.autoRecordSalary(new Date(2026, 1, 28))).toBeNull(); // already recorded
    vi.useRealTimers();
  });
});
