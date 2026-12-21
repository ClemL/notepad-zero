//! Find / Replace in Files (spec §4.2, desktop column).
//!
//! Walking uses the `ignore` crate (ripgrep's walker: parallel, honors .gitignore). Matching uses
//! `fancy-regex` rather than `grep-searcher` so patterns behave like the JavaScript regexes used in the
//! editor (lookaround, backreferences); plain patterns are delegated to the `regex` engine internally.

use crate::text::{decode_file, encode_file, looks_binary};
use fancy_regex::{Captures, Regex, RegexBuilder};
use globset::{Glob, GlobSet, GlobSetBuilder};
use ignore::{WalkBuilder, WalkState};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SearchQuery {
    pub pattern: String,
    pub is_regex: bool,
    pub match_case: bool,
    pub whole_word: bool,
    #[serde(default)]
    pub include: Option<String>,
    #[serde(default)]
    pub exclude: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    pub path: String,
    pub line: usize,
    /// 1-based, in UTF-16 code units (what Monaco uses).
    pub column: usize,
    /// Match length in UTF-16 code units.
    pub length: usize,
    pub preview: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FilePreview {
    pub path: String,
    pub count: usize,
    pub before: String,
    pub after: String,
}

pub const DEFAULT_EXCLUDED_DIRS: &[&str] = &["node_modules", ".git", "bin", "obj", "dist", "target", ".vs", ".idea", "packages", "__pycache__"];
pub const MAX_FILE_BYTES: u64 = 20 * 1024 * 1024;

#[derive(Debug, thiserror::Error)]
pub enum SearchError {
    #[error("invalid pattern: {0}")]
    Pattern(String),
    #[error("invalid filter: {0}")]
    Filter(String),
    #[error("{0}")]
    Io(String),
}

fn escape(s: &str) -> String {
    fancy_regex::escape(s).into_owned()
}

pub fn build_regex(q: &SearchQuery) -> Result<Regex, SearchError> {
    if q.pattern.is_empty() {
        return Err(SearchError::Pattern("empty pattern".into()));
    }
    let mut src = if q.is_regex { q.pattern.clone() } else { escape(&q.pattern) };
    if q.whole_word {
        src = format!(r"(?<![\p{{L}}\p{{N}}_])(?:{src})(?![\p{{L}}\p{{N}}_])");
    }
    let mut b = RegexBuilder::new(&format!("(?m){src}"));
    b.case_insensitive(!q.match_case);
    b.build().map_err(|e| SearchError::Pattern(e.to_string()))
}

enum Part {
    Lit(String),
    Group(usize),
    Named(String),
}

/// Replacement compiler with the same rules as the TypeScript engine:
/// regex mode understands `\n \r \t \\ \0-\9 $1 $& $$ $<name>`; literal mode inserts the text verbatim.
pub struct Replacement {
    parts: Vec<Part>,
}

impl Replacement {
    pub fn compile(rep: &str, is_regex: bool) -> Self {
        if !is_regex {
            return Self { parts: vec![Part::Lit(rep.to_string())] };
        }
        let chars: Vec<char> = rep.chars().collect();
        let mut parts = Vec::new();
        let mut buf = String::new();
        let mut i = 0;
        let flush = |buf: &mut String, parts: &mut Vec<Part>| {
            if !buf.is_empty() {
                parts.push(Part::Lit(std::mem::take(buf)));
            }
        };
        while i < chars.len() {
            let c = chars[i];
            let n = chars.get(i + 1).copied();
            match (c, n) {
                ('\\', Some(n)) => {
                    i += 2;
                    match n {
                        'n' => buf.push('\n'),
                        'r' => buf.push('\r'),
                        't' => buf.push('\t'),
                        '\\' => buf.push('\\'),
                        d if d.is_ascii_digit() => {
                            flush(&mut buf, &mut parts);
                            parts.push(Part::Group(d.to_digit(10).unwrap() as usize));
                        }
                        other => {
                            buf.push('\\');
                            buf.push(other);
                        }
                    }
                }
                ('$', Some('$')) => {
                    buf.push('$');
                    i += 2;
                }
                ('$', Some('&')) => {
                    flush(&mut buf, &mut parts);
                    parts.push(Part::Group(0));
                    i += 2;
                }
                ('$', Some(d)) if d.is_ascii_digit() => {
                    flush(&mut buf, &mut parts);
                    let two = chars.get(i + 2).filter(|c| c.is_ascii_digit());
                    if let Some(t) = two {
                        parts.push(Part::Group((d.to_digit(10).unwrap() * 10 + t.to_digit(10).unwrap()) as usize));
                        i += 3;
                    } else {
                        parts.push(Part::Group(d.to_digit(10).unwrap() as usize));
                        i += 2;
                    }
                }
                ('$', Some('<')) => {
                    if let Some(end) = chars[i + 2..].iter().position(|&c| c == '>') {
                        flush(&mut buf, &mut parts);
                        parts.push(Part::Named(chars[i + 2..i + 2 + end].iter().collect()));
                        i += end + 3;
                    } else {
                        buf.push('$');
                        i += 1;
                    }
                }
                _ => {
                    buf.push(c);
                    i += 1;
                }
            }
        }
        flush(&mut buf, &mut parts);
        Self { parts }
    }

    pub fn expand(&self, caps: &Captures<str>) -> String {
        let mut out = String::new();
        for p in &self.parts {
            match p {
                Part::Lit(s) => out.push_str(s),
                Part::Group(g) => out.push_str(caps.get(*g).map(|m| m.as_str()).unwrap_or("")),
                Part::Named(n) => out.push_str(caps.name(n).map(|m| m.as_str()).unwrap_or("")),
            }
        }
        out
    }
}

/// Replaces every non-empty match. Returns the new text and the number of replacements.
pub fn replace_all_in_text(text: &str, re: &Regex, rep: &Replacement) -> (String, usize) {
    let mut out = String::with_capacity(text.len());
    let mut last = 0;
    let mut count = 0;
    for caps in re.captures_iter(text) {
        let Ok(caps) = caps else { break };
        let m = caps.get(0).unwrap();
        if m.start() == m.end() {
            continue;
        }
        out.push_str(&text[last..m.start()]);
        out.push_str(&rep.expand(&caps));
        last = m.end();
        count += 1;
    }
    out.push_str(&text[last..]);
    (out, count)
}

fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

pub fn find_in_text(path: &str, text: &str, re: &Regex, limit: usize) -> Vec<Hit> {
    let mut hits = Vec::new();
    let mut line_starts = vec![0usize];
    for (i, b) in text.bytes().enumerate() {
        if b == b'\n' {
            line_starts.push(i + 1);
        }
    }
    for m in re.find_iter(text) {
        let Ok(m) = m else { break };
        if m.start() == m.end() {
            continue;
        }
        let li = match line_starts.binary_search(&m.start()) {
            Ok(i) => i,
            Err(i) => i - 1,
        };
        let ls = line_starts[li];
        let le = line_starts.get(li + 1).map(|e| e - 1).unwrap_or(text.len());
        hits.push(Hit {
            path: path.to_string(),
            line: li + 1,
            column: utf16_len(&text[ls..m.start()]) + 1,
            length: utf16_len(m.as_str()),
            preview: text[ls..le].chars().take(400).collect(),
        });
        if hits.len() >= limit {
            break;
        }
    }
    hits
}

/// Include/exclude filters ("*.sql;*.ps1", "**/bin/**"). Patterns without a slash match the file name.
pub struct Filter {
    include_name: GlobSet,
    include_path: GlobSet,
    exclude_name: GlobSet,
    exclude_path: GlobSet,
    has_include: bool,
}

fn split_globs(s: &Option<String>) -> Vec<String> {
    s.as_deref().unwrap_or("").split([';', ',']).map(|p| p.trim().to_string()).filter(|p| !p.is_empty()).collect()
}

impl Filter {
    pub fn new(include: &Option<String>, exclude: &Option<String>) -> Result<Self, SearchError> {
        let build = |pats: &[String], with_slash: bool| -> Result<GlobSet, SearchError> {
            let mut b = GlobSetBuilder::new();
            for p in pats.iter().filter(|p| p.contains('/') == with_slash) {
                let g = globset::GlobBuilder::new(p).case_insensitive(true).literal_separator(false).build().map_err(|e| SearchError::Filter(e.to_string()))?;
                b.add(g);
            }
            b.build().map_err(|e| SearchError::Filter(e.to_string()))
        };
        let inc = split_globs(include);
        let exc = split_globs(exclude);
        let _ = Glob::new("*");
        Ok(Self {
            include_name: build(&inc, false)?,
            include_path: build(&inc, true)?,
            exclude_name: build(&exc, false)?,
            exclude_path: build(&exc, true)?,
            has_include: !inc.is_empty(),
        })
    }

    pub fn matches(&self, rel: &Path) -> bool {
        let rel_s = rel.to_string_lossy().replace('\\', "/");
        let name = rel.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        if self.exclude_name.is_match(&name) || self.exclude_path.is_match(&rel_s) {
            return false;
        }
        !self.has_include || self.include_name.is_match(&name) || self.include_path.is_match(&rel_s)
    }
}

fn walker(root: &Path) -> WalkBuilder {
    let mut b = WalkBuilder::new(root);
    b.hidden(false).git_ignore(true).git_global(false).git_exclude(true).ignore(true).parents(true).follow_links(false);
    b.filter_entry(|e| {
        let name = e.file_name().to_string_lossy();
        !(e.file_type().map(|t| t.is_dir()).unwrap_or(false) && DEFAULT_EXCLUDED_DIRS.contains(&name.as_ref()))
    });
    b
}

/// Collects candidate files under `root` (parallel walk).
pub fn collect_files(root: &Path, filter: &Filter, cancel: &AtomicBool) -> Vec<PathBuf> {
    let files = Arc::new(Mutex::new(Vec::new()));
    walker(root).build_parallel().run(|| {
        let files = Arc::clone(&files);
        Box::new(move |entry| {
            if cancel.load(Ordering::Relaxed) {
                return WalkState::Quit;
            }
            if let Ok(e) = entry {
                if e.file_type().map(|t| t.is_file()).unwrap_or(false) {
                    let rel = e.path().strip_prefix(root).unwrap_or(e.path());
                    if filter.matches(rel) && e.metadata().map(|m| m.len() <= MAX_FILE_BYTES).unwrap_or(false) {
                        files.lock().unwrap().push(e.into_path());
                    }
                }
            }
            WalkState::Continue
        })
    });
    let mut v = Arc::try_unwrap(files).map(|m| m.into_inner().unwrap()).unwrap_or_default();
    v.sort();
    v
}

/// Runs `f` over `items` on a small thread pool (no rayon dependency).
fn par_each<T: Sync, F: Fn(&T) + Sync>(items: &[T], f: F) {
    let next = AtomicUsize::new(0);
    let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).min(16);
    std::thread::scope(|s| {
        for _ in 0..threads {
            s.spawn(|| loop {
                let i = next.fetch_add(1, Ordering::Relaxed);
                if i >= items.len() {
                    break;
                }
                f(&items[i]);
            });
        }
    });
}

