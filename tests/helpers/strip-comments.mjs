// Shared by the static guards (tests/static/*.test.mjs): remove comments before scanning
// source text, so teaching comments may name the APIs or patterns a guard forbids.
// Kept in a helper (not imported from another .test.mjs file) because importing a test
// file would also run its tests a second time.
//
// JavaScript (.js, .mjs) and JSON are read with a small SCANNER that knows where strings,
// template literals (`…${…}…`) and regular expression literals (/…/) start and end, so a
// "//" or "/*" INSIDE one of them is kept as code: `const u = "http://x"; fetch(u)` keeps
// the fetch call, and `"/*"` does not swallow the lines after it. Comments are replaced
// by nothing (line comments) or by their line breaks (block comments), so line numbers
// stay the same.
//
// The scanner is a heuristic, like the guards: whether a "/" starts a regular expression or
// divides depends on the token before it (after a name, a number, ")" or "]" it divides;
// after an operator, "(", ",", "{", "}" or a keyword such as `return` it starts a regular
// expression). Strings and regular expressions end at the line's end, so a wrong guess
// affects one line at most.

/** Keywords after which a "/" starts a regular expression, not a division. */
const REGEX_AFTER_WORDS = new Set([
  "return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else", "yield", "await",
]);

/**
 * Remove comments: JS `//` and `/* *\/`, XML `<!-- -->`, Fluent `#` lines.
 * @param {string} text
 * @param {string} ext  File extension, e.g. ".js"
 */
export function stripComments(text, ext) {
  if (ext === ".ftl") return text.replace(/^\s*#.*$/gm, "");
  if (ext === ".js" || ext === ".mjs" || ext === ".json") return stripJsComments(text);
  return text
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    // `//` line comments, but not the `//` inside URLs such as chrome://
    .replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

/**
 * Remove the comments of JavaScript source, keeping strings, template literals and regular
 * expression literals as they are (see the top of this file).
 * @param {string} text
 * @returns {string}
 */
export function stripJsComments(text) {
  const n = text.length;
  let out = "";
  let i = 0;
  // One entry per open `${` of a template literal: how many "{" are open inside it, so the
  // "}" that closes the `${` is told apart from one that closes an object or block.
  const templates = [];
  let regexAllowed = true;

  /**
   * Copy a template literal's text from `from` to its closing "`", or to the next `${`
   * (then code follows: a "/" there starts a regular expression).
   */
  const templateText = (from) => {
    let j = from;
    regexAllowed = false;
    while (j < n) {
      if (text[j] === "\\") { j += 2; continue; }
      if (text[j] === "`") { j++; break; }
      if (text[j] === "$" && text[j + 1] === "{") {
        j += 2;
        templates.push(0);
        regexAllowed = true;
        break;
      }
      j++;
    }
    j = Math.min(j, n);
    out += text.slice(from, j);
    return j;
  };

  while (i < n) {
    const c = text[i];
    const next = text[i + 1];
    if (c === "/" && next === "/") {
      while (i < n && text[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && next === "*") {
      const end = text.indexOf("*/", i + 2);
      const stop = end === -1 ? n : end + 2;
      const breaks = text.slice(i, stop).replace(/[^\n]/g, "");
      out += breaks === "" ? " " : breaks;
      i = stop;
      continue;
    }
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < n && text[j] !== c && text[j] !== "\n") j += text[j] === "\\" ? 2 : 1;
      j = Math.min(j + 1, n);
      out += text.slice(i, j);
      i = j;
      regexAllowed = false;
      continue;
    }
    if (c === "`") {
      out += "`";
      i = templateText(i + 1);
      continue;
    }
    if (c === "/" && regexAllowed) {
      // A regular expression literal: up to the next "/" outside a [...] class.
      let j = i + 1;
      let inClass = false;
      while (j < n && text[j] !== "\n") {
        if (text[j] === "\\") { j += 2; continue; }
        if (text[j] === "[") inClass = true;
        else if (text[j] === "]") inClass = false;
        else if (text[j] === "/" && !inClass) break;
        j++;
      }
      if (j < n && text[j] === "/") {
        j++;
        while (j < n && /[a-z]/i.test(text[j])) j++; // flags
        out += text.slice(i, j);
        i = j;
        regexAllowed = false;
        continue;
      }
      // No closing "/" on this line: it was a division after all.
    }
    if (templates.length > 0) {
      if (c === "{") templates[templates.length - 1]++;
      else if (c === "}") {
        if (templates[templates.length - 1] === 0) {
          // The "}" that closes a `${`: back into the template's text.
          templates.pop();
          out += "}";
          i = templateText(i + 1);
          continue;
        }
        templates[templates.length - 1]--;
      }
    }
    if (/[\w$]/.test(c)) {
      let j = i;
      while (j < n && /[\w$]/.test(text[j])) j++;
      const word = text.slice(i, j);
      out += word;
      i = j;
      regexAllowed = REGEX_AFTER_WORDS.has(word);
      continue;
    }
    out += c;
    i++;
    if (!/\s/.test(c)) regexAllowed = !/[)\]]/.test(c);
  }
  return out;
}

