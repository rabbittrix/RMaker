//! Parses `compile_commands.json` into a build dependency graph.

use rayon::prelude::*;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum ParseError {
    #[error("failed to read {0}: {1}")]
    Read(String, #[source] std::io::Error),
    #[error("invalid JSON: {0}")]
    Json(#[from] serde_json::Error),
    #[error("{0}")]
    Message(String),
}

impl From<ParseError> for String {
    fn from(value: ParseError) -> Self {
        value.to_string()
    }
}

#[derive(Serialize, Deserialize, Clone)]
pub struct CompileCommand {
    pub directory: String,
    pub file: String,
    pub command: Option<String>,
    pub arguments: Option<Vec<String>>,
}

#[derive(Serialize, Clone)]
pub struct BuildNode {
    pub id: String,
    pub name: String,
    pub lang: String,
    pub command: String,
}

#[derive(Serialize, Clone)]
pub struct BuildEdge {
    pub source: String,
    pub target: String,
    pub kind: String,
}

#[derive(Serialize)]
pub struct BuildGraph {
    pub nodes: Vec<BuildNode>,
    pub edges: Vec<BuildEdge>,
}

fn normalize_id(path: &Path) -> String {
    let resolved = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let mut s = resolved.to_string_lossy().replace('\\', "/");
    if let Some(stripped) = s.strip_prefix("//?/") {
        s = stripped.to_string();
    }
    if s.starts_with(r"\\?\") {
        s = s.trim_start_matches(r"\\?\").replace('\\', "/");
    }
    s
}

fn detect_language(path: &Path) -> String {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("c") => "c".into(),
        Some("cc" | "cpp" | "cxx" | "c++") => "cpp".into(),
        Some("h") => "c".into(),
        Some("hh" | "hpp" | "hxx" | "h++") => "cpp".into(),
        Some("rs") => "rust".into(),
        _ => "unknown".into(),
    }
}

fn file_name(path: &Path) -> String {
    path.file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("unknown")
        .to_string()
}

fn resolve_input_path(path: &str) -> PathBuf {
    let p = PathBuf::from(path);
    if p.is_absolute() {
        return p;
    }
    std::env::current_dir()
        .map(|cwd| cwd.join(&p))
        .unwrap_or(p)
}

fn resolve_file(directory: &Path, file: &str) -> PathBuf {
    let p = PathBuf::from(file);
    if p.is_absolute() {
        p
    } else {
        directory.join(p)
    }
}

fn tokenize_command(command: &str, arguments: Option<&[String]>) -> Vec<String> {
    if let Some(args) = arguments {
        if !args.is_empty() {
            return args.to_vec();
        }
    }
    shell_words::split(command).unwrap_or_default()
}

fn extract_include_paths(tokens: &[String], compile_dir: &Path) -> Vec<PathBuf> {
    let mut paths = Vec::new();
    let mut i = 0;
    while i < tokens.len() {
        let tok = &tokens[i];
        if tok == "-I" {
            if let Some(next) = tokens.get(i + 1) {
                paths.push(compile_dir.join(next));
                i += 2;
                continue;
            }
        } else if let Some(rest) = tok.strip_prefix("-I") {
            if !rest.is_empty() {
                paths.push(compile_dir.join(rest));
            }
        } else if tok == "-isystem" {
            if let Some(next) = tokens.get(i + 1) {
                paths.push(compile_dir.join(next));
                i += 2;
                continue;
            }
        }
        i += 1;
    }
    paths
}

fn raw_command(entry: &CompileCommand) -> String {
    if let Some(cmd) = &entry.command {
        if !cmd.is_empty() {
            return cmd.clone();
        }
    }
    if let Some(args) = &entry.arguments {
        return args.join(" ");
    }
    String::new()
}

fn scan_quoted_includes(content: &str) -> Vec<String> {
    static RE: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    let re = RE.get_or_init(|| Regex::new(r#"#include\s+"([^"]+)""#).expect("include regex"));
    re.captures_iter(content)
        .filter_map(|c| c.get(1).map(|m| m.as_str().to_string()))
        .collect()
}

fn scan_rust_mods(content: &str) -> Vec<String> {
    static RE: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    let re = RE.get_or_init(|| Regex::new(r"(?m)^\s*mod\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*;").expect("mod regex"));
    re.captures_iter(content)
        .filter_map(|c| c.get(1).map(|m| m.as_str().to_string()))
        .collect()
}

fn resolve_include(
    include: &str,
    source_file: &Path,
    compile_dir: &Path,
    include_paths: &[PathBuf],
) -> Option<PathBuf> {
    let candidates = [
        source_file.parent().map(|p| p.join(include)),
        Some(compile_dir.join(include)),
    ]
    .into_iter()
    .flatten()
    .chain(include_paths.iter().map(|ip| ip.join(include)));

    let include_dir = compile_dir.join("include");
    for candidate in candidates
        .chain(std::iter::once(include_dir.join(include.strip_prefix("include/").unwrap_or(include))))
    {
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn resolve_rust_mod(mod_name: &str, source_file: &Path) -> Option<PathBuf> {
    let parent = source_file.parent()?;
    let flat = parent.join(format!("{mod_name}.rs"));
    if flat.is_file() {
        return Some(flat);
    }
    let nested = parent.join(mod_name).join("mod.rs");
    if nested.is_file() {
        return Some(nested);
    }
    None
}

struct EntryContext {
    source_id: String,
    source_path: PathBuf,
    compile_dir: PathBuf,
    include_paths: Vec<PathBuf>,
    lang: String,
}

fn edges_for_entry(ctx: &EntryContext, known_nodes: &HashMap<String, PathBuf>) -> Vec<BuildEdge> {
    let content = match fs::read_to_string(&ctx.source_path) {
        Ok(c) => c,
        Err(_) => return Vec::new(),
    };

    let mut edges = Vec::new();

    if ctx.lang == "rust" {
        for mod_name in scan_rust_mods(&content) {
            if let Some(target_path) = resolve_rust_mod(&mod_name, &ctx.source_path) {
                let target_id = normalize_id(&target_path);
                if known_nodes.contains_key(&target_id) {
                    edges.push(BuildEdge {
                        source: ctx.source_id.clone(),
                        target: target_id,
                        kind: "mod".into(),
                    });
                }
            }
        }
        return edges;
    }

    for inc in scan_quoted_includes(&content) {
        if let Some(target_path) = resolve_include(
            &inc,
            &ctx.source_path,
            &ctx.compile_dir,
            &ctx.include_paths,
        ) {
            let target_id = normalize_id(&target_path);
            if known_nodes.contains_key(&target_id) {
                edges.push(BuildEdge {
                    source: ctx.source_id.clone(),
                    target: target_id,
                    kind: "include".into(),
                });
            }
        }
    }

    edges
}

pub fn parse_compile_commands_file(path: &str) -> Result<BuildGraph, ParseError> {
    let resolved = resolve_input_path(path);
    let bytes = fs::read(&resolved).map_err(|e| ParseError::Read(path.to_string(), e))?;
    let entries: Vec<CompileCommand> = serde_json::from_slice(&bytes)?;

    let contexts: Vec<EntryContext> = entries
        .iter()
        .map(|entry| {
            let compile_dir = PathBuf::from(&entry.directory);
            let source_path = resolve_file(&compile_dir, &entry.file);
            let lang = detect_language(&source_path);
            let tokens = tokenize_command(
                entry.command.as_deref().unwrap_or(""),
                entry.arguments.as_deref(),
            );
            let include_paths = extract_include_paths(&tokens, &compile_dir);
            EntryContext {
                source_id: normalize_id(&source_path),
                source_path,
                compile_dir,
                include_paths,
                lang,
            }
        })
        .collect();

    let mut nodes_map: HashMap<String, BuildNode> = HashMap::new();
    for (entry, ctx) in entries.iter().zip(contexts.iter()) {
        nodes_map.entry(ctx.source_id.clone()).or_insert_with(|| BuildNode {
            id: ctx.source_id.clone(),
            name: file_name(&ctx.source_path),
            lang: ctx.lang.clone(),
            command: raw_command(entry),
        });
    }
    let nodes: Vec<BuildNode> = nodes_map.into_values().collect();

    let known_nodes: HashMap<String, PathBuf> = contexts
        .iter()
        .map(|c| (c.source_id.clone(), c.source_path.clone()))
        .collect();

    let edge_lists: Vec<Vec<BuildEdge>> = contexts
        .par_iter()
        .map(|ctx| edges_for_entry(ctx, &known_nodes))
        .collect();

    let mut edges: Vec<BuildEdge> = edge_lists.into_iter().flatten().collect();
    let mut edge_seen = HashSet::new();
    edges.retain(|e| {
        edge_seen.insert((e.source.clone(), e.target.clone(), e.kind.clone()))
    });

    Ok(BuildGraph { nodes, edges })
}

#[tauri::command]
pub fn parse_compile_commands(path: String) -> Result<BuildGraph, String> {
    parse_compile_commands_file(&path).map_err(String::from)
}

/// Resolves the bundled mock DB when running `tauri dev` from the repo root.
#[tauri::command]
pub fn default_compile_commands_path() -> Option<String> {
    let cwd = std::env::current_dir().ok()?;
    for candidate in [
        cwd.join("public").join("mock-compile_commands.json"),
        cwd.join("..").join("public").join("mock-compile_commands.json"),
    ] {
        if candidate.is_file() {
            return Some(candidate.to_string_lossy().into_owned());
        }
    }
    None
}