import { isSubhead, parseReply } from "./ada-reply.js";

const statuses = {
  pending: "Awaiting confirmation",
  executing: "In progress",
  done: "Completed",
  cancelled: "Cancelled",
  expired: "Expired",
  failed: "Declined by Portal",
  undoing: "Undo in progress",
  undone: "Undone",
  uncertain: "Check the Portal record",
};

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function portalLink(href, text) {
  if (!href) return null;
  const url = new URL(href, location.origin);
  if (url.origin !== location.origin || !["/portal-studio/index.html", "/campus-map", "/space-reservations"].includes(url.pathname)) return null;
  const link = element("a", "quiet-link", text);
  link.href = url.href;
  return link;
}

function actionField(value) {
  if (Array.isArray(value)) return value.map(actionField).join(", ");
  if (typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(value) && !Number.isNaN(Date.parse(value))) {
    return new Intl.DateTimeFormat("en-EG", {
      timeZone: "Africa/Cairo", dateStyle: "medium", timeStyle: "short",
    }).format(new Date(value)) + " Cairo";
  }
  return String(value ?? "");
}

function examplesFor(role, page) {
  if (page === "space-reservations") {
    return [
      ["My reservations", "Show my campus reservations"],
      ["Study rooms", "Show me available study rooms today"],
      ["Sports courts", "Which sports courts are available today?"],
    ];
  }
  if (page === "campus-map") {
    return [
      ["Find the library", "Where is the library?"],
      ["Find Student Affairs", "Where is Student Affairs?"],
      ["Directions", "How do I get to the selected destination?"],
    ];
  }
  if (role === "normalStudent" || role === "advisingStudent") {
    return [
      ["My schedule", "What classes do I have this week?"],
      ["Study rooms", "Show me available study rooms today"],
      ["Find the library", "Where is the library?"],
    ];
  }
  if (role === "coordinator" || role === "advisor") {
    return [
      ["Slot changes", "Which advising students have slot change requests?"],
      ["Term deadlines", "When are the term deadlines?"],
      ["Find the library", "Where is the library?"],
    ];
  }
  if (role === "teachingAssistant") {
    return [
      ["Teaching rooms", "Which academic rooms are available today?"],
      ["My reservations", "Show my campus reservations"],
      ["Find the library", "Where is the library?"],
    ];
  }
  return [
    ["Term deadlines", "When are the term deadlines?"],
    ["Course catalogue", "Find Database I in the course catalogue"],
    ["Find the library", "Where is the library?"],
  ];
}