pub struct SearchSummary {
    pub files_scanned: usize,
}

/// Streams hits through `on_hits` (batched per file). Stops when `cancel` is set or `limit` hits are reached.
pub fn search<F>(root: &Path, q: &SearchQuery, limit: usize, cancel: &AtomicBool, on_hits: F) -> Result<SearchSummary, SearchError>
where
    F: Fn(Vec<Hit>) + Sync,
{
    let re = build_regex(q)?;
    let filter = Filter::new(&q.include, &q.exclude)?;
    let files = collect_files(root, &filter, cancel);
    let total = AtomicUsize::new(0);
    let scanned = AtomicUsize::new(0);
    par_each(&files, |p| {
        if cancel.load(Ordering::Relaxed) || total.load(Ordering::Relaxed) >= limit {
            return;
        }
        let Ok(bytes) = std::fs::read(p) else { return };
        scanned.fetch_add(1, Ordering::Relaxed);
        if looks_binary(&bytes) {
            return;
        }
        let tf = decode_file(&bytes);
        let hits = find_in_text(&p.to_string_lossy(), &tf.text, &re, 5000);
        if !hits.is_empty() {
            let n = total.fetch_add(hits.len(), Ordering::Relaxed);
            if n >= limit {
                cancel.store(true, Ordering::Relaxed);
                return;
            }
            on_hits(hits);
        }
    });
    Ok(SearchSummary { files_scanned: scanned.load(Ordering::Relaxed) })
}

