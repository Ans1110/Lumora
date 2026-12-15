import { ipc, basename, dirname } from "./ipc";
import { renameDoc } from "./docs";
import { useStore, refreshGitStatus } from "../store";

/** Drop paths already covered by a selected ancestor (moving a folder moves its children). */
export function topLevel(paths: string[]): string[] {
  const sorted = [...new Set(paths)].sort();
  const out: string[] = [];
  for (const p of sorted) if (!out.some((a) => p.startsWith(a + "/"))) out.push(p);
  return out;
}

const split = (name: string, isDir: boolean) => {
  const i = name.lastIndexOf(".");
  return !isDir && i > 0 ? [name.slice(0, i), name.slice(i)] : [name, ""];
};

/** Finder-style free name in `dir`: "a.md" -> "a copy.md" -> "a copy 2.md". */
export async function freeName(dir: string, name: string, isDir: boolean, suffix = " copy") {
  if (!(await ipc.exists(`${dir}/${name}`))) return `${dir}/${name}`;
  const [stem, ext] = split(name, isDir);
  for (let i = 1; i < 1000; i++) {
    const p = `${dir}/${stem}${suffix}${i > 1 ? " " + i : ""}${ext}`;
    if (!(await ipc.exists(p))) return p;
  }
  throw new Error(`no free name for ${name}`);
}

async function refreshAfter(dirs: Iterable<string>) {
  const st = useStore.getState();
  await Promise.all([...new Set(dirs)].map((d) => st.refreshDir(d)));
  refreshGitStatus();
}

const isDirPath = async (p: string) => (await ipc.pathKind(p)) === "dir";

/** Copy into `dir`; name clashes get a " copy" suffix. Returns the new paths. */
export async function copyInto(paths: string[], dir: string): Promise<string[]> {
  const out: string[] = [];
  const errs: string[] = [];
  for (const p of topLevel(paths)) {
    try {
      if (dir === p || dir.startsWith(p + "/")) throw new Error("cannot copy a folder into itself");
      const to = await freeName(dir, basename(p), await isDirPath(p));
      await ipc.copy(p, to);
      out.push(to);
    } catch (e) {
      errs.push(`${basename(p)}: ${e instanceof Error ? e.message : e}`);
    }
  }
  await refreshAfter([dir]);
  if (errs.length) useStore.getState().notify(errs.join("\n"));
  return out;
}

/** Move into `dir`, keeping open tabs and unsaved buffers attached. Returns the new paths. */
export async function moveInto(paths: string[], dir: string): Promise<string[]> {
  const out: string[] = [];
  const errs: string[] = [];
  const touched = [dir];
  const st = useStore.getState();
  for (const p of topLevel(paths)) {
    if (dirname(p) === dir) continue; // already there
    try {
      if (dir === p || dir.startsWith(p + "/")) throw new Error("cannot move a folder into itself");
      const to = `${dir}/${basename(p)}`;
      if (await ipc.exists(to)) throw new Error(`“${basename(p)}” already exists there`);
      await ipc.rename(p, to);
      for (const t of st.tabs) if (t.path === p || t.path.startsWith(p + "/")) renameDoc(t.path, to + t.path.slice(p.length));
      useStore.getState().renamed(p, to);
      touched.push(dirname(p));
      out.push(to);
    } catch (e) {
      errs.push(`${basename(p)}: ${e instanceof Error ? e.message : e}`);
    }
  }
  await refreshAfter(touched);
  if (errs.length) useStore.getState().notify(errs.join("\n"));
  return out;
}

/** Duplicate next to the original ("a copy.md"). */
export async function duplicate(paths: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const p of topLevel(paths)) out.push(...(await copyInto([p], dirname(p))));
  return out;
}

export async function trashMany(paths: string[]) {
  const errs: string[] = [];
  const touched: string[] = [];
  for (const p of topLevel(paths)) {
    try {
      await ipc.trash(p);
      const st = useStore.getState();
      for (const t of st.tabs) if (t.path === p || t.path.startsWith(p + "/")) st.closeTab(t.path);
      touched.push(dirname(p));
    } catch (e) {
      errs.push(`${basename(p)}: ${e instanceof Error ? e.message : e}`);
    }
  }
  await refreshAfter(touched);
  if (errs.length) useStore.getState().notify(errs.join("\n"));
}