function replyLink(destination) {
  if (!destination || /[\s\u0000-\u001f\u007f\\]/.test(destination) || destination.startsWith("//")) return null;
  const absolute = /^[a-z][a-z\d+.-]*:/i.test(destination);
  if (absolute && !/^https:\/\//i.test(destination)) return null;
  try {
    const url = new URL(destination, document.baseURI);
    if (absolute && url.protocol === "https:") return url;
    return url.origin === location.origin ? url : null;
  } catch {
    return null;
  }
}

function appendInline(node, text, links = true) {
  const tokens = /`([^`\n]+)`|\*\*([^\n]+?)\*\*|__([^\n]+?)__|\[([^\]\n]+)\]\((<[^<>\n]+>|(?:[^()<>\s]|\([^()<>\s]*\))+)\)|<[^>\n]*>/g;
  let cursor = 0;
  for (const match of text.matchAll(tokens)) {
    const [syntax, code, bold, alternateBold, label, destination] = match;
    node.append(text.slice(cursor, match.index));
    if (code !== undefined) {
      node.append(element("code", "", code));
    } else if (bold !== undefined || alternateBold !== undefined) {
      node.append(appendInline(element("strong"), bold ?? alternateBold, links));
    } else if (label !== undefined && links) {
      const url = replyLink(destination.startsWith("<") ? destination.slice(1, -1) : destination);
      if (url) {
        const link = element("a", "ada-answer-link");
        link.href = url.href;
        if (url.origin !== location.origin) {
          link.target = "_blank";
          link.rel = "noopener noreferrer";
        }
        node.append(appendInline(link, label, false));
      } else {
        appendInline(node, label, false);
      }
    } else {
      node.append(syntax);
    }
    cursor = match.index + syntax.length;
  }
  node.append(text.slice(cursor));
  return node;
}

function replyTable({ header, rows }) {
  const frame = element("div", "ada-table-scroll");
  frame.tabIndex = 0;
  frame.setAttribute("role", "region");
  frame.setAttribute("aria-label", "Ada’s table");
  const table = element("table");
  const headingRow = table.createTHead().insertRow();
  for (const title of header) {
    const heading = appendInline(element("th"), title);
    heading.scope = "col";
    headingRow.append(heading);
  }
  const body = table.createTBody();
  for (const cells of rows) {
    const row = body.insertRow();
    for (const value of cells) appendInline(row.insertCell(), value);
  }
  frame.append(table);
  return frame;
}

function renderAnswer(node, content, streaming = false) {
  node.toggleAttribute("data-streaming", streaming);
  const blocks = parseReply(content, streaming);
  const answer = document.createDocumentFragment();
  for (const [index, block] of blocks.entries()) {
    if (block.type === "table") {
      answer.append(replyTable(block));
    } else if (block.type === "code") {
      const pre = element("pre");
      pre.tabIndex = 0;
      pre.append(element("code", "", block.code));
      answer.append(pre);
    } else if (block.type === "list" || block.type === "checklist") {
      const group = element("div", "ada-answer-list");
      if (block.lead) group.append(appendInline(element(isSubhead(block.lead) ? "h3" : "p"), block.lead));
      const list = element(block.ordered ? "ol" : "ul", block.type === "checklist" ? "ada-checklist" : "");
      if (block.ordered) list.start = block.start;
      for (const item of block.items) {
        const row = element("li");
        if (block.type === "checklist") {
          const check = element("input");
          check.type = "checkbox";
          check.checked = item.done;
          check.disabled = true;
          check.setAttribute("aria-label", item.done ? "Done" : "To do");
          row.append(check, appendInline(element("span"), item.text));
        } else appendInline(row, item);
        list.append(row);
      }
      group.append(list);
      answer.append(group);
    } else if (block.type === "heading" || (isSubhead(block.text) && !(streaming && index === blocks.length - 1))) {
      answer.append(appendInline(element("h3"), block.text));
    } else {
      answer.append(appendInline(element("p"), block.text));
    }
  }
  node.replaceChildren(answer);
}

const article = (role, content) => {
  const message = element("article", "ada-message");
  message.dataset.role = role;
  const text = role === "assistant"
    ? element("div", "ada-message-text")
    : element("h2", "ada-question", content);
  if (role === "assistant") renderAnswer(text, content);
  message.append(text);
  return { message, text };
};

const paths = {
  history: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3 2"/>',
  add: '<path d="M12 5v14M5 12h14"/>',
  expand: '<path d="M9 4H6a2 2 0 0 0-2 2v3m11-5h3a2 2 0 0 1 2 2v3M4 15v3a2 2 0 0 0 2 2h3m11-5v3a2 2 0 0 1-2 2h-3"/>',
  collapse: '<path d="M4 9h3a2 2 0 0 0 2-2V4m11 5h-3a2 2 0 0 1-2-2V4M4 15h3a2 2 0 0 1 2 2v3m11-5h-3a2 2 0 0 0-2 2v3"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  send: '<path d="M12 19V5m-6 6 6-6 6 6"/>',
  stop: '<rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" stroke="none"/>',
  help: '<path d="M9 9a3 3 0 1 1 5 2.2c-1.3 1-2 1.4-2 2.8m0 3h.01"/>',
  read: '<path d="M12 6v14m0-14C9.5 4.4 6.4 4 3 5v13c3.4-1 6.5-.6 9 1 2.5-1.6 5.6-2 9-1V5c-3.4-1-6.5-.6-9 1z"/>',
  next: '<path d="m9 6 6 6-6 6"/>',
  prompt: '<path d="M19 6v4a4 4 0 0 1-4 4H5m4-4-4 4 4 4"/>',
  activity: '<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>',
};

const icon = name => `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">${paths[name]}</svg>`;
const iconButton = (name, label, attrs = "") => `<button type="button" class="ada-icon-button" aria-label="${label}" title="${label}" ${attrs}>${icon(name)}</button>`;