/// Dry run: computes the replaced text for every matching file (spec: preview is mandatory).
pub fn replace_preview(root: &Path, q: &SearchQuery, replacement: &str) -> Result<Vec<FilePreview>, SearchError> {
    let re = build_regex(q)?;
    let rep = Replacement::compile(replacement, q.is_regex);
    let filter = Filter::new(&q.include, &q.exclude)?;
    let cancel = AtomicBool::new(false);
    let files = collect_files(root, &filter, &cancel);
    let out = Mutex::new(Vec::new());
    par_each(&files, |p| {
        let Ok(bytes) = std::fs::read(p) else { return };
        if looks_binary(&bytes) {
            return;
        }
        let tf = decode_file(&bytes);
        let (after, count) = replace_all_in_text(&tf.text, &re, &rep);
        if count > 0 {
            out.lock().unwrap().push(FilePreview { path: p.to_string_lossy().into_owned(), count, before: tf.text, after });
        }
    });
    let mut v = out.into_inner().unwrap();
    v.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(v)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyResult {
    pub written: usize,
    pub total_replacements: usize,
    pub errors: Vec<(String, String)>,
}

/// Writes the replacement to the given files, keeping each file's encoding and line endings.
/// A file whose current replacement result differs from `expected_after` (changed since the preview) is skipped.
pub fn replace_apply(paths: &[(String, String)], q: &SearchQuery, replacement: &str) -> Result<ApplyResult, SearchError> {
    let re = build_regex(q)?;
    let rep = Replacement::compile(replacement, q.is_regex);
    let mut res = ApplyResult { written: 0, total_replacements: 0, errors: Vec::new() };
    for (path, expected_after) in paths {
        let r = (|| -> Result<usize, String> {
            let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
            let tf = decode_file(&bytes);
            let (after, count) = replace_all_in_text(&tf.text, &re, &rep);
            if &after != expected_after {
                return Err("file changed since the preview; run the preview again".into());
            }
            let out = encode_file(&after, tf.encoding, tf.eol)?;
            // Write to a temp file in the same folder, then rename, so a crash never leaves a half-written file.
            let tmp = format!("{path}.scratchpad-tmp");
            std::fs::write(&tmp, &out).map_err(|e| e.to_string())?;
            std::fs::rename(&tmp, path).map_err(|e| {
                let _ = std::fs::remove_file(&tmp);
                e.to_string()
            })?;
            Ok(count)
        })();
        match r {
            Ok(c) => {
                res.written += 1;
                res.total_replacements += c;
            }
            Err(e) => res.errors.push((path.clone(), e)),
        }
    }
    Ok(res)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::text::{encode, Encoding};

    fn q(p: &str, regex: bool) -> SearchQuery {
        SearchQuery { pattern: p.into(), is_regex: regex, ..Default::default() }
    }

    #[test]
    fn replacement_rules_match_the_ts_engine() {
        let re = build_regex(&q(r"(\w+) (\w+)", true)).unwrap();
        assert_eq!(replace_all_in_text("John Smith", &re, &Replacement::compile("$2, $1", true)).0, "Smith, John");
        assert_eq!(replace_all_in_text("John Smith", &re, &Replacement::compile(r"\2\n\1", true)).0, "Smith\nJohn");
        let re = build_regex(&q(r"(?<y>\d+)-(?<m>\d+)-(?<d>\d+)", true)).unwrap();
        assert_eq!(replace_all_in_text("2026-12-20", &re, &Replacement::compile("$<m>/$<d>/$<y>", true)).0, "12/20/2026");
        let re = build_regex(&q(".", false)).unwrap();
        assert_eq!(replace_all_in_text("a.b", &re, &Replacement::compile("$1", false)).0, "a$1b");
        let re = build_regex(&q("x*", true)).unwrap();
        assert_eq!(replace_all_in_text("abc", &re, &Replacement::compile("-", true)), ("abc".into(), 0));
    }

    #[test]
    fn whole_word_case_and_lookaround() {
        let mut qq = q("cat", false);
        qq.whole_word = true;
        let re = build_regex(&qq).unwrap();
        assert_eq!(find_in_text("f", "cat catalog Cat", &re, 100).len(), 2);
        qq.match_case = true;
        let re = build_regex(&qq).unwrap();
        assert_eq!(find_in_text("f", "cat catalog Cat", &re, 100).len(), 1);
        let re = build_regex(&q(r"(?<=\$)\w+", true)).unwrap();
        assert_eq!(find_in_text("f", "cost $amount", &re, 10)[0].column, 7);
    }

    #[test]
    fn columns_are_utf16() {
        let re = build_regex(&q("x", false)).unwrap();
        let hits = find_in_text("f", "a\n\u{1F600}\u{e9}x", &re, 10);
        assert_eq!((hits[0].line, hits[0].column), (2, 4));
    }

    #[test]
    fn filters() {
        let f = Filter::new(&Some("*.sql;*.ps1".into()), &Some("**/legacy/**".into())).unwrap();
        assert!(f.matches(Path::new("src/a.sql")));
        assert!(!f.matches(Path::new("src/a.cs")));
        assert!(!f.matches(Path::new("src/legacy/a.sql")));
        assert!(Filter::new(&None, &None).unwrap().matches(Path::new("x.txt")));
    }

    #[test]
    fn search_and_replace_on_disk_preserving_format() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.sql"), encode("SELECT a\r\nFROM t WITH (NOLOCK)\r\n", Encoding::Utf8Bom).unwrap()).unwrap();
        std::fs::write(dir.path().join("b.sql"), encode("select 1 from t with (nolock)\n", Encoding::Utf16Le).unwrap()).unwrap();
        std::fs::create_dir(dir.path().join("node_modules")).unwrap();
        std::fs::write(dir.path().join("node_modules").join("c.sql"), "NOLOCK").unwrap();
        std::fs::write(dir.path().join("bin.dat"), [0u8, 1, 2, 78, 79, 76, 79, 67, 75]).unwrap();

        let query = q("nolock", false);
        let cancel = AtomicBool::new(false);
        let hits = Mutex::new(Vec::new());
        let s = search(dir.path(), &query, 1000, &cancel, |h| hits.lock().unwrap().extend(h)).unwrap();
        let hits = hits.into_inner().unwrap();
        assert_eq!(hits.len(), 2, "{hits:?}");
        assert!(s.files_scanned >= 2);

        let preview = replace_preview(dir.path(), &query, "READCOMMITTED").unwrap();
        assert_eq!(preview.len(), 2);
        let pairs: Vec<(String, String)> = preview.iter().map(|p| (p.path.clone(), p.after.clone())).collect();
        let res = replace_apply(&pairs, &query, "READCOMMITTED").unwrap();
        assert_eq!((res.written, res.total_replacements), (2, 2));
        let a = std::fs::read(dir.path().join("a.sql")).unwrap();
        assert_eq!(a, encode("SELECT a\r\nFROM t WITH (READCOMMITTED)\r\n", Encoding::Utf8Bom).unwrap());
        let b = std::fs::read(dir.path().join("b.sql")).unwrap();
        assert_eq!(b, encode("select 1 from t with (READCOMMITTED)\n", Encoding::Utf16Le).unwrap());
    }

    #[test]
    fn apply_refuses_files_changed_after_preview() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("a.txt");
        std::fs::write(&p, "foo\n").unwrap();
        let query = q("foo", false);
        let preview = replace_preview(dir.path(), &query, "bar").unwrap();
        std::fs::write(&p, "foo foo\n").unwrap();
        let res = replace_apply(&[(preview[0].path.clone(), preview[0].after.clone())], &query, "bar").unwrap();
        assert_eq!(res.written, 0);
        assert_eq!(res.errors.len(), 1);
        assert_eq!(std::fs::read_to_string(&p).unwrap(), "foo foo\n");
    }

    /// Spec §8 phase 2 exit criterion: replace-in-files across 5,000 files with preview in < 5 s on SSD.
    /// Run with `cargo test --release -- --ignored perf_5000_files`.
    #[test]
    #[ignore]
    fn perf_5000_files() {
        let dir = tempfile::tempdir().unwrap();
        for i in 0..5000 {
            let sub = dir.path().join(format!("d{}", i % 50));
            std::fs::create_dir_all(&sub).unwrap();
            let body: String = (0..60).map(|l| format!("SELECT col{l}, other FROM dbo.Table{i} WITH (NOLOCK) WHERE id = {l};\r\n")).collect();
            std::fs::write(sub.join(format!("f{i}.sql")), body).unwrap();
        }
        let query = q("NOLOCK", false);
        let t = std::time::Instant::now();
        let preview = replace_preview(dir.path(), &query, "READCOMMITTED").unwrap();
        let t_preview = t.elapsed();
        let pairs: Vec<(String, String)> = preview.iter().map(|p| (p.path.clone(), p.after.clone())).collect();
        let res = replace_apply(&pairs, &query, "READCOMMITTED").unwrap();
        let total = t.elapsed();
        println!("preview {:?}, preview+apply {:?}, files {}, replacements {}", t_preview, total, res.written, res.total_replacements);
        assert_eq!(res.written, 5000);
        assert!(total.as_secs_f64() < 5.0);
    }
}
