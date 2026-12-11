const heading = /^ {0,3}#{1,6}(?:[ \t]+|$)/;
const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const listMarker = /^ {0,3}(?:([-+*])|(\d{1,9})[.)])[ \t]+(.*)$/;
const checkbox = /^\[([ xX])\](?:[ \t]+|$)(.*)$/;

export function isSubhead(text) {
  return /^[^\n.!?]{1,80}:$/.test(text.trim()) || /^\*\*[^*\n]{1,80}\*\*$/.test(text.trim());
}

function tableCells(line) {
  if (!line) return null;
  const cells = line.trim().split(/(?<!\\)\|/);
  if (cells.length === 1) return null;
  if (cells[0] === "") cells.shift();
  if (cells.at(-1) === "") cells.pop();
  return cells.map(cell => cell.trim().replaceAll("\\|", "|"));
}

function tableAt(lines, index) {
  const columns = tableCells(lines[index]);
  const divider = tableCells(lines[index + 1]);
  if (columns?.length && divider?.length === columns.length && divider.every(cell => /^:?-+:?$/.test(cell))) {
    return columns;
  }
  return null;
}

function listItem(line) {
  const marker = line.match(listMarker);
  if (!marker) return null;
  const check = marker[3].match(checkbox);
  return {
    type: check ? "checklist" : "list",
    ordered: marker[2] !== undefined,
    start: Number(marker[2]),
    value: check ? { done: check[1] !== " ", text: check[2] } : marker[3],
  };
}

export function parseReply(content, streaming = false) {
  const lines = String(content ?? "").replace(/\r\n?/g, "\n").split("\n");
  const blocks = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) {
      index++;
      continue;
    }

    const marker = line.match(fence);
    if (marker) {
      const closing = new RegExp(`^ {0,3}${marker[1][0]}{${marker[1].length},}[ \\t]*$`);
      const code = [];
      index++;
      while (index < lines.length && !closing.test(lines[index])) code.push(lines[index++]);
      if (index < lines.length) index++;
      blocks.push({ type: "code", code: code.join("\n") });
      continue;
    }

    if (heading.test(line)) {
      blocks.push({ type: "heading", text: line.replace(heading, "").trim().replace(/(?:^|\s+)#+$/, "") });
      index++;
      continue;
    }

    const columns = tableAt(lines, index);
    if (columns) {
      const rows = [];
      index += 2;
      while (index < lines.length) {
        if (heading.test(lines[index]) || fence.test(lines[index]) || listMarker.test(lines[index])) break;
        const cells = tableCells(lines[index]);
        if (!cells) break;
        if (streaming && index === lines.length - 1 && cells.length < columns.length) break;
        rows.push(columns.map((_, column) => cells[column] ?? ""));
        index++;
      }
      blocks.push({ type: "table", header: columns, rows });
      continue;
    }

    const item = listItem(line);
    if (item) {
      const list = { type: item.type, ordered: item.ordered, start: item.start, items: [item.value] };
      const previous = blocks.at(-1);
      if (previous?.type === "paragraph" && isSubhead(previous.text)) list.lead = blocks.pop().text;
      while (++index < lines.length) {
        const next = listItem(lines[index]);
        if (next?.type !== list.type || next.ordered !== list.ordered) break;
        list.items.push(next.value);
      }
      blocks.push(list);
      continue;
    }

    const paragraph = [line.trim()];
    while (++index < lines.length) {
      const next = lines[index];
      if (!next.trim() || heading.test(next) || fence.test(next) || listMarker.test(next) || tableAt(lines, index)) break;
      paragraph.push(next.trim());
    }
    blocks.push({ type: "paragraph", text: paragraph.join("\n") });
  }
  return blocks;
}
