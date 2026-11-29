/* Cyber Drill.
 *
 * Runs in two places from one file:
 *   - a published Claude artifact, where window.claude grants a shared database,
 *     a model to grade and tutor with, and dictation
 *   - a static site (GitHub Pages), where data is JSON in the repo, progress is
 *     localStorage, and grading is either self-marked or done with the reader's
 *     own API key, which they supply and which never leaves their browser
 *
 * Security posture, since this is a security tool and people will read it:
 *   - every node is built with createElement/textContent. Nothing, above all
 *     nothing from an RSS feed, is ever assigned to innerHTML.
 *   - external hrefs are parsed with URL() and dropped unless http(s).
 *   - no third-party scripts, styles or fonts, so there is nothing to pin and
 *     no supply chain to inherit.
 */
"use strict";
(function () {
  var L = window.DrillLogic;
  var TOPICS = {
    soc: "SOC / blue team", cert: "Security concepts", itops: "IT operations",
    net: "Networking", consult: "Consulting / supply chain"
  };
  var KEY = { prog: "cyberdrill.progress", meta: "cyberdrill.meta", tier: "cyberdrill.tier",
              topic: "cyberdrill.topic", apikey: "cyberdrill.apikey" };
  var MODEL = "claude-sonnet-5-5";

  var state = {
    mode: "site", db: null, sample: null, dict: null,
    questions: [], progress: {}, meta: {}, brief: null,
    queue: [], at: 0, results: [], marked: null,
    tier: "mixed", topic: "", view: "drill",
    listening: false, spoken: "", thread: [], busy: false
  };

  /* ---------------------------------------------------------------- dom */
  function el(tag, attrs, kids) {
    var n = document.createElement(tag), k;
    if (attrs) for (k in attrs) {
      if (k === "text") n.textContent = attrs[k];
      else if (k === "class") n.className = attrs[k];
      else if (k.slice(0, 2) === "on") n[k] = attrs[k];
      else if (attrs[k] !== null && attrs[k] !== undefined && attrs[k] !== false) {
        n.setAttribute(k, attrs[k] === true ? "" : String(attrs[k]));
      }
    }
    (kids || []).forEach(function (c) { if (c) n.append(c); });
    return n;
  }
  /* `backticks` become <code>, with no HTML parsing anywhere in the path */
  function rich(s) {
    var frag = document.createDocumentFragment();
    String(s == null ? "" : s).split(/`([^`]+)`/).forEach(function (part, i) {
      if (i % 2) frag.append(el("code", { text: part }));
      else if (part) frag.append(document.createTextNode(part));
    });
    return frag;
  }
  function safeUrl(u) {
    try {
      var x = new URL(String(u), location.href);
      return (x.protocol === "https:" || x.protocol === "http:") ? x.href : null;
    } catch (e) { return null; }
  }
  function link(href, text, cls) {
    var h = safeUrl(href);
    if (!h) return el("span", { text: text, class: cls || null });
    return el("a", { href: h, target: "_blank", rel: "noopener noreferrer",
                     referrerpolicy: "no-referrer", text: text, class: cls || null });
  }
  function mount(node) {
    var m = document.getElementById("main");
    m.replaceChildren(node);
  }
  function pct(n) { return Math.round(n * 100) + "%"; }

  /* ------------------------------------------------------------- storage */
  function lsGet(k, fallback) {
    try { var v = localStorage.getItem(k); return v === null ? fallback : JSON.parse(v); }
    catch (e) { return fallback; }
  }
  function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  function apiKey() { try { return sessionStorage.getItem(KEY.apikey) || ""; } catch (e) { return ""; } }

  function saveProgress(id) {
    if (state.mode === "artifact" && state.db) {
      return state.db.collection("progress").doc(id).set(state.progress[id]).catch(function () {});
    }
    lsSet(KEY.prog, state.progress);
    return Promise.resolve();
  }
  function saveMeta() {
    if (state.mode === "artifact" && state.db) {
      return state.db.doc("meta/stats").set(state.meta).catch(function () {});
    }
    lsSet(KEY.meta, state.meta);
    return Promise.resolve();
  }

  /* ---------------------------------------------------------------- boot */
  function boot() {
    state.tier = lsGet(KEY.tier, "mixed");
    state.topic = lsGet(KEY.topic, "");
    routeFromHash();
    window.addEventListener("hashchange", function () {
      routeFromHash();
      // a #q=... link has to rebuild the sitting, not just redraw the one on screen
      if (state.jumpTo && state.questions.length) newSitting(); else draw();
    });

    var claude = window.claude && window.claude.use ? window.claude : null;
    var ready = claude
      ? Promise.all([claude.use("db"), claude.use("sample"), claude.use("dictation")])
          .then(function (r) { state.db = r[0]; state.sample = r[1]; state.dict = r[2]; })
          .catch(function () {})
      : Promise.resolve();

    ready.then(function () {
      state.mode = state.db ? "artifact" : "site";
      wireDictation();
      return state.mode === "artifact" ? loadFromStore() : loadFromFiles();
    }).then(function () {
      if (!state.questions.length) throw new Error("no questions were loaded");
      newSitting();
    }).catch(function (e) {
      mount(leaf("Could not load", [
        p("The question set did not load: " + (e && (e.message || e.code) || "unknown error") + "."),
        p(state.mode === "artifact"
          ? "If this page is open outside Claude, or you are signed out, the shared store is unreachable."
          : "The site needs data/bank.json alongside it. If you are opening the file directly from disk, "
            + "serve the folder over HTTP instead — browsers refuse to fetch local files.")
      ]));
    });
  }

  function loadFromStore() {
    return Promise.all([
      state.db.doc("bank/all").get(),
      state.db.collection("progress").get(),
      state.db.doc("meta/stats").get(),
      state.db.doc("brief/latest").get()
    ]).then(function (r) {
      var bank = (r[0] && r[0].data ? r[0].data() : r[0]) || {};
      state.questions = (bank.questions || []);
      var docs = (r[1] && r[1].docs) || r[1] || [];
      docs.forEach(function (d) { var v = d.data ? d.data() : d; if (v && v.id) state.progress[v.id] = v; });
      state.meta = (r[2] && r[2].data ? r[2].data() : r[2]) || {};
      state.brief = (r[3] && r[3].data ? r[3].data() : r[3]) || null;
    });
  }

  function loadFromFiles() {
    var bust = "?v=" + new Date().toISOString().slice(0, 10);
    return fetch("data/bank.json" + bust, { credentials: "omit" })
      .then(function (r) { if (!r.ok) throw new Error("bank.json returned " + r.status); return r.json(); })
      .then(function (bank) {
        state.questions = (bank && bank.questions) || [];
        state.progress = lsGet(KEY.prog, {}) || {};
        state.meta = lsGet(KEY.meta, {}) || {};
        return fetch("data/brief.json" + bust, { credentials: "omit" })
          .then(function (r) { return r.ok ? r.json() : null; })
          .then(function (b) { state.brief = b; })
          .catch(function () { state.brief = null; });
      });
  }

  /* -------------------------------------------------------------- routing */
  function routeFromHash() {
    var h = (location.hash || "").replace(/^#/, "");
    if (!h) { state.view = "drill"; return; }
    var m = /^q=([a-z]+-\d+)$/.exec(h);
    if (m) { state.view = "drill"; state.jumpTo = m[1]; return; }
    state.view = ["drill", "brief", "progress", "about"].indexOf(h) >= 0 ? h : "drill";
  }
  function go(view) {
    state.view = view;
    location.hash = view === "drill" ? "" : view;
    draw();
  }

  function newSitting() {
    state.queue = L.pickQueue(state.questions, state.progress, state.tier, state.topic);
    state.at = 0; state.results = [];
    if (state.jumpTo) {
      var one = state.questions.filter(function (q) { return q.id === state.jumpTo; });
      if (one.length) state.queue = one.concat(state.queue.filter(function (q) { return q.id !== one[0].id; }));
      state.jumpTo = null;
    }
    draw();
  }

  /* --------------------------------------------------------------- chrome */
  function draw() {
    document.querySelectorAll(".tab").forEach(function (b) {
      if (b.dataset.view === state.view) b.setAttribute("aria-current", "page");
      else b.removeAttribute("aria-current");
    });
    drawColophon();
    if (state.view === "brief") return viewBrief();
    if (state.view === "progress") return viewProgress();
    if (state.view === "about") return viewAbout();
    viewDrill();
  }

  function drawColophon() {
    var bar = document.getElementById("colophon");
    if (!state.questions.length) { bar.replaceChildren(); return; }
    var all = Object.keys(state.progress).map(function (k) { return state.progress[k]; });
    var r = 0, w = 0;
    all.forEach(function (p) { r += p.right || 0; w += p.wrong || 0; });
    var kids = [];
    if (state.view === "drill" && state.queue.length) {
      kids.push(el("span", { text: Math.min(state.at + 1, state.queue.length) + " of " + state.queue.length }));
      kids.push(el("span", { class: "sep", text: "·" }));
    }
    kids.push(el("span", { text: (state.meta.streak || 0) + " day streak" }));
    if (r + w) {
      kids.push(el("span", { class: "sep", text: "·" }));
      kids.push(el("span", { text: pct(r / (r + w)) + " of " + (r + w) + " marked right" }));
    }
    if (state.view === "drill") {
      var set = el("span", { class: "set" });
      ["easy", "hard", "mixed"].forEach(function (t) {
        set.append(el("button", {
          type: "button", text: t, "aria-pressed": t === state.tier,
          onclick: function () { state.tier = t; lsSet(KEY.tier, t); newSitting(); }
        }));
      });
      kids.push(set);
    }
    bar.replaceChildren.apply(bar, kids);
  }

  function p(text) { return el("p", { text: text }); }
  function leaf(heading, kids) {
    return el("section", { class: "leaf" }, [heading ? el("h2", { text: heading }) : null].concat(kids));
  }

  /* ----------------------------------------------------------- drill view */
  function viewDrill() {
    state.marked = null; state.thread = []; state.spoken = "";
    if (!state.queue.length) {
      return mount(leaf("Nothing due" + (state.tier === "mixed" ? "" : " in " + state.tier), [
        p("Everything you have seen in this set is scheduled for a later day — that is the spacing working, "
          + "not a fault. Switch set above, or read the brief."),
        el("p", {}, [el("button", { class: "quiet", type: "button", text: "Read today's brief",
                                    onclick: function () { go("brief"); } })])
      ]));
    }
    if (state.at >= state.queue.length) return viewDone();

    var q = state.queue[state.at], prev = state.progress[q.id];
    var gut = el("div", { class: "gutter" }, [
      el("span", { class: "no", text: "Q" + (state.at + 1) }),
      el("span", { text: q.id })
    ]);
    var meta = el("p", { class: "rubricline" }, [
      el("b", { text: q.tier }),
      document.createTextNode(" — " + (TOPICS[q.topic] || q.topic) + " · "),
      document.createTextNode(q.type === "mc" ? "one answer" : "spoken or written"),
      document.createTextNode(prev ? " · box " + prev.box : " · first look"),
      q.addedOn === L.today() ? el("span", { class: "new", text: " · new today" }) : null
    ]);
    var body = el("div", { class: "body" }, [
      meta,
      el("h2", { class: "ask" }, [rich(q.q)]),
      q.type === "mc" ? optionList(q) : writingDesk(q),
      el("div", { id: "marked", "aria-live": "polite" }),
      tutorPanel(q)
    ]);
    mount(el("article", { class: "problem" }, [gut, body]));
    if (q.type !== "mc") {
      var ta = document.getElementById("answer");
      if (ta) ta.focus();
    }
  }

  function optionList(q) {
    var list = el("ul", { class: "options" });
    q.choices.forEach(function (c, i) {
      list.append(el("li", {}, [
        el("button", {
          class: "opt", type: "button", "data-i": i, "aria-pressed": "false",
          onclick: function () { markMC(q, i); }
        }, [el("span", { class: "ltr", text: "(" + String.fromCharCode(97 + i) + ")" }),
            el("span", { class: "txt" }, [rich(c)])])
      ]));
    });
    return list;
  }

  function writingDesk(q) {
    var wrap = el("div");
    if (state.dict) {
      wrap.append(el("button", { class: "mic", id: "mic", type: "button", onclick: toggleMic },
        [el("span", { class: "led" }), el("span", { id: "miclabel", text: "Speak your answer" })]));
    }
    wrap.append(el("textarea", {
      id: "answer", rows: 8, "aria-label": "Your answer",
      placeholder: state.dict ? "Talk it through, or type it." : "Answer the way you would say it out loud."
    }));
    wrap.append(el("p", { class: "aside",
      text: q.rubric.length + " points in the rubric. Bullets are fine — an interviewer hears structure." }));
    var row = el("div", { class: "actions" }, [
      el("button", { class: "go", id: "submit", type: "button", text: "Submit",
                     onclick: function () { submitWritten(q); } })
    ]);
    if (!canGrade()) {
      row.append(el("button", { class: "quiet", id: "selfmark", type: "button",
        text: "Show the rubric and mark it myself", onclick: function () { showWritten(q, null); } }));
    }
    if (state.queue.length - state.at > 1) {
      row.append(el("button", { class: "quiet", id: "skip", type: "button", text: "Skip",
                                onclick: skip }));
    }
    wrap.append(row);
    return wrap;
  }

  function footnote(q) {
    return el("div", { class: "footnote" }, [
      el("span", { class: "concept", text: "Review: " + q.concept }),
      link(q.source, q.sourceTitle || "source"),
      el("span", { text: "checked " + (q.verified || "—") }),
      el("button", { class: "quiet push", id: "flag", type: "button", text: "Flag as wrong",
                     onclick: function (e) { flag(q, e.target); } })
    ]);
  }

  function flag(q, btn) {
    btn.disabled = true;
    btn.textContent = "Flagged for review";
    var rec = { id: q.id, flaggedOn: L.today(), source: q.source, q: q.q, status: "open" };
    if (state.mode === "artifact" && state.db) {
      state.db.collection("flags").doc(q.id).set(rec).catch(function () {
        btn.textContent = "Could not reach the store";
      });
    } else {
      var open = lsGet("cyberdrill.flags", {}) || {};
      open[q.id] = rec; lsSet("cyberdrill.flags", open);
      btn.textContent = "Flagged — see About to report it";
    }
  }

  function mark(correct) {
    var g = document.querySelector(".gutter");
    if (g) g.append(el("span", { class: "mark " + (correct ? "ok" : "no"),
                                 text: correct ? "✓" : "✗", "aria-hidden": "true" }));
  }

  function markMC(q, choice) {
    var correct = choice === q.answer;
    state.marked = { correct: correct, chose: q.choices[choice] };
    document.querySelectorAll(".opt").forEach(function (b, i) {
      b.disabled = true;
      b.setAttribute("aria-pressed", String(i === choice));
      if (i === q.answer) b.classList.add("correct");
      else if (i === choice) b.classList.add("chosen-wrong");
      else b.classList.add("muted");
    });
    mark(correct);
    var out = document.getElementById("marked");
    out.replaceChildren(
      el("div", { class: "marked" }, [
        el("p", { class: "verdict " + (correct ? "ok" : "no"), text: correct ? "Correct" : "Not quite" }),
        el("p", {}, [rich(q.explain)])
      ]),
      footnote(q),
      el("div", { class: "actions" }, [
        el("button", { class: "go", id: "next", type: "button", text: "Next", onclick: next })
      ])
    );
    refreshPrompts();
    commit(q, correct);
  }

  /* ------------------------------------------------------------- grading */
  function canGrade() { return !!(state.sample || apiKey()); }

  var GRADE_SPEC =
    "Decide for each rubric point whether the answer covers it. Accept equivalent wording, correct "
    + "reasoning expressed differently, and domain synonyms; do not require exact phrasing, and do not "
    + "credit a point the answer never addresses.\n\n"
    + "Reply with JSON only, no prose outside it:\n"
    + '{"hits":[rubric indices covered],'
    + '"strong":"one or two sentences on the best thing about this answer, quoting their own words where you can",'
    + '"missing":"the one omission or error that costs them most in an interview, and why it matters",'
    + '"phrase":"one or two sentences showing how to say the central point crisply, in the first person as if the candidate is speaking",'
    + '"study":"one concrete thing to go and learn or practise next, specific enough to act on today"}';

  function gradePrompt(q, answer) {
    return "You are a demanding but fair interviewer grading a spoken cybersecurity interview answer, "
      + "then teaching from it. The candidate is a cybersecurity undergraduate going for SOC, IT, "
      + "networking and consulting internships.\n\nQUESTION:\n" + q.q
      + "\n\nRUBRIC POINTS (0-indexed):\n"
      + q.rubric.map(function (r, i) { return i + ". " + r; }).join("\n")
      + "\n\nCANDIDATE ANSWER:\n" + answer + "\n\n" + GRADE_SPEC;
  }

  /* The reader's own key, used from their own browser, sent only to Anthropic. */
  function askAnthropic(messages, system) {
    var key = apiKey();
    if (!key) return Promise.reject(new Error("no key"));
    return fetch("https://api.anthropic.com/v1/messages", {
      method: "POST", credentials: "omit", referrerPolicy: "no-referrer",
      headers: {
        "content-type": "application/json",
        "x-api-key": key,
        "anthropic-version": "2023-06-01",
        "anthropic-dangerous-direct-browser-access": "true"
      },
      body: JSON.stringify({
        model: MODEL, max_tokens: 1024,
        system: system || undefined,
        messages: messages
      })
    }).then(function (r) {
      if (!r.ok) {
        return r.text().then(function (t) {
          throw new Error("the API returned " + r.status + (r.status === 401 ? " — check the key" : "") +
                          (t && t.length < 220 ? ": " + t : ""));
        });
      }
      return r.json();
    }).then(function (j) {
      return (j.content || []).filter(function (b) { return b.type === "text"; })
        .map(function (b) { return b.text; }).join("");
    });
  }

  function gradeJSON(q, answer) {
    if (state.sample) {
      return state.sample.json(gradePrompt(q, answer), { modelTier: "default", cache: false });
    }
    return askAnthropic([{ role: "user", content: gradePrompt(q, answer) }],
                        "Reply with a single JSON object and nothing else.")
      .then(function (text) {
        var s = text.indexOf("{"), e = text.lastIndexOf("}");
        if (s < 0 || e < s) throw new Error("the grader did not return JSON");
        return JSON.parse(text.slice(s, e + 1));
      });
  }

  function submitWritten(q) {
    var ta = document.getElementById("answer"), answer = ta.value.trim();
    if (answer.length < 20) {
      document.getElementById("marked").replaceChildren(
        el("div", { class: "marked" }, [p("A sentence or two at least — say it the way you would in the room.")]));
      ta.focus();
      return;
    }
    hush();
    if (!canGrade()) return showWritten(q, null);
    var btn = document.getElementById("submit");
    btn.disabled = true; btn.textContent = "Marking…";
    gradeJSON(q, answer).then(function (out) {
      var hits = [];
      if (out && Array.isArray(out.hits)) {
        out.hits.forEach(function (n) {
          if (Number.isInteger(n) && n >= 0 && n < q.rubric.length && hits.indexOf(n) < 0) hits.push(n);
        });
      }
      showWritten(q, {
        hits: hits, answer: answer,
        strong: out && out.strong || "", missing: out && out.missing || "",
        phrase: out && out.phrase || "", study: out && out.study || ""
      });
    }).catch(function (e) {
      document.getElementById("marked").replaceChildren(
        el("div", { class: "marked" }, [
          el("p", { class: "verdict", text: "The grader could not be reached" }),
          p((e && e.message) || "unknown error"),
          p("Mark it against the rubric yourself — the schedule only needs an honest verdict.")
        ]));
      showWritten(q, null, true);
    });
  }

  function showWritten(q, g, keep) {
    var hits = g ? g.hits : [];
    var ratio = g ? hits.length / q.rubric.length : 0;
    var ok = g ? L.passed(hits.length, q.rubric.length) : false;
    state.marked = g ? { correct: ok, hits: hits, answer: g.answer } : null;

    var checklist = el("ul", { class: "checklist" });
    q.rubric.forEach(function (r, i) {
      var hit = g ? hits.indexOf(i) >= 0 : null;
      checklist.append(el("li", { class: hit === null ? "" : hit ? "got" : "lost" }, [
        el("span", { class: "m", "aria-hidden": "true", text: hit === null ? "·" : hit ? "✓" : "✗" }),
        el("span", {}, [rich(r)])
      ]));
    });

    var box = el("div", { class: "marked" });
    if (g) {
      box.append(el("p", { class: "verdict " + (ok ? "ok" : "no") }, [
        document.createTextNode(ok ? "Good enough for the room" : "Not there yet"),
        el("span", { class: "tally", text: hits.length + " of " + q.rubric.length + " · " + pct(ratio) })
      ]));
      mark(ok);
    } else {
      box.append(el("p", { class: "verdict", text: "The rubric" }));
      box.append(p("Mark yourself honestly. The spacing only helps if the input is true."));
    }
    box.append(checklist);
    if (g) {
      [["What worked", g.strong, ""], ["The gap that costs you", g.missing, ""],
       ["Say it like this", g.phrase, "quote"], ["Do this next", g.study, ""]]
        .forEach(function (b) {
          if (!b[1]) return;
          box.append(el("div", { class: "lesson " + b[2] }, [el("h3", { text: b[0] }), el("p", { text: b[1] })]));
        });
    }

    var row = el("div", { class: "actions" });
    if (g) {
      row.append(el("button", { class: "go", id: "next", type: "button", text: "Next",
        onclick: function () { commit(q, ok).then(next); } }));
      row.append(el("button", { class: "quiet", type: "button", text: "That was harsh — count it",
        onclick: function () { commit(q, true).then(next); } }));
    } else {
      row.append(el("button", { class: "go", id: "covered", type: "button", text: "I covered it",
        onclick: function () { state.marked = { correct: true, hits: [], answer: "" }; commit(q, true).then(next); } }));
      row.append(el("button", { class: "quiet", type: "button", text: "I missed it",
        onclick: function () { state.marked = { correct: false, hits: [], answer: "" }; commit(q, false).then(next); } }));
    }

    var out = document.getElementById("marked");
    if (!keep) out.replaceChildren();
    out.append(box, footnote(q), row);
    refreshPrompts();
  }

  var done = {};
  function commit(q, correct) {
    if (done[q.id]) return Promise.resolve();
    done[q.id] = true;
    state.results[state.at] = { id: q.id, correct: correct };
    state.progress[q.id] = Object.assign({ id: q.id }, L.schedule(state.progress[q.id], correct));
    var t = L.today(), last = state.meta.lastStudied;
    var metaWrite = Promise.resolve();
    if (last !== t) {
      state.meta = Object.assign({}, state.meta, {
        lastStudied: t, streak: last === L.addDays(t, -1) ? (state.meta.streak || 0) + 1 : 1
      });
      metaWrite = saveMeta();
    }
    drawColophon();
    return Promise.all([saveProgress(q.id), metaWrite]).then(function () {});
  }

  function next() { hush(); state.at++; done = {}; window.scrollTo({ top: 0, behavior: "smooth" });
                    drawColophon(); draw(); }
  function skip() { hush(); state.queue.push(state.queue.splice(state.at, 1)[0]);
                    window.scrollTo({ top: 0, behavior: "smooth" }); draw(); }

  function viewDone() {
    var right = state.results.filter(function (r) { return r && r.correct; }).length;
    var weak = [];
    state.results.forEach(function (r, i) {
      if (r && !r.correct && state.queue[i] && weak.indexOf(state.queue[i].concept) < 0) {
        weak.push(state.queue[i].concept);
      }
    });
    var kids = [p(right + " of " + state.queue.length + " marked right.")];
    if (weak.length) kids.push(p("Worth another look: " + weak.join(", ") + "."));
    kids.push(p("What you missed comes back tomorrow. The rest stretches out: one day, then two, four, eight, "
                + "sixteen, thirty-two."));
    kids.push(el("p", {}, [
      el("button", { class: "go", id: "more", type: "button", text: "Another " + L.DAILY,
        onclick: function (e) {
          var seen = {}; state.queue.forEach(function (q) { seen[q.id] = 1; });
          var extra = L.pickQueue(state.questions.filter(function (q) { return !seen[q.id]; }),
                                  state.progress, state.tier, state.topic);
          if (!extra.length) { e.target.disabled = true; e.target.textContent = "Nothing left due in this set"; return; }
          state.queue = extra; state.at = 0; state.results = []; drawColophon(); draw();
        } })
    ]));
    mount(leaf("That is the sitting", kids));
  }

  /* --------------------------------------------------------------- tutor */
  var BEFORE = [["Hint", "Give me a nudge towards this, without the answer"],
                ["Explain the idea", "Teach me the underlying concept this is testing"],
                ["How do I structure it?", "How should I structure an answer to this question?"]];
  var AFTER = [["A strong answer", "Give me a strong model answer to this question"],
               ["Why were the others wrong?", "Explain why each of the other options is wrong"],
               ["Ask me a follow-up", "Ask me the follow-up question an interviewer would ask next"],
               ["Go deeper", "Teach me the next level of depth on this concept"]];

  function tutorPanel(q) {
    if (!canGrade()) {
      return el("div", { class: "tutor" }, [
        el("h2", { text: "Tutor" }),
        el("p", { class: "offer" }, [
          document.createTextNode("Hints, explanations and model answers need a model. "),
          el("button", { class: "quiet", type: "button", text: "Set that up",
                         onclick: function () { go("about"); } }),
          document.createTextNode(" — or keep marking yourself against the rubric, which works offline.")
        ])
      ]);
    }
    return el("div", { class: "tutor" }, [
      el("h2", { text: "Tutor" }),
      el("div", { class: "prompts", id: "prompts" }),
      el("div", { id: "thread" }),
      el("div", { class: "compose" }, [
        el("textarea", { id: "tutorq", rows: 1, "aria-label": "Ask the tutor about this question",
                         placeholder: "Ask anything about this question",
                         onkeydown: function (e) {
                           if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendTutor(); }
                         } }),
        el("button", { class: "go", id: "tutorsend", type: "button", text: "Ask", onclick: sendTutor })
      ])
    ]);
  }

  function refreshPrompts() {
    var host = document.getElementById("prompts");
    if (!host) return;
    var q = state.queue[state.at];
    var list = (state.marked ? AFTER : BEFORE).filter(function (a) {
      return !(a[0] === "Why were the others wrong?" && q && q.type !== "mc");
    });
    host.replaceChildren.apply(host, list.map(function (a) {
      return el("button", { type: "button", text: a[0], disabled: state.busy,
                            onclick: function () { askTutor(a[1]); } });
    }));
  }

  function sendTutor() {
    var box = document.getElementById("tutorq"), v = box.value.trim();
    if (v) { box.value = ""; askTutor(v); }
  }

  function tutorSystem() {
    var q = state.queue[state.at];
    var s = "You are a patient cybersecurity interview tutor for a cybersecurity undergraduate "
      + "preparing for SOC, IT operations, networking and consulting internships. Teach the idea rather "
      + "than lecturing: be concrete, use plain words, and stay under about 180 words unless asked for "
      + "more.\n\nTHE QUESTION THEY ARE WORKING ON:\n" + q.q
      + "\n\nTOPIC: " + (TOPICS[q.topic] || q.topic) + "\nCONCEPT: " + q.concept + "\nSET: " + q.tier + "\n";
    if (q.type === "mc") {
      s += "OPTIONS:\n" + q.choices.map(function (c, i) {
        return String.fromCharCode(97 + i) + ") " + c;
      }).join("\n") + "\n";
    }
    if (!state.marked) {
      s += "\nTHEY HAVE NOT ANSWERED YET. Hard rule: do not reveal the answer, do not say which option is "
        + "correct, and do not recite the rubric. You may explain the underlying concept in general terms, "
        + "ask a leading question, say how to structure an answer, or point at what to consider. If they ask "
        + "outright for the answer, say you will give it once they have attempted it, and offer a hint.\n";
    } else {
      s += "\nTHEY HAVE ANSWERED, so teach freely — the full answer, why the distractors are wrong, deeper "
        + "detail, follow-up questions.\n";
      if (q.type === "mc") {
        s += "CORRECT OPTION: " + String.fromCharCode(97 + q.answer) + ") " + q.choices[q.answer]
          + "\nEXPLANATION SHOWN TO THEM: " + q.explain
          + "\nTHEY CHOSE: " + (state.marked.chose || "—")
          + " (" + (state.marked.correct ? "correct" : "wrong") + ")\n";
      } else {
        s += "RUBRIC:\n" + q.rubric.map(function (r, i) { return i + ". " + r; }).join("\n") + "\n";
        if (state.marked.hits) s += "POINTS THEY COVERED: " + (state.marked.hits.length ? state.marked.hits.join(", ") : "none") + "\n";
        if (state.marked.answer) s += "THEIR ANSWER:\n" + state.marked.answer + "\n";
      }
    }
    return s;
  }

  function askTutor(text) {
    if (state.busy || !canGrade()) return;
    state.busy = true;
    var send = document.getElementById("tutorsend");
    if (send) send.disabled = true;
    refreshPrompts();
    var thread = document.getElementById("thread");
    thread.append(el("p", { class: "said mine", text: text }));
    var answer = el("p", { class: "said theirs", text: "Thinking…" });
    thread.append(answer);

    state.thread.push({ role: "user", content: text });
    var sys = tutorSystem();
    var work;
    if (state.sample) {
      var msgs = state.thread.map(function (m, i) {
        return i === 0 ? { role: "user", content: sys + "\nTHEIR MESSAGE:\n" + m.content } : m;
      });
      work = state.sample(msgs, {
        modelTier: "default",
        onText: function (ev) { answer.textContent = ev.text; }
      }).then(function (out) { return (out && out.text) || answer.textContent; });
    } else {
      work = askAnthropic(state.thread.slice(), sys);
    }
    work.then(function (text) {
      answer.textContent = text;
      state.thread.push({ role: "assistant", content: text });
    }).catch(function (e) {
      answer.textContent = "The tutor could not be reached: " + ((e && e.message) || "error");
      state.thread.pop();
    }).then(function () {
      state.busy = false;
      if (send) send.disabled = false;
      refreshPrompts();
    });
  }

  /* --------------------------------------------------------------- brief */
  function viewBrief() {
    var b = state.brief;
    if (!b || !Array.isArray(b.items) || !b.items.length) {
      return mount(leaf("No brief yet", [
        p("A job fetches CISA, Krebs, The Hacker News and Bleeping Computer every morning and writes "
          + "the day's items here. If this is a fresh fork, it fills in after the first run.")
      ]));
    }
    var wrap = el("section", {}, [
      el("p", { class: "rubricline" }, [
        el("b", { text: "The brief" }),
        document.createTextNode(" — " + (b.date || "") + " · " + b.items.length + " items"
          + (b.generatedBy ? " · " + b.generatedBy : ""))
      ])
    ]);
    b.items.forEach(function (it) {
      var story = el("article", { class: "story" }, [
        el("h3", {}, [link(it.url, String(it.title || "untitled"))]),
        it.why ? el("p", { text: String(it.why) }) : null,
        it.soWhat ? el("p", { class: "takeaway", text: String(it.soWhat) }) : null,
        el("p", { class: "byline", text: [it.source, it.date].filter(Boolean).join(" · ") })
      ]);
      wrap.append(story);
    });
    mount(wrap);
  }

  /* ------------------------------------------------------------ progress */
  function viewProgress() {
    var t = L.today();
    var seen = state.questions.filter(function (q) { return state.progress[q.id]; }).length;
    var due = state.questions.filter(function (q) {
      return state.progress[q.id] && state.progress[q.id].due <= t;
    }).length;

    function table(cap, rows) {
      var tb = el("tbody");
      rows.forEach(function (r) {
        var ps = r.pool.map(function (q) { return state.progress[q.id]; }).filter(Boolean);
        var right = 0, wrong = 0;
        ps.forEach(function (x) { right += x.right || 0; wrong += x.wrong || 0; });
        tb.append(el("tr", { class: right + wrong ? "" : "none" }, [
          el("td", { text: r.label }),
          el("td", { class: "num", text: right + wrong ? pct(right / (right + wrong)) : "—" }),
          el("td", { class: "num", text: ps.length + " / " + r.pool.length })
        ]));
      });
      return el("table", {}, [
        el("caption", { text: cap }),
        el("thead", {}, [el("tr", {}, [el("th", { text: "" }), el("th", { class: "num", text: "right" }),
                                       el("th", { class: "num", text: "seen" })])]),
        tb
      ]);
    }

    var byTier = ["easy", "hard"].map(function (x) {
      return { label: x, pool: state.questions.filter(function (q) { return q.tier === x; }) };
    });
    var byTopic = Object.keys(TOPICS).map(function (k) {
      return { label: TOPICS[k], pool: state.questions.filter(function (q) { return q.topic === k; }) };
    });

    var missed = Object.keys(state.progress).map(function (k) { return state.progress[k]; })
      .filter(function (x) { return (x.wrong || 0) > 0; })
      .sort(function (a, b) { return (b.wrong || 0) - (a.wrong || 0); }).slice(0, 8);
    var mt = el("tbody");
    if (!missed.length) {
      mt.append(el("tr", { class: "none" }, [el("td", { colspan: 2, text: "Nothing missed yet" })]));
    } else {
      missed.forEach(function (x) {
        var q = state.questions.filter(function (y) { return y.id === x.id; })[0];
        mt.append(el("tr", {}, [
          el("td", {}, [q ? el("a", { href: "#q=" + q.id, text: q.concept,
                                      onclick: function () { state.jumpTo = q.id; } })
                          : document.createTextNode(x.id)]),
          el("td", { class: "num", text: (x.right || 0) + " / " + ((x.right || 0) + (x.wrong || 0)) })
        ]));
      });
    }

    mount(el("section", {}, [
      el("p", { class: "rubricline" }, [
        el("b", { text: "Progress" }),
        document.createTextNode(" — " + seen + " of " + state.questions.length + " attempted · "
          + due + " due now · " + (state.meta.streak || 0) + " day streak")
      ]),
      table("By set", byTier),
      table("By topic", byTopic),
      el("table", {}, [
        el("caption", { text: "Missed most" }),
        el("thead", {}, [el("tr", {}, [el("th", { text: "" }), el("th", { class: "num", text: "right / tries" })])]),
        mt
      ]),
      state.mode === "site" ? el("p", { class: "offer" }, [
        document.createTextNode("Progress is kept in this browser only. "),
        el("button", { class: "quiet", type: "button", text: "Export or import it", onclick: function () { go("about"); } }),
        document.createTextNode(".")
      ]) : null
    ]));
  }

  /* --------------------------------------------------------------- about */
  function viewAbout() {
    var kids = [
      p("A spaced-repetition drill for IT and cybersecurity interviews: concepts an interviewer actually "
        + "asks, graded against a rubric, scheduled so the ones you miss come back sooner."),
      el("h3", { text: "How the scheduling works" }),
      p("Every question sits in a box from 1 to 6. Answer it well and it moves up and you see it again "
        + "later — 1, 2, 4, 8, 16, then 32 days. Miss it and it drops to box 1 and returns tomorrow. "
        + "A written answer counts as right at " + pct(L.PASS) + " of the rubric.")
    ];

    if (state.mode === "site") {
      kids.push(el("h3", { text: "Your progress lives in this browser" }));
      kids.push(p("There are no accounts and no server: what you have answered is in this browser's local "
        + "storage. Clearing site data or switching device loses it, so export a copy if you care."));
      kids.push(el("p", { class: "actions" }, [
        el("button", { class: "quiet", type: "button", text: "Export progress", onclick: exportProgress }),
        el("label", { class: "quiet", for: "importfile", text: "Import progress" }),
        el("input", { id: "importfile", type: "file", accept: "application/json,.json",
                      class: "sr", onchange: importProgress })
      ]));
      kids.push(el("p", { id: "iostatus", class: "said-ok" }));

      kids.push(el("h3", { text: "Grading and the tutor" }));
      kids.push(p("Marking yourself against the rubric needs nothing and works offline. For a graded "
        + "verdict and the tutor, paste an Anthropic API key below. Understand what that means before you do:"));
      kids.push(el("ul", {}, [
        el("li", { text: "The key is held in this tab's session storage, not on disk, and is gone when you close the tab." }),
        el("li", { text: "Requests go from your browser straight to api.anthropic.com. This site has no server and never sees the key." }),
        el("li", { text: "It is your key and your spend. Use one scoped to this and revoke it if in doubt." }),
        el("li", { text: "Any API key in a browser is exposed to anything that can run script on the page. The page loads no third-party code and builds all text as DOM nodes rather than HTML to keep that surface small, but a key in a browser is never as safe as a key on a server." })
      ]));
      var input = el("input", { id: "apikey", type: "password", autocomplete: "off",
                                spellcheck: "false", placeholder: "sk-ant-…", value: apiKey() });
      kids.push(el("label", { class: "field", for: "apikey" }, [el("span", { text: "Anthropic API key" }), input]));
      kids.push(el("p", { class: "actions" }, [
        el("button", { class: "go", type: "button", text: "Use this key", onclick: function () {
          try {
            var v = document.getElementById("apikey").value.trim();
            if (v) sessionStorage.setItem(KEY.apikey, v); else sessionStorage.removeItem(KEY.apikey);
            document.getElementById("keystatus").textContent = v
              ? "Saved for this tab. Grading and the tutor are on." : "Key cleared.";
          } catch (e) {
            document.getElementById("keystatus").textContent = "This browser refused to store it.";
          }
        } }),
        el("button", { class: "quiet", type: "button", text: "Forget it", onclick: function () {
          try { sessionStorage.removeItem(KEY.apikey); } catch (e) {}
          document.getElementById("apikey").value = "";
          document.getElementById("keystatus").textContent = "Key cleared.";
        } })
      ]));
      kids.push(el("p", { id: "keystatus", class: "said-ok" }));
    }

    kids.push(el("h3", { text: "Found a wrong question?" }));
    kids.push(el("p", {}, [
      document.createTextNode("Flagging a question records it "),
      document.createTextNode(state.mode === "artifact"
        ? "for the daily job, which re-reads the source and fixes or removes it. "
        : "in this browser. The questions and their sources live in the repository — open an issue there and it gets checked against the source. ")
    ]));
    kids.push(el("p", {}, [link("https://github.com/zaydchoudhary/cyber-drill", "The source, the question bank and the daily job")]));
    kids.push(el("h3", { text: "Keyboard" }));
    kids.push(el("ul", {}, [
      el("li", {}, [el("kbd", { text: "a" }), document.createTextNode("–"), el("kbd", { text: "d" }),
                    document.createTextNode(" or "), el("kbd", { text: "1" }), document.createTextNode("–"),
                    el("kbd", { text: "4" }), document.createTextNode(" answer a multiple choice")]),
      el("li", {}, [el("kbd", { text: "Enter" }), document.createTextNode(" next question")]),
      el("li", {}, [el("kbd", { text: "⌘" }), document.createTextNode("/"), el("kbd", { text: "Ctrl" }),
                    document.createTextNode(" + "), el("kbd", { text: "Enter" }),
                    document.createTextNode(" submit a written answer")]),
      el("li", {}, [el("kbd", { text: "s" }), document.createTextNode(" skip")])
    ]));
    mount(leaf("About this drill", kids));
  }

  function exportProgress() {
    var blob = new Blob([JSON.stringify({
      app: "cyber-drill", exportedOn: L.today(), progress: state.progress, meta: state.meta
    }, null, 2)], { type: "application/json" });
    var url = URL.createObjectURL(blob);
    var a = el("a", { href: url, download: "cyber-drill-progress-" + L.today() + ".json" });
    document.body.append(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    document.getElementById("iostatus").textContent = "Downloaded.";
  }

  function importProgress(e) {
    var f = e.target.files && e.target.files[0];
    var say = function (m) { document.getElementById("iostatus").textContent = m; };
    if (!f) return;
    if (f.size > 2 * 1024 * 1024) return say("That file is too large to be a progress export.");
    var fr = new FileReader();
    fr.onload = function () {
      var data, kept = 0;
      try { data = JSON.parse(String(fr.result)); } catch (err) { return say("That is not valid JSON."); }
      if (!data || typeof data.progress !== "object" || !data.progress) return say("No progress found in that file.");
      var known = {};
      state.questions.forEach(function (q) { known[q.id] = 1; });
      Object.keys(data.progress).forEach(function (id) {
        var r = data.progress[id];
        if (!known[id] || !r || typeof r !== "object") return;
        var box = Number(r.box), due = String(r.due || "");
        if (!(box >= 1 && box <= L.INTERVALS.length - 1)) return;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(due)) return;
        state.progress[id] = { id: id, box: box, due: due,
          right: Number(r.right) || 0, wrong: Number(r.wrong) || 0, last: String(r.last || "").slice(0, 10) };
        kept++;
      });
      if (data.meta && typeof data.meta === "object") {
        state.meta = { streak: Number(data.meta.streak) || 0,
                       lastStudied: String(data.meta.lastStudied || "").slice(0, 10) };
        saveMeta();
      }
      lsSet(KEY.prog, state.progress);
      say("Imported " + kept + " question" + (kept === 1 ? "" : "s") + ".");
      drawColophon();
    };
    fr.readAsText(f);
  }

  /* ------------------------------------------------------------- speech */
  function joinSpeech(a, b) { return (a ? a.replace(/\s+$/, "") + " " : "") + b; }
  function wireDictation() {
    if (!state.dict) return;
    var ta = function () { return document.getElementById("answer"); };
    state.dict.onPartial(function (e) { var a = ta(); if (a) a.value = joinSpeech(state.spoken, e.text); });
    state.dict.onFinal(function (e) {
      state.spoken = joinSpeech(state.spoken, e.text);
      var a = ta(); if (a) a.value = state.spoken;
    });
    state.dict.onState(function (e) {
      state.listening = e.state === "listening";
      var b = document.getElementById("mic"), lab = document.getElementById("miclabel");
      if (b) b.classList.toggle("live", state.listening);
      if (lab && b && !b.disabled) lab.textContent = state.listening ? "Listening — tap to stop" : "Speak your answer";
      var a = ta(); if (a && !state.listening) a.focus();
    });
  }
  function toggleMic() {
    var b = document.getElementById("mic"), a = document.getElementById("answer");
    if (!b || !a || !state.dict) return;
    a.oninput = function () { if (!state.listening) state.spoken = a.value; };
    if (state.listening) { state.dict.stop().catch(function () {}); return; }
    state.spoken = a.value;
    state.dict.start().catch(function (e) {
      var denied = e && e.code === "not_granted";
      b.disabled = denied;
      document.getElementById("miclabel").textContent = denied ? "Mic off — type instead" : "Mic unavailable — type instead";
    });
  }
  function hush() { if (state.listening && state.dict) state.dict.stop().catch(function () {}); }

  /* ----------------------------------------------------------- keyboard */
  document.addEventListener("keydown", function (e) {
    var hit = function (id) {
      var b = document.getElementById(id);
      if (b && !b.disabled) { e.preventDefault(); b.click(); return true; }
      return false;
    };
    if (e.target.tagName === "TEXTAREA" || e.target.tagName === "INPUT") {
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && e.target.id === "answer") {
        if (!hit("submit")) hit("next");
      }
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey || state.view !== "drill") return;
    var q = state.queue[state.at];
    if (!q) return;
    if (q.type === "mc" && !state.marked) {
      var i = /^[a-d]$/i.test(e.key) ? e.key.toLowerCase().charCodeAt(0) - 97
            : /^[1-4]$/.test(e.key) ? Number(e.key) - 1 : -1;
      var b = i >= 0 ? document.querySelector('.opt[data-i="' + i + '"]') : null;
      if (b && !b.disabled) { e.preventDefault(); b.click(); return; }
    }
    if (e.key === "Enter" && (hit("next") || hit("more"))) return;   // never "I covered it": that is a decision
    if (e.key.toLowerCase() === "s") hit("skip");
  });

  document.querySelectorAll(".tab").forEach(function (b) {
    b.onclick = function () { hush(); go(b.dataset.view); };
  });

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
