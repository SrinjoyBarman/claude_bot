import { z } from "zod";
import { defineTool, type AgentTool, type UiBridge } from "../agent/tools.js";
import type { Settings } from "../config.js";
import { FinanceStore } from "./store.js";
import { formatInr, parseAmount } from "./amount.js";
import { localDate } from "../util.js";

const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "use YYYY-MM-DD");
const MONTH = z.string().regex(/^\d{4}-\d{2}$/, "use YYYY-MM");

export function financeTools(store: FinanceStore, settings: Settings, ui: UiBridge): AgentTool[] {
  const cats = settings.finance.categories;
  const allCats = [...cats.expense, ...cats.income, ...cats.investment];
  const changed = () => ui.emit("finance:changed", null);
  const amountSchema = z.union([z.number(), z.string()]).describe('Amount in rupees: a number, or the phrase as spoken ("2.5k", "1.2 lakh")');

  return [
    defineTool({
      name: "add_finance_entry",
      description: `Record an expense, income (e.g. salary) or investment in the user's expense tracker (INR). Categories — expense: ${cats.expense.join(", ")}; income: ${cats.income.join(", ")}; investment: ${cats.investment.join(", ")}.`,
      kind: "local",
      schema: z.object({
        type: z.enum(["expense", "income", "investment"]),
        amount: amountSchema,
        category: z.enum(allCats as [string, ...string[]]),
        date: DATE.optional().describe("Defaults to today"),
        note: z.string().max(200).optional().describe("What it was for, e.g. 'Swiggy dinner'"),
        allow_duplicate: z.boolean().optional().describe("Set true only after the user confirmed a repeated identical entry"),
      }),
      describe: (i) => `${i.type} ${typeof i.amount === "number" ? formatInr(i.amount) : i.amount} · ${i.category}${i.note ? ` · ${i.note}` : ""}`,
      async run(i) {
        const amount = parseAmount(i.amount);
        if (amount === null) return `Could not understand the amount "${i.amount}". Ask the user to repeat it.`;
        const allowed = i.type === "expense" ? cats.expense : i.type === "income" ? cats.income : cats.investment;
        if (!allowed.includes(i.category)) return `Category ${i.category} is not valid for ${i.type}. Allowed: ${allowed.join(", ")}`;
        if (!i.allow_duplicate) {
          const dup = store.findRecentDuplicate({ type: i.type, amount, category: i.category });
          if (dup) return `Possible duplicate: an identical ${i.type} of ${formatInr(amount)} (${i.category}) was added less than 2 minutes ago (id ${dup.id}). Ask the user "add again?" and retry with allow_duplicate=true if they say yes.`;
        }
        const e = store.add({ type: i.type, amount, category: i.category, date: i.date, note: i.note });
        changed();
        return `Added ${e.type} ${formatInr(e.amount)} · ${e.category} · ${e.date} (id ${e.id}).`;
      },
    }),
    defineTool({
      name: "update_finance_entry",
      description: 'Change an expense-tracker entry. Use id "last" for the most recently added entry ("change that to 2500").',
      kind: "local",
      schema: z.object({
        id: z.string(),
        amount: amountSchema.optional(),
        category: z.enum(allCats as [string, ...string[]]).optional(),
        date: DATE.optional(),
        note: z.string().max(200).optional(),
      }),
      describe: (i) => `update entry ${i.id}`,
      async run(i) {
        const id = i.id === "last" ? store.last()?.id : i.id;
        if (!id) return "There are no entries yet.";
        let amount: number | undefined;
        if (i.amount !== undefined) {
          const a = parseAmount(i.amount);
          if (a === null) return `Could not understand the amount "${i.amount}".`;
          amount = a;
        }
        const e = store.update(id, { amount, category: i.category, date: i.date, note: i.note });
        if (!e) return `No entry with id ${id}.`;
        changed();
        return `Updated: ${e.type} ${formatInr(e.amount)} · ${e.category} · ${e.date} (id ${e.id}).`;
      },
    }),
    defineTool({
      name: "delete_finance_entry",
      description: 'Delete an expense-tracker entry. Use id "last" to undo the most recent entry ("undo the last one").',
      kind: "local",
      schema: z.object({ id: z.string() }),
      describe: (i) => `delete entry ${i.id}`,
      async run(i) {
        const id = i.id === "last" ? store.last()?.id : i.id;
        const e = id ? store.delete(id) : null;
        if (!e) return "Nothing to delete.";
        changed();
        return `Deleted ${e.type} ${formatInr(e.amount)} · ${e.category} · ${e.date}.`;
      },
    }),
    defineTool({
      name: "set_monthly_salary",
      description: "Save the user's monthly salary and pay day. The salary is then recorded automatically each month on that day.",
      kind: "local",
      schema: z.object({ amount: amountSchema, pay_day: z.number().int().min(1).max(31).optional().describe("Day of month the salary is credited, default 1") }),
      describe: (i) => `monthly salary ${i.amount}`,
      async run(i) {
        const amount = parseAmount(i.amount);
        if (amount === null) return `Could not understand the amount "${i.amount}".`;
        store.setSalary(amount, i.pay_day ?? 1);
        const added = store.autoRecordSalary();
        changed();
        return `Monthly salary set to ${formatInr(amount)}, credited on day ${i.pay_day ?? 1}.${added ? ` Recorded this month's salary (${added.date}).` : ""}`;
      },
    }),
    defineTool({
      name: "finance_month_summary",
      description: "Totals for a month: income, expenses by category, investments, savings, plus every entry with its id.",
      kind: "read",
      schema: z.object({ month: MONTH.optional().describe("Defaults to the current month") }),
      describe: (i) => `summary ${i.month ?? "this month"}`,
      async run(i) {
        const s = store.summary(i.month ?? localDate().slice(0, 7));
        return JSON.stringify(s, null, 1);
      },
    }),
    defineTool({
      name: "open_finance_dashboard",
      description: "Open the month dashboard in the panel (pie chart of expenses by category, and Expenses vs Investments vs Savings as a share of income).",
      kind: "read",
      schema: z.object({ month: MONTH.optional() }),
      describe: (i) => `dashboard ${i.month ?? "this month"}`,
      async run(i) {
        const month = i.month ?? localDate().slice(0, 7);
        ui.emit("finance:open", { month });
        const s = store.summary(month);
        const pct = (n: number) => (s.income ? `${Math.round((n / s.income) * 100)}%` : "n/a");
        return `Dashboard opened. ${month}: income ${formatInr(s.income)}${s.incomeAssumed ? " (assumed from saved salary)" : ""}, expenses ${formatInr(s.expenses)} (${pct(s.expenses)}), investments ${formatInr(s.investments)} (${pct(s.investments)}), savings ${formatInr(s.savings)} (${pct(s.savings)}). Top categories: ${s.byCategory.slice(0, 3).map((c) => `${c.category} ${formatInr(c.amount)}`).join(", ") || "none"}.`;
      },
    }),
  ];
}
