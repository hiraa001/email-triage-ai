"use strict";

// Dashboard for the triage API. Email content is untrusted, so it is only
// ever written with textContent / value, never innerHTML.

(function () {
  const state = { meta: null, items: [], selectedId: null, detail: null };
  const $ = (sel, root) => (root || document).querySelector(sel);

  const PRIORITY_LABEL = { urgent: "Urgent", high: "High", normal: "Normal", low: "Low" };
  const STATUS_LABEL = {
    pending_review: "Needs review",
    approved: "Approved",
    rejected: "Rejected",
  };
  const FIELD_LABELS = [
    ["customerName", "Customer"],
    ["phone", "Phone"],
    ["address", "Address"],
    ["postcode", "Postcode"],
    ["jobReference", "Reference"],
    ["requestedDate", "Requested date"],
    ["urgencySignals", "Urgency signals"],
  ];

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function categoryLabel(id) {
    const c = state.meta && state.meta.categories.find((x) => x.id === id);
    return c ? c.label : id || "Not triaged";
  }

  function badge(kind, text) {
    return el("span", "badge badge-" + kind, text);
  }

  function humanise(s) {
    return String(s).replace(/_/g, " ");
  }

  function formatTime(iso) {
    const d = new Date(iso);
    return d.toLocaleString("en-GB", {
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  function toast(message) {
    const t = el("div", "toast", message);
    document.body.appendChild(t);
    setTimeout(() => t.remove(), 2600);
  }

  async function api(path, options) {
    const opts = Object.assign({ headers: { "Content-Type": "application/json" } }, options || {});
    opts.headers["X-Reviewer"] = "dashboard user";
    const res = await fetch(path, opts);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || "Request failed (" + res.status + ")");
    return body;
  }

  // ---------- top bar ----------

  async function loadMeta() {
    state.meta = await api("/api/meta");
    $("#demo-pill").hidden = !state.meta.demo;
    $("#model").textContent = state.meta.demo ? "Recorded results" : "Model: " + state.meta.model;
    const form = $("#filters");
    for (const p of state.meta.priorities.slice().reverse()) {
      form.priority.appendChild(new Option(PRIORITY_LABEL[p], p));
    }
    for (const c of state.meta.categories) {
      form.category.appendChild(new Option(c.label, c.id));
    }
  }

  async function loadStats() {
    const s = await api("/api/stats");
    const box = $("#stats");
    box.replaceChildren();
    const chip = (label, value) => {
      const node = el("span", "stat");
      node.append(el("strong", null, String(value)), " " + label);
      box.appendChild(node);
    };
    chip("emails", s.total);
    chip("urgent", s.byPriority.urgent || 0);
    chip("need review", s.pendingReview);
    if (s.flagged) chip("flagged", s.flagged);
  }

  // ---------- inbox list ----------

  async function loadList() {
    const form = $("#filters");
    const params = new URLSearchParams();
    for (const name of ["q", "priority", "category", "status"]) {
      if (form[name].value) params.set(name, form[name].value);
    }
    const data = await api("/api/emails?" + params.toString());
    state.items = data.items;
    renderList();
  }

  function renderList() {
    const list = $("#list");
    list.replaceChildren();
    if (!state.items.length) {
      list.appendChild(el("li", "empty", "No emails match these filters."));
      return;
    }
    for (const item of state.items) {
      const li = el("li", "email-item p-" + (item.priority || "none"));
      if (item.id === state.selectedId) li.classList.add("selected");
      li.tabIndex = 0;
      li.setAttribute("role", "button");

      const top = el("div", "row");
      top.append(
        el("span", "sender", item.fromName || item.fromAddress),
        el("span", "time", formatTime(item.receivedAt)),
      );

      const meta = el("div", "row");
      if (item.priority) meta.appendChild(badge(item.priority, PRIORITY_LABEL[item.priority]));
      meta.appendChild(badge("cat", categoryLabel(item.category)));
      if (item.flags.includes("injection_suspected"))
        meta.appendChild(badge("flag", "⚠ Injection"));
      const review = el(
        "span",
        "review-dot " + (item.draftStatus || ""),
        item.draftStatus
          ? STATUS_LABEL[item.draftStatus]
          : item.category === "spam"
            ? "No reply"
            : "",
      );
      meta.appendChild(review);

      li.append(
        top,
        el("div", "item-subject", item.subject),
        el("div", "item-summary", item.summary || ""),
        meta,
      );
      li.addEventListener("click", () => select(item.id));
      li.addEventListener("keydown", (e) => {
        if (e.key === "Enter") select(item.id);
      });
      list.appendChild(li);
    }
  }

  // ---------- detail ----------

  async function select(id) {
    state.selectedId = id;
    renderList();
    state.detail = await api("/api/emails/" + id);
    renderDetail();
  }

  function field(root, name) {
    return root.querySelector('[data-field="' + name + '"]');
  }

  function renderDetail() {
    const { email, triage, draft } = state.detail;
    const frag = $("#detail-template").content.cloneNode(true);

    field(frag, "subject").textContent = email.subject;
    field(frag, "from").textContent =
      (email.fromName ? email.fromName + " <" + email.fromAddress + ">" : email.fromAddress) +
      " · " +
      formatTime(email.receivedAt);
    field(frag, "body").textContent = email.body;

    const badges = field(frag, "badges");
    if (triage) {
      badges.append(
        badge(triage.priority, PRIORITY_LABEL[triage.priority]),
        badge("cat", categoryLabel(triage.category)),
      );
      badges.appendChild(badge("cat", Math.round(triage.confidence * 100) + "% confident"));
      field(frag, "summary").textContent = triage.summary;

      const notes = [];
      if (triage.flags.includes("injection_suspected")) {
        notes.push(
          "This email appears to contain instructions aimed at the AI. They were treated as data and not followed; the model's priority suggestion was ignored. Check the reply carefully.",
        );
      }
      const aiDown = triage.flags.find((f) => f.startsWith("ai_unavailable"));
      if (aiDown)
        notes.push(
          "AI triage was unavailable (" +
            humanise(aiDown.split(":")[1]) +
            "). Rules only; please check the category.",
        );
      if (triage.flags.includes("body_truncated"))
        notes.push("Long email: only the first part was sent to the AI.");
      if (triage.flags.includes("low_confidence"))
        notes.push("Low confidence: please check the category.");
      if (notes.length) {
        const alert = field(frag, "alert");
        alert.hidden = false;
        alert.textContent = notes.join(" ");
      }

      const dl = field(frag, "fields");
      for (const [key, label] of FIELD_LABELS) {
        let value = triage.fields[key];
        if (Array.isArray(value)) value = value.map(humanise).join(", ");
        dl.append(el("dt", null, label), el("dd", value ? null : "none", value || "Not given"));
      }

      const ol = field(frag, "reasons");
      for (const r of triage.reasons) {
        const li = el("li");
        li.append(
          el("span", "src", r.source),
          el("span", null, r.detail),
          badge(r.priority, PRIORITY_LABEL[r.priority]),
        );
        ol.appendChild(li);
      }
      const hours = state.meta.responseSlaHours[triage.priority];
      field(frag, "sla").textContent =
        "Final priority: " +
        PRIORITY_LABEL[triage.priority] +
        ". First response due within " +
        hours +
        (hours === 1 ? " hour." : " hours.");
    } else {
      field(frag, "summary").textContent = "Not triaged yet.";
    }

    const card = field(frag, "draft-card");
    if (!draft) {
      card.replaceChildren(
        el("h2", null, "Draft reply"),
        el(
          "p",
          "hint",
          triage && triage.category === "spam" ? "Spam: no reply drafted." : "No draft yet.",
        ),
      );
    } else {
      const status = field(frag, "draft-status");
      status.textContent = STATUS_LABEL[draft.status];
      status.classList.add(draft.status);
      const textarea = field(frag, "draft");
      textarea.value = draft.body;
      const pending = draft.status === "pending_review";
      textarea.readOnly = !pending;
      card.querySelectorAll("[data-action]").forEach((btn) => {
        const action = btn.dataset.action;
        btn.disabled = action === "regenerate" ? draft.status === "approved" : !pending;
        btn.addEventListener("click", () => act(action, textarea.value));
      });
      if (draft.reviewer && !pending) {
        const who = el(
          "p",
          "hint",
          (draft.status === "approved" ? "Approved" : "Rejected") +
            " by " +
            draft.reviewer +
            (draft.reviewNote ? ": " + draft.reviewNote : "."),
        );
        card.insertBefore(who, card.querySelector(".actions"));
      }
    }

    $("#detail").replaceChildren(frag);
  }

  async function act(action, text) {
    const id = state.selectedId;
    try {
      if (action === "save") {
        await api("/api/emails/" + id + "/draft", {
          method: "PUT",
          body: JSON.stringify({ body: text }),
        });
        toast("Draft saved");
      } else if (action === "approve") {
        await api("/api/emails/" + id + "/draft/approve", {
          method: "POST",
          body: JSON.stringify({ body: text }),
        });
        toast("Approved. Ready to send from your mail client.");
      } else if (action === "reject") {
        const note = window.prompt("Reason for rejecting (optional)") || "";
        await api("/api/emails/" + id + "/draft/reject", {
          method: "POST",
          body: JSON.stringify({ note }),
        });
        toast("Draft rejected");
      } else if (action === "regenerate") {
        await api("/api/emails/" + id + "/draft/regenerate", { method: "POST", body: "{}" });
        toast("New draft created");
      }
      await Promise.all([loadList(), loadStats()]);
      await select(id);
    } catch (err) {
      toast(err.message);
    }
  }

  // ---------- wiring ----------

  let searchTimer;
  $("#filters").addEventListener("input", (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(loadList, e.target.name === "q" ? 250 : 0);
  });
  $("#filters").addEventListener("submit", (e) => e.preventDefault());

  $("#ingest").addEventListener("click", async () => {
    try {
      const r = await api("/api/ingest", { method: "POST", body: "{}" });
      toast(r.added.length ? r.added.length + " new email(s) triaged" : "No new emails");
      await Promise.all([loadList(), loadStats()]);
    } catch (err) {
      toast(err.message);
    }
  });

  (async function init() {
    try {
      await loadMeta();
      await Promise.all([loadList(), loadStats()]);
      const params = new URLSearchParams(location.search);
      const first = params.get("select")
        ? Number(params.get("select"))
        : state.items[0] && state.items[0].id;
      if (first) await select(first);
    } catch (err) {
      $("#detail").replaceChildren(
        el("div", "empty", "Could not reach the server: " + err.message),
      );
    }
  })();
})();
