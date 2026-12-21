import test from "node:test";
import assert from "node:assert/strict";
import {
  environmentMatches,
  isWithinOfficeWindow,
} from "../lib/config-window";

test("blocks config changes outside office weekdays", () => {
  assert.equal(
    isWithinOfficeWindow(
      "SAT",
      10 * 60,
      ["MON", "TUE", "WED", "THU", "FRI"],
      "08:00",
      "17:30",
    ),
    false,
  );
  assert.equal(
    isWithinOfficeWindow(
      "MON",
      18 * 60,
      ["MON", "TUE", "WED", "THU", "FRI"],
      "08:00",
      "17:30",
    ),
    false,
  );
});

test("allows config changes inside office window", () => {
  assert.equal(
    isWithinOfficeWindow(
      "FRI",
      12 * 60,
      ["MON", "TUE", "WED", "THU", "FRI"],
      "08:00",
      "17:30",
    ),
    true,
  );
});

test("allows Saturday config changes only from 08:00 through 12:00", () => {
  assert.equal(
    isWithinOfficeWindow(
      "SAT",
      11 * 60,
      ["MON", "TUE", "WED", "THU", "FRI", "SAT"],
      "08:00",
      "12:00",
    ),
    true,
  );
  assert.equal(
    isWithinOfficeWindow(
      "SAT",
      13 * 60,
      ["MON", "TUE", "WED", "THU", "FRI", "SAT"],
      "08:00",
      "12:00",
    ),
    false,
  );
});

test("rejects UAT worker assigned to PROD storage", () => {
  assert.equal(environmentMatches("UAT", "PROD"), false);
  assert.equal(environmentMatches("PROD", "PROD"), true);
});
