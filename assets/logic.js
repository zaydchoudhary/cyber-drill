/* Cyber Drill — scheduling and queue selection.
 *
 * Kept apart from the UI on purpose: it is the only logic worth testing, and
 * test/test_logic.js loads this exact file, so the tests check what ships.
 */
"use strict";
(function (root) {
  var DAILY = 8;                                // questions per sitting
  var INTERVALS = [1, 1, 2, 4, 8, 16, 32];      // days until the next review, indexed by box
  var PASS = 0.6;                               // share of rubric points that counts as correct

  function today() { return new Date().toISOString().slice(0, 10); }

  function addDays(iso, n) {
    var d = new Date(iso + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }

  /* Leitner boxes: right moves up one and waits longer, wrong drops to box 1.
     ponytail: fixed intervals, not SM-2. Add ease factors only if recall data says these drift. */
  function schedule(prev, correct) {
    var box = correct ? Math.min(((prev && prev.box) || 0) + 1, INTERVALS.length - 1) : 1;
    return {
      box: box,
      due: addDays(today(), INTERVALS[box]),
      right: ((prev && prev.right) || 0) + (correct ? 1 : 0),
      wrong: ((prev && prev.wrong) || 0) + (correct ? 0 : 1),
      last: today()
    };
  }

  /* Due questions first (most overdue first), then ones never seen, round-robin across
     topics WHILE filling so the DAILY cap can never return eight questions from one topic.
     tier is "easy", "hard" or "mixed"; topic is a code or falsy for all. */
  function pickQueue(questions, progress, tier, topic, limit) {
    var cap = limit || DAILY, t = today(), due = [], fresh = [], i, q, p;
    for (i = 0; i < questions.length; i++) {
      q = questions[i];
      if (!q || !q.id || !q.q || !q.tier) continue;
      if (tier && tier !== "mixed" && q.tier !== tier) continue;
      if (topic && q.topic !== topic) continue;
      p = progress[q.id];
      if (!p) fresh.push(q);
      else if (p.due <= t) due.push(q);
    }
    due.sort(function (a, b) { return progress[a.id].due < progress[b.id].due ? -1 : 1; });

    var byTopic = {}, order = [], all = due.concat(fresh);
    for (i = 0; i < all.length; i++) {
      if (!byTopic[all[i].topic]) { byTopic[all[i].topic] = []; order.push(all[i].topic); }
      byTopic[all[i].topic].push(all[i]);
    }
    var out = [], took = true;
    while (took && out.length < cap) {
      took = false;
      for (i = 0; i < order.length; i++) {
        if (out.length >= cap) break;
        if (byTopic[order[i]].length) { out.push(byTopic[order[i]].shift()); took = true; }
      }
    }
    return out;
  }

  /* How many rubric points a written answer needs to count as correct. */
  function passed(hitCount, total) { return total > 0 && hitCount / total >= PASS; }

  var api = { DAILY: DAILY, INTERVALS: INTERVALS, PASS: PASS, today: today,
              addDays: addDays, schedule: schedule, pickQueue: pickQueue, passed: passed };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.DrillLogic = api;
})(typeof window !== "undefined" ? window : null);
