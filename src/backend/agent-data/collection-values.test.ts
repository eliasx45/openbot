import {
  compileFormula,
  inferCollectionMeta,
  nextOccurrence,
  occurrencesBetween,
  parseCollectionDate,
  parseLocaleNumber,
  parsePrice,
  recurringCosts,
  repeatFromLabel,
  resolveRepeat,
  storedPrice,
  summarizeNumbers,
} from "@openbot/contracts/collection-values";
import { describe, expect, it } from "vitest";

describe("numbers and prices", () => {
  it("reads both grouping styles", () => {
    expect(parseLocaleNumber("1 234,5")).toBe(1234.5);
    expect(parseLocaleNumber("1,234.5")).toBe(1234.5);
    expect(parseLocaleNumber("12,99")).toBe(12.99);
    expect(parseLocaleNumber("1,234")).toBe(1234);
    expect(parseLocaleNumber("1.234.567")).toBe(1234567);
    expect(parseLocaleNumber("-3.5")).toBe(-3.5);
    expect(parseLocaleNumber("abc")).toBeNull();
    expect(parseLocaleNumber("")).toBeNull();
  });

  it("reads a price with a symbol, a code or no currency", () => {
    expect(parsePrice("$12.99", "EUR")).toEqual({ amount: 12.99, currency: "USD" });
    expect(parsePrice("12,99 €", "USD")).toEqual({ amount: 12.99, currency: "EUR" });
    expect(parsePrice("4 990 Ft", "USD")).toEqual({ amount: 4990, currency: "HUF" });
    expect(parsePrice("15 EUR", "USD")).toEqual({ amount: 15, currency: "EUR" });
    expect(parsePrice("29", "USD")).toEqual({ amount: 29, currency: "USD" });
    expect(parsePrice(9, "USD")).toEqual({ amount: 9, currency: "USD" });
    expect(parsePrice(null, "USD")).toBeNull();
    expect(parsePrice("soon", "USD")).toBeNull();
  });

  it("stores the column currency as a number and another currency as text", () => {
    expect(storedPrice("$29", "USD")).toBe(29);
    expect(storedPrice("12,5 €", "USD")).toBe("12.5 EUR");
    expect(storedPrice("", "USD")).toBeNull();
  });

  it("summarizes numbers", () => {
    expect(summarizeNumbers("sum", [9, 19, 50])).toBe(78);
    expect(summarizeNumbers("average", [2, 4])).toBe(3);
    expect(summarizeNumbers("median", [5, 1, 3, 2])).toBe(2.5);
    expect(summarizeNumbers("range", [5, 1, 3])).toBe(4);
    expect(summarizeNumbers("sum", [])).toBe(0);
    expect(summarizeNumbers("max", [])).toBeNull();
  });
});

describe("dates and repeats", () => {
  it("reads dates, local times and offsets", () => {
    expect(parseCollectionDate("2026-11-26")).toEqual({ date: "2026-11-26", time: null });
    expect(parseCollectionDate("2026-11-26T09:30")).toEqual({ date: "2026-11-26", time: "09:30" });
    expect(parseCollectionDate("2026-11-26 09:30:00")).toEqual({ date: "2026-11-26", time: "09:30" });
    expect(parseCollectionDate("2026-02-30")).toBeNull();
    expect(parseCollectionDate("next week")).toBeNull();
    expect(parseCollectionDate("2026-11-26T09:30:00Z")?.date).toMatch(/^2026-11-2[67]$/u);
  });

  it("moves a repeating date to its next occurrence", () => {
    const monthly = { every: "month", interval: 1 } as const;
    expect(nextOccurrence("2026-01-15", monthly, "2026-11-29")).toBe("2026-12-15");
    expect(nextOccurrence("2026-01-31", monthly, "2026-11-29")).toBe("2026-12-31");
    expect(nextOccurrence("2026-01-31", monthly, "2027-02-01")).toBe("2027-03-31");
    expect(nextOccurrence("2024-02-29", { every: "year", interval: 1 }, "2025-01-01")).toBe("2028-02-29");
    expect(nextOccurrence("2026-11-01", { every: "week", interval: 2 }, "2026-11-29")).toBe("2026-11-29");
    expect(nextOccurrence("2027-01-01", monthly, "2026-11-29")).toBe("2027-01-01");
    expect(nextOccurrence("2026-01-01", null, "2026-11-29")).toBe("2026-01-01");
  });

  it("lists occurrences in a range", () => {
    expect(occurrencesBetween("2026-01-31", { every: "month", interval: 1 }, "2026-01-01", "2026-05-31")).toEqual([
      "2026-01-31",
      "2026-03-31",
      "2026-05-31",
    ]);
    expect(occurrencesBetween("2026-12-01", null, "2026-11-01", "2026-12-31")).toEqual(["2026-12-01"]);
    expect(occurrencesBetween("2027-12-01", null, "2026-11-01", "2026-12-31")).toEqual([]);
  });

  it("takes the repeat from a select such as Billing", () => {
    expect(repeatFromLabel("Monthly")).toEqual({ every: "month", interval: 1 });
    expect(repeatFromLabel("Yearly")).toEqual({ every: "year", interval: 1 });
    expect(repeatFromLabel("Bi-weekly")).toEqual({ every: "week", interval: 2 });
    expect(repeatFromLabel("Quarterly")).toEqual({ every: "month", interval: 3 });
    expect(repeatFromLabel("Lifetime")).toBeNull();
    const values: Record<string, string> = { Billing: "Yearly" };
    expect(
      resolveRepeat(
        { type: "date", repeatColumn: "Billing", repeat: { every: "month", interval: 1 } },
        (c) => values[c],
      ),
    ).toEqual({ every: "year", interval: 1 });
    expect(resolveRepeat({ type: "date", repeatColumn: "Billing" }, () => null)).toBeNull();
  });

  it("adds up monthly and yearly costs per currency", () => {
    const costs = recurringCosts([
      { price: { amount: 29, currency: "USD" }, repeat: { every: "month", interval: 1 } },
      { price: { amount: 120, currency: "USD" }, repeat: { every: "year", interval: 1 } },
      { price: { amount: 10, currency: "EUR" }, repeat: { every: "month", interval: 1 } },
    ]);
    expect(costs).toEqual([
      { currency: "USD", perMonth: 39, perYear: 468 },
      { currency: "EUR", perMonth: 10, perYear: 120 },
    ]);
  });
});

