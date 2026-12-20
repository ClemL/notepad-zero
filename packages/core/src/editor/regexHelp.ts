export const REGEX_HELP = `# Regex in Scratchpad vs Notepad++

Scratchpad uses **JavaScript (ECMAScript) regular expressions** in Find, Replace, Replace in All Tabs and
Find in Files. Notepad++ uses **Boost**. Most everyday patterns behave the same. The differences that matter:

| Topic | Notepad++ (Boost) | Scratchpad (JavaScript) |
|---|---|---|
| Backreference in replace | \`\\1\`, \`$1\` | \`$1\` and \`\\1\` (both accepted) |
| Whole match in replace | \`$0\`, \`\\0\` | \`$&\`, \`\\0\` |
| Named groups | \`(?<name>...)\`, \`$+{name}\` | \`(?<name>...)\`, \`$<name>\` |
| Newline in replace | \`\\n\`, \`\\r\\n\` | \`\\n\`, \`\\r\`, \`\\t\` (the file's EOL setting decides CRLF on save) |
| Case conversion in replace | \`\\U...\\E\`, \`\\L\`, \`\\u\` | Not supported. Use Edit > Convert Case on the selection |
| Possessive quantifiers / atomic groups | \`a++\`, \`(?>...)\` | Not supported |
| Lookbehind | Fixed length only | Variable length supported |
| \`.\` matches newline | Option ". matches newline" | Use \`[\\s\\S]\` |
| \`^\` / \`$\` | Line anchors | Line anchors (multiline flag is always on) |
| \`\\A\`, \`\\Z\`, \`\\z\` | Supported | Not supported |
| POSIX classes \`[[:alpha:]]\` | Supported | Not supported; use \`\\p{L}\` |
| Unicode properties | Limited | \`\\p{L}\`, \`\\p{Lu}\`, \`\\p{N}\` (unicode flag on) |

Replace All never replaces zero-length matches (for example a lone \`^\`) to avoid runaway edits.
`;
