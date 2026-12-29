// The pure rules of the changes mode and the external commit dialog (CHR-1453, ADR-016 §4, design tag note chr-1449): how a
// `get_branch_diff` answer becomes rows, how a unified diff becomes lines, and which reason leads to which state. No DOM, no fetch.
// File content is untrusted: nothing here builds markup; the DOM layer puts every string in as text.

export const SECTIONS = /** @type {const} */ (["uncommitted", "ahead", "pushed"]);

/** The heading of a section; the pushed one names the default branch it is not in yet. */
export const sectionLabel = (section, defaultBranch = "main") => ({ uncommitted: "Not committed", ahead: "Committed, not on origin", pushed: `Pushed, not in ${defaultBranch}` })[section];

/** @typedef {"uncommitted" | "ahead" | "pushed"} Section */
/** @typedef {{ path: string, old_path?: string, status: "added" | "modified" | "deleted" | "renamed", untracked?: true, directory?: true, binary: boolean | null, additions: number | null, deletions: number | null, patch?: string | null, patch_truncated?: boolean }} DiffEntry */

export const STATUS_LETTER = { added: "A", modified: "M", deleted: "D", renamed: "R" };
export const STATUS_LABEL = { added: "Added", modified: "Modified", deleted: "Deleted", renamed: "Renamed" };

const dirOf = (path) => path.slice(0, path.lastIndexOf("/") + 1);
const baseOf = (path) => path.slice(path.lastIndexOf("/") + 1);

/** A directory entry ends in "/": its name is the last real segment. */
function splitPath(path) {
  const trimmed = path.endsWith("/") ? path.slice(0, -1) : path;
  const dir = dirOf(trimmed);
  return { dir, name: baseOf(trimmed) + (path.endsWith("/") ? "/" : "") };
}

/**
 * The parts of a row: the directory (quiet), the file name, and for a rename the old name in front of it.
 * @param {DiffEntry} entry
 * @returns {{ dir: string, name: string, from: string | null }}
 */
export function pathParts(entry) {
  const { dir, name } = splitPath(entry.path);
  if (entry.status !== "renamed" || !entry.old_path) return { dir, name, from: null };
  return { dir, name, from: dirOf(entry.old_path) === dir ? baseOf(entry.old_path) : entry.old_path };
}

/** @param {DiffEntry} entry */
export const countsUnknown = (entry) => entry.binary !== true && !entry.untracked && !entry.directory && entry.additions === null && entry.deletions === null;

/**
 * What a row shows on its right: "+14 −3", "new, untracked", "binary", "folder". Zero parts are left out.
 * @param {DiffEntry} entry
 * @returns {{ kind: "text", text: string } | { kind: "counts", added: string | null, removed: string | null }}
 */
export function countsOf(entry) {
  if (entry.directory) return { kind: "text", text: "folder" };
  if (entry.binary === true) return { kind: "text", text: "binary" };
  if (entry.untracked) return { kind: "text", text: "new, untracked" };
  // Unknown is not zero: in a partial clone git cannot count what it does not have.
  if (countsUnknown(entry)) return { kind: "text", text: "line counts unknown" };
  const added = entry.additions ?? 0;
  const removed = entry.deletions ?? 0;
  if (added === 0 && removed === 0) return { kind: "text", text: "no line changes" };
  return { kind: "counts", added: added > 0 ? `+${added}` : null, removed: removed > 0 ? `\u2212${removed}` : null };
}

/** The key a row is told apart by: the same path can be in both sections. */
export const rowKey = (section, path) => `${section}:${path}`;

/**
 * The rows of all sections in the order they are shown, flat (previous / next walk this list).
 * @param {{ uncommitted: DiffEntry[], ahead: DiffEntry[] | null, pushed?: DiffEntry[] | null }} result
 * @returns {{ section: Section, entry: DiffEntry, key: string }[]}
 */
export function flatRows(result) {
  return SECTIONS.flatMap((section) => (result[section] ?? []).map((entry) => ({ section, entry, key: rowKey(section, entry.path) })));
}

/**
 * The header count of a section: "12 files", or for the ahead section "2 commits · 3 files" when the number of commits is known.
 * @param {DiffEntry[]} entries
 * @param {number | null} commits
 */
export function sectionCount(entries, commits = null, joint = " \u00b7 ") {
  const files = `${entries.length.toLocaleString("en-US")} ${entries.length === 1 ? "file" : "files"}`;
  return commits === null ? files : `${commits} ${commits === 1 ? "commit" : "commits"}${joint}${files}`;
}

