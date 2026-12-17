/** Folder name of a branch's worktree: every UTF-8 byte outside `[A-Za-z0-9._-]` becomes `%XX` (uppercase hex). */
export function encodeBranch(branch: string): string {
  let out = "";
  for (const byte of Buffer.from(branch, "utf-8")) {
    const char = String.fromCharCode(byte);
    out += byte < 0x80 && /[A-Za-z0-9._-]/.test(char) ? char : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
}

/** The inverse of `encodeBranch`. */
export function decodeBranch(folder: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < folder.length; i++) {
    if (folder[i] === "%") {
      bytes.push(parseInt(folder.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(folder.charCodeAt(i));
    }
  }
  return Buffer.from(bytes).toString("utf-8");
}
