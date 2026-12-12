import { test } from "node:test";
import assert from "node:assert/strict";
import { parseAmount, formatAmount, toDecimal, parseDuration, formatDuration, AmountError, UNIT } from "../src/cli/amount.js";

test("amounts are read in PAS", () => {
  assert.equal(parseAmount("0.5"), UNIT / 2n);
  assert.equal(parseAmount("20"), 20n * UNIT);
  assert.equal(parseAmount("20 PAS"), 20n * UNIT);
  assert.equal(parseAmount("1.25pas"), 125n * (UNIT / 100n));
  assert.equal(parseAmount(".5"), UNIT / 2n);
  assert.equal(parseAmount("1,250.5"), 12505n * (UNIT / 10n));
  assert.equal(parseAmount("0.0000000001"), 1n);
  assert.equal(parseAmount("5000planck"), 5000n);
  assert.equal(parseAmount("10_000_000_000 planck"), UNIT);
});

test("a planck-sized bare number is refused with the PAS it meant", () => {
  assert.throws(() => parseAmount("10000000000", "value"), (e: Error) => {
    assert.ok(e instanceof AmountError);
    assert.match(e.message, /is 1\.00 PAS, so write --value 1\b/);
    return true;
  });
  assert.equal(parseAmount("10000000000 PAS"), 10_000_000_000n * UNIT);
  assert.equal(parseAmount("999999"), 999_999n * UNIT);
});

test("nonsense and over-precise amounts are refused", () => {
  for (const bad of ["", "-1", "1e3", "abc", "1.2.3", "0.00000000001", "PAS", "1,25"]) {
    assert.throws(() => parseAmount(bad), AmountError, bad);
  }
});

test("amounts print in PAS without rounding anything away", () => {
  assert.equal(formatAmount(UNIT), "1.00 PAS");
  assert.equal(formatAmount(UNIT / 2n), "0.50 PAS");
  assert.equal(formatAmount(4_000_000_000n), "0.40 PAS");
  assert.equal(formatAmount(40_000_000n), "0.004 PAS");
  assert.equal(formatAmount(1n), "0.0000000001 PAS");
  assert.equal(formatAmount(12_500n * UNIT), "12,500.00 PAS");
  assert.equal(formatAmount(0n), "0.00 PAS");
  assert.equal(formatAmount(3n * UNIT, false), "3.00");
  assert.equal(toDecimal(12_500n * UNIT), "12500.00");
  assert.equal(toDecimal(40_000_000n), "0.004");
});

test("durations", () => {
  assert.equal(parseDuration("1500", "interval", "ms"), 1500);
  assert.equal(parseDuration("1.5s", "interval", "ms"), 1500);
  assert.equal(parseDuration("1d", "interval", "ms"), 86_400_000);
  assert.equal(parseDuration("7d", "interval", "ms"), 604_800_000);
  assert.equal(parseDuration("600", "approval-wait", "s"), 600_000);
  assert.equal(parseDuration("10m", "approval-wait", "s"), 600_000);
  assert.throws(() => parseDuration("soon", "interval", "ms"), AmountError);
  assert.equal(formatDuration(1500), "1.5 seconds");
  assert.equal(formatDuration(86_400_000), "1 day");
  assert.equal(formatDuration(600_000), "10 minutes");
});
