/** Edits behind the Markdown toolbar's Task and Table buttons. */

/** A line as a task: a task is ticked or cleared, a list item gains a box, anything else becomes a list item with one. */
export function toggleTaskLine(line: string): string {
  const task = /^(\s*(?:[-*+]|\d+[.)])\s+)\[([ xX])\](?=\s|$)/.exec(line);
  if (task) return `${task[1]}[${task[2] === " " ? "x" : " "}]${line.slice(task[0].length)}`;
  const item = /^(\s*(?:[-*+]|\d+[.)])\s+)(.*)$/.exec(line);
  if (item) return `${item[1]}[ ] ${item[2]}`;
  const indent = /^\s*/.exec(line)![0];
  return `${indent}- [ ] ${line.slice(indent.length)}`;
}

export const TABLE_SNIPPET = ["| Column 1 | Column 2 | Column 3 |", "| --- | --- | --- |", "|  |  |  |"].join("\n");
