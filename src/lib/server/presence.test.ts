import assert from "node:assert/strict";
import test from "node:test";
import { markOnline, onlineTotals } from "./presence";

test("presence deduplicates tabs and only counts rooms with a currently online member", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const host = { Id: "one", Name: "Host", DeviceId: "tab-one" };
  const guest = { Id: "two", Name: "Guest", DeviceId: "tab-two" };
  const solo = { Id: "three", Name: "Solo", DeviceId: "tab-three" };

  markOnline("test", host, "room-one");
  markOnline("test", guest, "room-one");
  markOnline("test", solo, null);
  assert.deepEqual(onlineTotals(), { participants: 3, rooms: 1 });

  t.mock.timers.tick(45_000);
  markOnline("test", { ...host, DeviceId: "second-tab" }, null);
  assert.deepEqual(onlineTotals(), { participants: 3, rooms: 1 });

  t.mock.timers.tick(75_000);
  assert.deepEqual(onlineTotals(), { participants: 1, rooms: 0 });
  t.mock.timers.tick(45_000);
  assert.deepEqual(onlineTotals(), { participants: 0, rooms: 0 });
});