const adaMark = `<svg aria-hidden="true" viewBox="0 0 32 32"><use href="#ada-mark"/></svg>`;

export function mount(root, { token, role, from, view = "compact", selection: initialSelection, context: pageContext, launcherBounds, onClose }) {
  root.classList.add("ada");
  root.dataset.view = view;
  root.setAttribute("role", "region");
  root.setAttribute("aria-label", "Ada");
  root.innerHTML = `
    <section class="ada-sheet" aria-label="Ada conversation" ${view === "full" ? "" : "hidden"}>
      <header class="ada-toolbar">
        <div class="ada-grip" aria-hidden="true"></div>
        <div class="ada-tools">
          ${iconButton("history", "History", 'data-view="history" aria-pressed="false"')}
          ${iconButton("add", "New chat", "data-new")}
          ${iconButton("activity", "Activity", 'data-view="activity" aria-pressed="false" hidden')}
          <span class="ada-toolbar-space"></span>
          ${iconButton("expand", "Maximize", 'data-maximize aria-pressed="false"')}
          ${iconButton("close", "Close Ada", "data-close")}
        </div>
      </header>
      <div class="ada-scroll">
        <div class="ada-thread">
          <div class="ada-welcome">
            <span class="ada-mark">${adaMark}</span>
            <h2>How can I help?</h2>
            <div class="ada-suggestions" aria-label="Suggested questions"></div>
          </div>
          <div class="ada-timeline" aria-label="Conversation"></div>
          <p class="ada-progress" hidden>Ada is working…</p>
          <div class="ada-suggestions ada-followups" aria-label="Suggested questions" hidden></div>
        </div>
        <section class="ada-history" aria-labelledby="ada-history-title" hidden>
          <h2 id="ada-history-title">Chat history</h2>
          <ul class="ada-conversations"></ul>
        </section>
        <section class="ada-activity" aria-labelledby="ada-activity-title" hidden>
          <h2 id="ada-activity-title">Activity</h2>
          <ul></ul>
        </section>

      </div>
      <p role="status" class="ada-status"></p>
    </section>
    <div class="ada-dock">
      <section class="ada-help" aria-labelledby="ada-help-title" hidden>
        <header>
          <h2 id="ada-help-title">Try asking</h2>
          ${iconButton("close", "Close suggestions", "data-close-help")}
        </header>
        <div class="ada-suggestions ada-suggestion-tiles" aria-label="Suggested questions"></div>
        <div class="ada-settings">
          <label for="ada-mode">Permissions</label>
          <select id="ada-mode" disabled>
            <option value="confirm">Ask before changes</option>
            <option value="private">Allow private changes</option>
          </select>
        </div>
      </section>
      <p class="ada-offline" role="status" hidden></p>
      <div class="ada-selection" hidden>
        <span></span>
        ${iconButton("close", "Remove selected text", "data-remove-selection")}
      </div>
      <form class="ada-composer">
        <button type="button" class="ada-mark ada-icon-button" aria-label="Open Ada conversation" aria-expanded="${view === "full"}" data-expand>${adaMark}</button>
        <label for="ada-message" class="sr-only">Message Ada</label>
        <textarea id="ada-message" name="message" rows="1" maxlength="4000" required disabled placeholder="Ask Ada about this"></textarea>
        <button type="submit" class="ada-icon-button ada-send" aria-label="Send" title="Send" disabled>${icon("send")}</button>
        ${iconButton("stop", "Stop", "data-stop hidden")}
        ${iconButton("history", "History", 'data-view="history" aria-pressed="false"')}
        ${iconButton("help", "About Ada", 'data-help aria-expanded="false"')}
      </form>
    </div>`;

  const $ = selector => root.querySelector(selector);
  const sheet = $(".ada-sheet");
  const scroll = $(".ada-scroll");
  const welcome = $(".ada-welcome");
  const timeline = $(".ada-timeline");
  const conversations = $(".ada-conversations");
  const status = $(".ada-status");
  const progress = $(".ada-progress");
  const followups = $(".ada-followups");
  const activity = $(".ada-activity");
  const form = $(".ada-composer");
  form.querySelectorAll("button, textarea").forEach(control => { control.dataset.noControlInk = ""; });
  const input = $("#ada-message");
  const submit = form.querySelector('[type="submit"]');
  const stop = $("[data-stop]");
  const mode = $("#ada-mode");
  const offline = $(".ada-offline");
  const suggestions = root.querySelectorAll(".ada-suggestions");
  const help = $(".ada-help");
  const helpToggle = $("[data-help]");
  const expand = $("[data-expand]");
  const maximize = $("[data-maximize]");
  const selectedText = $(".ada-selection");
  const lifetime = new AbortController();
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  let context;
  function updateContext(page, extra) {
    const query = new URLSearchParams(location.search);
    context = { page: page || query.get("from") || "ada" };
    for (const key of ["student", "term", "place", "space", "course", "date"]) {
      const value = extra?.[key] ?? query.get(key);
      if (value) context[key] = value;
    }
  }
  updateContext(from, pageContext);

  let selected = null;
  let attached = "";
  let available = false;
  let working = false;
  let refreshTimer;
  let selection = 0;
  let list = [];
  let turnRequest;
  let panelView = "thread";
  let followStream = true;

  function scrollToBottom() {
    scroll.scrollTop = scroll.scrollHeight;
  }

  scroll.addEventListener("scroll", () => {
    followStream = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 24;
  }, { passive: true });

  function feedback(message = "", error = false) {
    status.textContent = message;
    if (message && sheet.hidden) form.before(status);
    else sheet.append(status);
    status.classList.toggle("ada-error", error);
  }

  function showPanel(panel = "thread") {
    sheet.removeAttribute("data-collapsing");
    sheet.hidden = false;
    root.dataset.view = "full";
    panelView = panel;
    expand.setAttribute("aria-expanded", "true");
    for (const name of ["thread", "history", "activity"]) {
      $(`.ada-${name}`).hidden = name !== panel;
    }
    for (const control of root.querySelectorAll("[data-view]")) {
      control.setAttribute("aria-pressed", String(control.dataset.view === panel));
    }
    sheet.append(status);
    controls();
    if (panel === "thread") scrollToBottom();
    else scroll.scrollTop = 0;
  }

  function attach(text) {
    attached = typeof text === "string" ? text.trim().slice(0, 1200) : "";
    selectedText.hidden = !attached;
    selectedText.querySelector("span").textContent = attached;
    selectedText.title = attached;
    input.maxLength = attached ? 4000 - attached.length - 30 : 4000;
  }

  function controls() {
    root.toggleAttribute("data-working", working);
    progress.hidden = !working || Boolean(timeline.lastElementChild?.querySelector(".ada-message-text")?.textContent);
    followups.hidden = working || panelView !== "thread" || !welcome.hidden || timeline.querySelector("[data-action-receipt]") !== null;
    input.disabled = !available || working;
    submit.disabled = input.disabled || !input.value.trim() || input.value.length > input.maxLength;
    stop.hidden = !turnRequest;
    submit.hidden = Boolean(turnRequest);
    mode.disabled = !available || working;
    $("[data-new]").disabled = working;
    conversations.querySelectorAll("button").forEach(button => { button.disabled = working; });
    root.querySelectorAll(".ada-suggestions button").forEach(button => { button.disabled = working || !available; });
  }

  async function request(path, method = "GET", body, turnSignal) {
    const timeout = AbortSignal.timeout(turnSignal ? 97_000 : 15_000);
    const signal = AbortSignal.any([lifetime.signal, timeout, ...(turnSignal ? [turnSignal] : [])]);
    const response = await fetch("/api/ada" + path, {
      method, signal, cache: "no-store",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.message || "Ada could not load. Try again.");
    }
    return turnSignal ? response : response.json();
  }

  function drawConversations() {
    conversations.replaceChildren();
    for (const entry of list) {
      const item = document.createElement("li");
      const button = element("button", "", entry.title);
      button.type = "button";
      if (selected === entry._id) button.setAttribute("aria-current", "true");
      button.addEventListener("click", async () => {
        showPanel();
        await openConversation(entry._id);
        if (available && !working) input.focus();
      });
      item.append(button);
      conversations.append(item);
    }
    if (!list.length) conversations.append(element("li", "ada-empty-history", "No conversations yet"));
    controls();
  }

  function receiptNode(receipt, latest = receipt.action) {
    const wrapper = element("li", "ada-receipt");
    const outcome = latest?.status ?? receipt.outcome;
    if (outcome === "read") {
      wrapper.classList.add("ada-read-receipt");
      const source = element("span", "ada-read-source");
      source.append(element("span", "ada-read-label", receipt.label), element("span", "ada-read-status", "Read"));
      wrapper.insertAdjacentHTML("afterbegin", icon("read"));
      wrapper.append(source);
      const link = portalLink(receipt.link, "Open in Portal");
      if (link) {
        link.insertAdjacentHTML("beforeend", icon("next"));
        wrapper.append(link);
      }
      return wrapper;
    }
    const detail = outcome === "error" ? receipt.message : statuses[outcome] || outcome;
    wrapper.append(element("span", "", `${receipt.label} · ${detail}`));
    if (latest) {
      wrapper.dataset.actionReceipt = latest.id;
      const review = element("a", "quiet-link", outcome === "pending" ? "Review proposal" : "View activity");
      review.href = `#ada-action-${latest.id}`;
      review.addEventListener("click", event => {
        const target = document.getElementById(`ada-action-${latest.id}`);
        if (!target) return;
        event.preventDefault();
        showPanel("activity");
        target.focus();
        target.scrollIntoView({ block: "nearest" });
      });
      wrapper.append(review);
      return wrapper;
    }
    const link = portalLink(receipt.link, "Open in Portal");
    if (link) wrapper.append(link);
    return wrapper;
  }

  function actionNode(action) {
    const item = element("li", "ada-action");
    item.id = `ada-action-${action.id}`;
    item.tabIndex = -1;
    const state = element("p", "ada-action-state", statuses[action.status] || action.status);
    state.dataset.state = action.status;
    item.append(element("h3", "", action.label), state);
    const fields = Object.entries(action.preview || {}).filter(([, value]) => value !== undefined && value !== null);
    if (fields.length) {
      const detail = document.createElement("dl");
      for (const [key, value] of fields) {
        detail.append(element("dt", "", key.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, letter => letter.toUpperCase())),
          element("dd", "", actionField(value)));
      }
      item.append(detail);
    }
    if (action.result) item.append(element("p", "ada-action-result", action.result));
    const bar = element("div", "actions");
    const link = portalLink(action.link, "Open in Portal");
    if (link) bar.append(link);
    const choices = action.status === "pending" ? [["confirm", "Confirm"], ["cancel", "Cancel"]] : action.canUndo ? [["undo", "Undo"]] : [];
    for (const [decision, text] of choices) {
      const button = element("button", decision === "confirm" ? "btn primary" : "btn text", text);
      button.type = "button";
      button.addEventListener("click", async () => {
        bar.querySelectorAll("button").forEach(control => { control.disabled = true; });
        try {
          const updated = await request(`/actions/${action.id}/${decision}`, "POST");
          const replacement = actionNode(updated);
          item.replaceWith(replacement);
          root.querySelectorAll(`[data-action-receipt="${updated.id}"]`).forEach(receipt => {
            receipt.replaceWith(receiptNode({ label: updated.label }, updated));
          });
          replacement.focus();
          if (["executing", "undoing"].includes(updated.status)) await openConversation(selected);
        } catch (error) {
          if (lifetime.signal.aborted) return;
          feedback(error.message, true);
          bar.querySelectorAll("button").forEach(control => { control.disabled = false; });
        }
      });
      bar.append(button);
    }
    item.append(bar);
    return item;
  }

  function drawActivity(actions) {
    $("[data-view='activity']").hidden = !actions.length;
    if (!actions.length && panelView === "activity") showPanel();
    activity.querySelector("ul").replaceChildren(...actions.map(actionNode));
  }

  function prepareConversation() {
    timeline.replaceChildren();
    drawActivity([]);
    welcome.hidden = false;
    mode.value = "confirm";
  }

  async function openConversation(id, { keepFeedback = false } = {}) {
    clearTimeout(refreshTimer);
    const visit = ++selection;
    selected = id;
    drawConversations();
    if (!keepFeedback) feedback("");
    if (!id) {
      prepareConversation();
      controls();
      return;
    }
    try {
      const data = await request(`/conversations/${id}`);
      if (visit !== selection) return;
      const actionsById = new Map(data.actions.map(action => [action.id, action]));
      const messages = data.messages.map(entry => {
        const { message } = article(entry.role, entry.content);
        if (entry.receipts?.length) {
          const receipts = element("ul", "ada-receipts");
          receipts.append(...entry.receipts.map(receipt => receiptNode(receipt, actionsById.get(receipt.action?.id))));
          message.append(receipts);
        }
        return message;
      });
      timeline.replaceChildren(...messages);
      welcome.hidden = messages.length > 0;
      if (panelView === "thread" && followStream) scrollToBottom();
      mode.value = data.mode;
      drawActivity(data.actions);
      working = data.busy;
      const actionInProgress = data.actions.some(action => ["executing", "undoing"].includes(action.status));
      if (data.busy || actionInProgress) {
        refreshTimer = setTimeout(() => void openConversation(id, { keepFeedback: status.classList.contains("ada-error") }), 1500);
      } else if (data.interrupted || data.messages.at(-1)?.status === "interrupted") {
        feedback("The last response was interrupted. Review Activity before trying again.", true);
      }
    } catch (error) {
      if (!lifetime.signal.aborted && visit === selection) feedback(error.message, true);
    } finally {
      if (visit === selection) controls();
    }
  }

  async function refreshList() {
    const data = await request("/conversations");
    available = data.available;
    list = data.conversations;
    offline.hidden = available;
    offline.textContent = available ? "" : "Ada is offline. Saved conversations and action history are available.";
    drawConversations();
  }

  async function readTurn(response, onEvent) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let ended = false;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (!line) continue;
        const event = JSON.parse(line);
        if (event.type === "done") ended = true;
        onEvent(event);
      }
    }
    if (!ended) throw new Error("The connection was interrupted. Check Activity for saved results.");
  }

  async function sendTurn(message, fromComposer) {
    if (!message || !available || working) return;
    const quotedSelection = fromComposer ? attached : "";
    const requestedMode = mode.value;
    let admitted = false;
    const turn = new AbortController();
    turnRequest = turn;
    working = true;
    controls();
    feedback("");
    welcome.hidden = true;
    if (fromComposer) {
      input.value = "";
      attach("");
    }
    showPanel();
    toggleHelp(false);
    stop.focus();
    timeline.append(article("user", message).message);
    const assistant = article("assistant", "");
    const receipts = element("ul", "ada-receipts");
    assistant.message.append(receipts);
    timeline.append(assistant.message);
    controls();
    followStream = true;
    scrollToBottom();
    let answer = "";
    try {
      if (!selected) {
        const conversation = await request("/conversations", "POST");
        selected = conversation._id;
        if (requestedMode !== "confirm") await request(`/conversations/${selected}`, "PATCH", { mode: requestedMode });
      }
      const turnMessage = quotedSelection ? `${message}\n\nSelected Portal text:\n${quotedSelection}` : message;
      const response = await request(`/conversations/${selected}/turns`, "POST", { message: turnMessage, context }, turn.signal);
      admitted = true;
      await readTurn(response, event => {
        if (event.type === "delta") {
          answer += event.text;
          renderAnswer(assistant.text, answer, true);
          progress.hidden = true;
        }
        if (event.type === "receipt") {
          receipts.append(receiptNode(event.receipt));
          const action = event.receipt.action;
          if (action && !document.getElementById(`ada-action-${action.id}`)) {
            $("[data-view='activity']").hidden = false;
            activity.querySelector("ul").prepend(actionNode(action));
          }
        }
        if (event.type === "error") feedback(event.message, true);
        if (panelView === "thread" && followStream) scrollToBottom();
      });
      if (!status.classList.contains("ada-error")) feedback("");
    } catch (error) {
      if (lifetime.signal.aborted) return;
      if (!admitted && fromComposer) {
        input.value = message;
        attach(quotedSelection);
      }
      feedback(turn.signal.aborted ? "Stopped this response. Review Activity for any actions." : error.message, true);
    } finally {
      turnRequest = null;
      if (!lifetime.signal.aborted) {
        working = false;
        if (answer) renderAnswer(assistant.text, answer);
        if (selected) await openConversation(selected, { keepFeedback: true });
        try { await refreshList(); } catch { /* The loaded conversation remains available. */ }
        controls();
        if (!working && root.contains(document.activeElement)) input.focus();
      }
    }
  }

  form.addEventListener("submit", event => {
    event.preventDefault();
    if (!submit.disabled) void sendTurn(input.value.trim(), true);
  });

  stop.addEventListener("click", () => turnRequest?.abort());
  $("[data-new]").addEventListener("click", () => {
    showPanel();
    input.value = "";
    attach("");
    void openConversation(null);
    if (available) input.focus();
  });
  mode.addEventListener("change", async () => {
    try {
      if (selected) await request(`/conversations/${selected}`, "PATCH", { mode: mode.value });
      feedback(mode.value === "private" ? "Ada can mark your own notifications read when you ask. Other changes require confirmation." : "Ada will ask before making changes.");
    } catch (error) {
      await openConversation(selected);
      feedback(error.message, true);
    }
  });

  function toggleHelp(open) {
    helpToggle.setAttribute("aria-expanded", String(open));
    if (open || reducedMotion.matches) {
      help.removeAttribute("data-collapsing");
      help.hidden = !open;
    } else if (!help.hidden) {
      help.setAttribute("data-collapsing", "");
    }
  }

  help.addEventListener("animationend", event => {
    if (event.target === help && event.animationName === "ada-fold") {
      help.hidden = true;
      help.removeAttribute("data-collapsing");
    }
  });

  for (const list of suggestions) {
    for (const [label, example] of examplesFor(role, context.page)) {
      const button = element("button", "", list === followups ? label : example);
      button.type = "button";
      if (list === followups) button.insertAdjacentHTML("beforeend", icon("prompt"));
      button.addEventListener("click", () => void sendTurn(example, false));
      list.append(button);
    }
  }

  function collapseSheet() {
    sheet.hidden = true;
    sheet.removeAttribute("data-collapsing");
    root.dataset.view = "compact";
    if (root.dataset.maximized === "true") maximize.click();
    expand.setAttribute("aria-expanded", "false");
  }

  sheet.addEventListener("animationend", event => {
    if (event.target === sheet && event.animationName === "ada-fold") collapseSheet();
  });
  expand.addEventListener("click", () => {
    if (sheet.hidden || panelView !== "thread" || sheet.hasAttribute("data-collapsing")) showPanel();
    else if (reducedMotion.matches) collapseSheet();
    else sheet.setAttribute("data-collapsing", "");
  });
  $("[data-close]").addEventListener("click", () => onClose?.());
  helpToggle.addEventListener("click", () => toggleHelp(helpToggle.getAttribute("aria-expanded") === "false"));
  $("[data-close-help]").addEventListener("click", () => {
    toggleHelp(false);
    helpToggle.focus();
  });
  input.addEventListener("input", controls);
  input.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      if (!submit.disabled) form.requestSubmit(submit);
    }
  });
  for (const button of root.querySelectorAll("[data-view]")) {
    button.addEventListener("click", () => showPanel(panelView === button.dataset.view && !sheet.hidden ? "thread" : button.dataset.view));
  }
  maximize.addEventListener("click", () => {
    const fullWidth = root.dataset.maximized !== "true";
    const before = root.getBoundingClientRect();
    root.getAnimations().filter(animation => animation.id === "ada-resize").forEach(animation => animation.cancel());
    root.dataset.maximized = String(fullWidth);
    maximize.innerHTML = icon(fullWidth ? "collapse" : "expand");
    maximize.setAttribute("aria-pressed", String(fullWidth));
    maximize.setAttribute("aria-label", fullWidth ? "Restore size" : "Maximize");
    maximize.title = fullWidth ? "Restore size" : "Maximize";
    if (sheet.hidden || reducedMotion.matches) return;
    const after = root.getBoundingClientRect();
    const shift = `translate(${before.left - after.left}px, ${before.top - after.top}px) scaleX(${before.width / after.width})`;
    const animation = root.animate([{ transform: shift }, { transform: "none" }], {
      duration: 245, easing: "cubic-bezier(.23,1,.32,1)",
    });
    animation.id = "ada-resize";
  });
  root.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();
    if (!help.hidden) {
      toggleHelp(false);
      helpToggle.focus();
    } else onClose?.();
  });
  root.addEventListener("ada-context", event => updateContext(event.detail?.from, event.detail?.context));
  root.addEventListener("ada-selection", event => {
    attach(event.detail?.selection);
    controls();
    if (available && !working) input.focus();
  });
  $("[data-remove-selection]").addEventListener("click", () => {
    attach("");
    controls();
    if (!input.disabled) input.focus();
  });

  prepareConversation();
  attach(initialSelection);
  function anchor(x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    root.style.setProperty("--ada-anchor-x", `${x}px`);
    root.style.setProperty("--ada-anchor-y", `${y}px`);
    root.dataset.dock = y < innerHeight / 2 ? "top" : "bottom";
  }
  anchor(parseFloat(root.style.getPropertyValue("--ada-anchor-x")), parseFloat(root.style.getPropertyValue("--ada-anchor-y")));

  if (launcherBounds?.width && !reducedMotion.matches) {
    root.dataset.launching = "";
    const mark = expand.getBoundingClientRect();
    const dx = launcherBounds.left + launcherBounds.width / 2 - mark.left - mark.width / 2;
    const dy = launcherBounds.top + launcherBounds.height / 2 - mark.top - mark.height / 2;
    root.style.setProperty("--ada-launch-dx", `${dx}px`);
    root.style.setProperty("--ada-launch-dy", `${dy}px`);
    expand.addEventListener("animationend", () => {
      root.dataset.launchSettled = "";
      delete root.dataset.launching;
    }, { once: true });
  }

  const toolbar = $(".ada-toolbar");
  let drag;
  toolbar.addEventListener("pointerdown", event => {
    if (!event.isPrimary || event.button !== 0 || event.target.closest("button")) return;
    const isMobile = matchMedia("(max-width: 640px)").matches;
    if (isMobile && !event.target.closest(".ada-grip")) return;
    if (!isMobile && root.dataset.maximized === "true") return;
    const bounds = form.getBoundingClientRect();
    const computed = getComputedStyle(root);
    drag = {
      id: event.pointerId, pointerX: event.clientX, pointerY: event.clientY, isMobile,
      x: parseFloat(computed.getPropertyValue("--ada-anchor-x")) || bounds.right - bounds.height / 2,
      y: parseFloat(computed.getPropertyValue("--ada-anchor-y")) || bounds.top + bounds.height / 2,
    };
    toolbar.setPointerCapture(event.pointerId);
  });
  toolbar.addEventListener("pointermove", event => {
    if (drag?.id !== event.pointerId || drag.isMobile) return;
    const dx = event.clientX - drag.pointerX;
    const dy = event.clientY - drag.pointerY;
    if (!drag.moved && Math.hypot(dx, dy) < 5) return;
    drag.moved = true;
    drag.lastX = Math.max(31, Math.min(innerWidth - 31, drag.x + dx));
    drag.lastY = Math.max(31, Math.min(innerHeight - 31, drag.y + dy));
    anchor(drag.lastX, drag.lastY);
  });
  toolbar.addEventListener("pointerup", event => {
    if (drag?.id !== event.pointerId) return;
    if (drag.isMobile && event.clientY - drag.pointerY > 54) onClose?.();
    if (drag.moved) root.dispatchEvent(new CustomEvent("ada-anchor", { detail: { x: drag.lastX, y: drag.lastY } }));
    drag = undefined;
  });
  toolbar.addEventListener("pointercancel", () => { drag = undefined; });

  document.addEventListener("pointerdown", event => {
    if (sheet.hidden && !input.value && !attached && help.hidden && !root.contains(event.target)
      && !event.target.closest?.("[data-ada-launcher], [data-ada-selection]") && !window.getSelection()?.toString()) onClose?.();
  }, { signal: lifetime.signal });

  const initialFocus = document.activeElement;
  expand.focus();
  void refreshList().then(() => {
    if (available && (document.activeElement === expand || document.activeElement === initialFocus)) input.focus();
  })
    .catch(error => { if (!lifetime.signal.aborted) feedback(error.message, true); });
  return () => {
    clearTimeout(refreshTimer);
    lifetime.abort();
  };
}
