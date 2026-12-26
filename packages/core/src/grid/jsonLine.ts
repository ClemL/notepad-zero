/**
 * The 1-based line on which the value at `path` starts, for marking a grid cell's source. JSON.parse keeps no
 * positions, so this walks the text. A path that ends early (a missing key) gives its deepest part that exists.
 */
export function jsonLine(text: string, path: readonly (string | number)[]): number {
  let i = 0;
  const space = () => { while (i < text.length && " \t\r\n".includes(text[i])) i++; };
  const string = () => {
    const start = i++;
    while (i < text.length && text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
    i++;
    return start;
  };
  const skip = () => {
    space();
    if (text[i] === '"') { string(); return; }
    if (text[i] !== "{" && text[i] !== "[") { while (i < text.length && !",]} \t\r\n".includes(text[i])) i++; return; }
    let depth = 0;
    do {
      const ch = text[i];
      if (ch === '"') { string(); continue; }
      if (ch === "{" || ch === "[") depth++;
      else if (ch === "}" || ch === "]") depth--;
      i++;
    } while (depth > 0 && i < text.length);
  };

  space();
  let found = i;
  for (const part of path) {
    const open = text[i];
    if (open !== (typeof part === "number" ? "[" : "{")) break;
    i++;
    let hit = false;
    for (let n = 0; i < text.length; n++) {
      space();
      if (text[i] === "]" || text[i] === "}") break;
      let at = i;
      let match = n === part;
      if (open === "{") {
        at = string();
        match = JSON.parse(text.slice(at, i)) === part;
        space();
        i++; // the colon
        space();
      }
      if (match) { found = at; hit = true; break; }
      skip();
      space();
      if (text[i] === ",") i++;
    }
    if (!hit) break;
  }
  let line = 1;
  for (let k = text.indexOf("\n"); k !== -1 && k < found; k = text.indexOf("\n", k + 1)) line++;
  return line;
}