// ---- unified diff -----------------------------------------------------------------------------

/** @typedef {{ type: "hunk" | "added" | "removed" | "context" | "note", old: number | null, new: number | null, text: string }} DiffLine */

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/**
 * Splits a unified diff into lines with their old and new line numbers. Everything before the first hunk (the `diff --git`,
 * `index`, `---` and `+++` lines) is the file header the view already shows; `\ No newline at end of file` stays as a note.
 * @param {string} patch
 * @returns {DiffLine[]}
 */
export function parsePatch(patch) {
  const lines = patch.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  /** @type {DiffLine[]} */
  const out = [];
  let oldNo = 0;
  let newNo = 0;
  let inHunk = false;
  for (const raw of lines) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    const hunk = HUNK.exec(line);
    if (hunk) {
      oldNo = Number(hunk[1]);
      newNo = Number(hunk[2]);
      inHunk = true;
      out.push({ type: "hunk", old: null, new: null, text: line });
    } else if (!inHunk) continue;
    else if (line.startsWith("+")) out.push({ type: "added", old: null, new: newNo++, text: line.slice(1) });
    else if (line.startsWith("-")) out.push({ type: "removed", old: oldNo++, new: null, text: line.slice(1) });
    else if (line.startsWith("\\")) out.push({ type: "note", old: null, new: null, text: line.slice(1).trim() });
    else out.push({ type: "context", old: oldNo++, new: newNo++, text: line.startsWith(" ") ? line.slice(1) : line });
  }
  return out;
}

// ---- states -----------------------------------------------------------------------------------

const firstLine = (message) => String(message ?? "").split("\n")[0];

/**
 * What a failed `get_branch_diff` leads to.
 * @param {{ reason?: string, message?: string }} err
 * @param {{ branch: string }} ctx
 * @returns {{ state: "gone" | "empty" | "failed", title: string, text: string }}
 */
export function diffProblem(err, ctx) {
  switch (err.reason) {
    case "worktree_not_found":
      return { state: "gone", title: `The changes of ${ctx.branch} can't be read`, text: "The branch folder is gone. Open the branch again to get a fresh folder." };
    case "empty_repository":
      return { state: "empty", title: "No commits yet", text: "This repository has no commits yet, so there is nothing to compare." };
    default:
      return { state: "failed", title: "git couldn\u2019t read the changes", text: firstLine(err.message) || "Try again in a moment." };
  }
}

/**
 * The words under "x is a binary file".
 * @param {DiffEntry} entry
 * @param {Section} section
 * @param {string} branch
 */
export function binaryNote(entry, section, branch) {
  const what = { added: "new in", modified: "changed in", deleted: "deleted in", renamed: "renamed in" }[entry.status];
  return `artisign shows line changes for text files only. This file is ${what} ${branch}${section === "uncommitted" ? " and not committed yet" : ""}.`;
}

/**
 * The notice under a cut diff.
 * @param {DiffEntry} entry
 * @param {Section} section
 */
export function truncatedNote(entry, section) {
  const { name } = splitPath(entry.path);
  const lines = (entry.additions ?? 0) + (entry.deletions ?? 0);
  const where = section !== "uncommitted" ? "in these commits" : "since the last commit";
  const size = lines > 0 ? `${name} changed by ${lines.toLocaleString("en-US")} lines ${where}.` : `${name} has more changes than fit here.`;
  return `${size} The rest is cut at a line end. To read all of it, use git diff in the branch folder.`;
}

// ---- commit scope of an external checkout -----------------------------------------------------

/**
 * Whether a changed path lies inside an artisign project folder. A project at the top of the worktree (`.`) covers everything.
 * @param {string} path
 * @param {string[]} dirs the `dir` of every project of the worktree, relative to it
 */
export function insideProjects(path, dirs) {
  return dirs.some((dir) => dir === "." || path === dir || path.startsWith(`${dir.replace(/\/+$/, "")}/`));
}

/**
 * The uncommitted entries split the way an external checkout commits them: what artisign takes, and what stays.
 * @param {DiffEntry[]} entries
 * @param {string[]} dirs
 */
export function splitForCommit(entries, dirs) {
  const included = [];
  const outside = [];
  for (const entry of entries) (insideProjects(entry.path, dirs) ? included : outside).push(entry);
  return { included, outside };
}

/** "design/" for one project folder, "design/, docs/" for two; a top-level project is the whole checkout. */
export function projectFoldersText(dirs) {
  return dirs.map((dir) => (dir === "." ? "the whole checkout" : `${dir.replace(/\/+$/, "")}/`)).join(", ");
}
