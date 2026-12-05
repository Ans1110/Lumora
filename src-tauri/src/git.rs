use crate::error::{Error, Result};
use git2::{DiffOptions, Oid, Repository, Sort};
use serde::Serialize;
use std::path::{Path, PathBuf};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Commit {
    id: String,
    summary: String,
    author: String,
    time: i64,
    additions: usize,
    deletions: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoInfo {
    root: String,
    branch: Option<String>,
    rel_path: String,
}

fn open(path: &Path) -> Result<(Repository, PathBuf)> {
    let repo = Repository::discover(path)?;
    let root = repo.workdir().ok_or("bare repository")?.to_path_buf();
    // canonicalise both so /private/var vs /var style differences don't break strip_prefix
    let canon = |p: &Path| p.canonicalize().unwrap_or_else(|_| p.to_path_buf());
    let rel = canon(path)
        .strip_prefix(canon(&root))
        .map_err(|_| Error("file is outside the repository".into()))?
        .to_path_buf();
    Ok((repo, rel))
}

fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> impl std::future::Future<Output = Result<T>> {
    async move { tauri::async_runtime::spawn_blocking(f).await.map_err(|e| Error(e.to_string()))? }
}

#[tauri::command]
pub async fn git_info(path: String) -> Result<Option<RepoInfo>> {
    blocking(move || {
        let Ok((repo, rel)) = open(Path::new(&path)) else { return Ok(None) };
        let branch = repo.head().ok().and_then(|h| h.shorthand().ok().map(str::to_owned));
        Ok(Some(RepoInfo {
            root: repo.workdir().unwrap().to_string_lossy().into_owned(),
            branch,
            rel_path: rel.to_string_lossy().into_owned(),
        }))
    })
    .await
}

/// Commits that changed `path`, newest first. Walks at most `scan` commits so huge repos stay responsive.
#[tauri::command]
pub async fn git_file_history(path: String, limit: Option<usize>) -> Result<Vec<Commit>> {
    blocking(move || {
        let (repo, rel) = open(Path::new(&path))?;
        let limit = limit.unwrap_or(100).min(500);
        let scan = 20_000;
        let mut walk = repo.revwalk()?;
        walk.set_sorting(Sort::TIME)?;
        if walk.push_head().is_err() {
            return Ok(vec![]); // empty repo
        }
        let entry_id = |c: &git2::Commit| -> Option<Oid> { c.tree().ok()?.get_path(&rel).ok().map(|e| e.id()) };

        let mut out = Vec::new();
        for oid in walk.take(scan) {
            let commit = repo.find_commit(oid?)?;
            let cur = entry_id(&commit);
            let changed = if commit.parent_count() == 0 {
                cur.is_some()
            } else {
                commit.parents().all(|p| entry_id(&p) != cur) // ignore merges that just carried it over
            };
            if !changed {
                continue;
            }
            let (additions, deletions) = line_stats(&repo, &commit, &rel).unwrap_or((0, 0));
            let sig = commit.author();
            out.push(Commit {
                id: oid_str(commit.id()),
                summary: commit.summary().ok().flatten().unwrap_or("").to_owned(),
                author: sig.name().unwrap_or("").to_owned(),
                time: commit.time().seconds(),
                additions,
                deletions,
            });
            if out.len() >= limit {
                break;
            }
        }
        Ok(out)
    })
    .await
}

fn oid_str(o: Oid) -> String {
    o.to_string()
}

fn line_stats(repo: &Repository, commit: &git2::Commit, rel: &Path) -> Result<(usize, usize)> {
    let new_tree = commit.tree()?;
    let old_tree = commit.parent(0).ok().and_then(|p| p.tree().ok());
    let mut opts = DiffOptions::new();
    opts.pathspec(rel).context_lines(0);
    let diff = repo.diff_tree_to_tree(old_tree.as_ref(), Some(&new_tree), Some(&mut opts))?;
    let s = diff.stats()?;
    Ok((s.insertions(), s.deletions()))
}

/// File content at a commit (`None` = file did not exist there).
#[tauri::command]
pub async fn git_file_at(path: String, commit: String) -> Result<Option<String>> {
    blocking(move || {
        let (repo, rel) = open(Path::new(&path))?;
        let c = repo.find_commit(Oid::from_str(&commit)?)?;
        let Ok(entry) = c.tree()?.get_path(&rel) else { return Ok(None) };
        let blob = repo.find_blob(entry.id())?;
        Ok(Some(String::from_utf8_lossy(blob.content()).into_owned()))
    })
    .await
}

/// Content of the file in the parent of `commit` – used for "what changed in this commit" diffs.
#[tauri::command]
pub async fn git_file_before(path: String, commit: String) -> Result<Option<String>> {
    blocking(move || {
        let (repo, rel) = open(Path::new(&path))?;
        let c = repo.find_commit(Oid::from_str(&commit)?)?;
        let Ok(parent) = c.parent(0) else { return Ok(None) };
        let Ok(entry) = parent.tree()?.get_path(&rel) else { return Ok(None) };
        let blob = repo.find_blob(entry.id())?;
        Ok(Some(String::from_utf8_lossy(blob.content()).into_owned()))
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusEntry {
    path: String,
    status: &'static str,
}

/// Working-tree status for decorating the file tree.
#[tauri::command]
pub async fn git_status(root: String) -> Result<Vec<StatusEntry>> {
    blocking(move || {
        let Ok(repo) = Repository::discover(&root) else { return Ok(vec![]) };
        let Some(wd) = repo.workdir().map(Path::to_path_buf) else { return Ok(vec![]) };
        let mut opts = git2::StatusOptions::new();
        opts.include_untracked(true).recurse_untracked_dirs(false).exclude_submodules(true);
        let statuses = repo.statuses(Some(&mut opts))?;
        Ok(statuses
            .iter()
            .filter_map(|s| {
                let st = s.status();
                let status = if st.is_wt_new() || st.is_index_new() {
                    "A"
                } else if st.is_wt_modified() || st.is_index_modified() {
                    "M"
                } else if st.is_wt_deleted() || st.is_index_deleted() {
                    "D"
                } else if st.is_wt_renamed() || st.is_index_renamed() {
                    "R"
                } else {
                    return None;
                };
                Some(StatusEntry { path: wd.join(s.path().ok()?).to_string_lossy().into_owned(), status })
            })
            .take(5000)
            .collect())
    })
    .await
}
