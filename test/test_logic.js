/* Checks the scheduling and queue logic that ships in assets/logic.js.
 * Run: node test/test_logic.js        (no dependencies, no framework)
 */
"use strict";
const assert = require("assert");
const { schedule, pickQueue, addDays, today, passed, INTERVALS, DAILY, PASS } =
  require("../assets/logic.js");

const now = today();
assert.match(now, /^\d{4}-\d{2}-\d{2}$/, "today() is an ISO date");

// boxes climb, cap at the last interval, a miss resets to 1
let p;
for (const want of [1, 2, 3, 4, 5, 6, 6]) {
  p = schedule(p, true);
  assert.strictEqual(p.box, want);
}
assert.strictEqual(p.right, 7);
assert.strictEqual(p.wrong, 0);
p = schedule(p, false);
assert.strictEqual(p.box, 1, "a miss drops to box 1 from the top box");
assert.strictEqual(p.wrong, 1);
assert.strictEqual(p.due, addDays(now, 1), "box 1 comes back tomorrow");
assert.strictEqual(schedule({ box: 3 }, true).due, addDays(now, INTERVALS[4]));
assert.strictEqual(p.last, now);

// the pass mark is what the UI and the docs both claim
assert.strictEqual(PASS, 0.6);
assert.ok(passed(3, 5) && !passed(2, 5), "3 of 5 passes, 2 of 5 does not");
assert.ok(!passed(0, 0), "an empty rubric never passes");

// a fixture with two topics and both tiers
const bank = [];
for (let i = 0; i < 6; i++) bank.push({ id: "net-" + i, q: "q", topic: "net", tier: i < 3 ? "easy" : "hard" });
for (let i = 0; i < 6; i++) bank.push({ id: "soc-" + i, q: "q", topic: "soc", tier: i < 3 ? "easy" : "hard" });

// a full sitting alternates topics instead of exhausting one
let q = pickQueue(bank, {}, "mixed");
assert.strictEqual(q.length, DAILY);
assert.deepStrictEqual(q.map((x) => x.topic),
  ["net", "soc", "net", "soc", "net", "soc", "net", "soc"]);

// tier filter is exact and still spreads topics
for (const tier of ["easy", "hard"]) {
  const got = pickQueue(bank, {}, tier);
  assert.ok(got.length > 0);
  assert.ok(got.every((x) => x.tier === tier), tier + " must not leak the other tier");
  assert.deepStrictEqual([...new Set(got.map((x) => x.topic))].sort(), ["net", "soc"]);
}
assert.strictEqual(new Set(pickQueue(bank, {}, "mixed").map((x) => x.tier)).size, 2,
  "mixed is the only value that crosses tiers");

// topic filter
assert.ok(pickQueue(bank, {}, "mixed", "soc").every((x) => x.topic === "soc"));
assert.strictEqual(pickQueue(bank, {}, "mixed", "nope").length, 0);

// due beats unseen, future-due is excluded, most overdue comes first
const prog = {
  "net-0": { id: "net-0", due: addDays(now, 5), box: 3 },
  "soc-2": { id: "soc-2", due: addDays(now, -3), box: 1 },
  "soc-1": { id: "soc-1", due: addDays(now, -1), box: 2 }
};
q = pickQueue(bank, prog, "easy");
assert.ok(!q.some((x) => x.id === "net-0"), "a question due in the future must not appear");
assert.strictEqual(q[0].id, "soc-2", "the most overdue question comes first");

// nothing due and nothing new is empty, not a crash
assert.deepStrictEqual(pickQueue([{ id: "a-1", q: "q", topic: "a", tier: "easy" }],
  { "a-1": { id: "a-1", due: addDays(now, 2) } }, "easy"), []);
assert.deepStrictEqual(pickQueue([{ id: "a-1", q: "q", topic: "a", tier: "easy" }], {}, "hard"), []);

// malformed records are skipped rather than rendered
assert.deepStrictEqual(
  pickQueue([null, {}, { id: "x-1" }, { id: "x-2", q: "q" }, { id: "x-3", q: "q", topic: "x", tier: "easy" }],
            {}, "mixed").map((x) => x.id), ["x-3"]);

// an explicit limit is honoured
assert.strictEqual(pickQueue(bank, {}, "mixed", "", 3).length, 3);

console.log("logic: all checks pass");