describe("formulas", () => {
  const known = ["Price", "Seats", "Paid", "Budget", "Spent", "Total"];
  const evaluate = (source: string, values: Record<string, number | null>) => {
    const compiled = compileFormula(source, known);
    if (!compiled.ok) throw new Error(compiled.error.kind);
    return compiled.formula.evaluate((name) => values[name] ?? null);
  };

  it("evaluates the documented examples without eval", () => {
    expect(evaluate("{Price} * 12", { Price: 29 })).toBe(348);
    expect(evaluate("round({Total} / {Seats}, 1)", { Total: 10, Seats: 3 })).toBe(3.3);
    expect(evaluate("max({Budget} - {Spent}, 0)", { Budget: 5, Spent: 9 })).toBe(0);
    expect(evaluate("{Paid} * {Price}", { Paid: 1, Price: 7 })).toBe(7);
    expect(evaluate("{price} × 2 ÷ 4 − 1", { Price: 10 })).toBe(4);
    expect(evaluate("-(1 + 2) * abs(-3) + sum(1, 2, 3) + min(4, 2)", {})).toBe(-1);
  });

  it("counts an empty value as 0 and leaves a division by zero empty", () => {
    expect(evaluate("{Price} + 1", { Price: null })).toBe(1);
    expect(evaluate("{Total} / {Seats}", { Total: 4, Seats: 0 })).toBeNull();
  });

  it("flags mistakes", () => {
    expect(compileFormula("{Cost} * 2", known)).toEqual({
      ok: false,
      error: { kind: "unknown_property", name: "Cost" },
    });
    expect(compileFormula("round({Price}", known)).toEqual({ ok: false, error: { kind: "missing_bracket" } });
    expect(compileFormula("{Price", known)).toEqual({ ok: false, error: { kind: "missing_bracket" } });
    expect(compileFormula("", known)).toEqual({ ok: false, error: { kind: "empty" } });
    expect(compileFormula("process.exit(1)", known).ok).toBe(false);
    expect(compileFormula("constructor(1)", known)).toEqual({
      ok: false,
      error: { kind: "unknown_function", name: "constructor" },
    });
    expect(compileFormula("1 +", known).ok).toBe(false);
  });
});

describe("type inference", () => {
  it("guesses a property type from the column name and SQL type", () => {
    expect(inferCollectionMeta("price", "REAL").type).toBe("price");
    expect(inferCollectionMeta("renews_on", "TEXT").type).toBe("date");
    expect(inferCollectionMeta("website", "TEXT").type).toBe("url");
    expect(inferCollectionMeta("email", "TEXT").type).toBe("email");
    expect(inferCollectionMeta("is_active", "INTEGER").type).toBe("checkbox");
    expect(inferCollectionMeta("seats", "INTEGER").type).toBe("number");
    expect(inferCollectionMeta("notes", "TEXT").type).toBe("text");
  });
});
