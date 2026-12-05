import { useEffect, useRef, useState } from "react";
import DOMPurify from "dompurify";
import { loadDoc } from "../lib/docs";
import { fileUrl, isExternal, resolvePath } from "../lib/ipc";

type MarkdownIt = { render(src: string): string };
let mdPromise: Promise<MarkdownIt> | null = null;

/** markdown-it is only downloaded/parsed the first time someone uses reading view. */
function getMd() {
  mdPromise ??= import("markdown-it").then((m) => {
    const MD = (m as unknown as { default: new (o: object) => MarkdownIt }).default;
    return new MD({ html: true, linkify: true, typographer: true });
  });
  return mdPromise;
}

function postProcess(html: string, docPath: string) {
  const clean = DOMPurify.sanitize(html, { ADD_ATTR: ["target"] });
  const tpl = document.createElement("template");
  tpl.innerHTML = clean;
  tpl.content.querySelectorAll("img").forEach((img) => {
    const src = img.getAttribute("src") || "";
    if (src && !isExternal(src)) img.src = fileUrl(resolvePath(docPath, src));
    img.loading = "lazy";
  });
  // GitHub-style task lists
  tpl.content.querySelectorAll("li").forEach((li) => {
    const first = li.firstChild;
    const target = first?.nodeName === "P" ? first.firstChild : first;
    if (target?.nodeType === 3) {
      const m = /^\[( |x|X)\]\s/.exec(target.textContent || "");
      if (m) {
        target.textContent = (target.textContent || "").slice(m[0].length);
        const box = document.createElement("input");
        box.type = "checkbox";
        box.disabled = true;
        box.checked = m[1] !== " ";
        target.parentNode!.insertBefore(box, target);
        li.parentElement?.classList.add("contains-task-list");
      }
    }
  });
  return tpl.innerHTML;
}

export default function ReadingView({ path }: { path: string }) {
  const [html, setHtml] = useState("");
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    Promise.all([getMd(), loadDoc(path)]).then(([md, text]) => {
      if (live) setHtml(postProcess(md.render(text), path));
    });
    return () => { live = false; };
  }, [path]);

  const onClick = (e: React.MouseEvent) => {
    const a = (e.target as HTMLElement).closest("a");
    if (!a) return;
    e.preventDefault();
    window.dispatchEvent(new CustomEvent("lumora:open-link", { detail: { href: a.getAttribute("href"), from: path } }));
  };

  return (
    <div className="reading" ref={ref} onClick={onClick}>
      <article className="prose" dangerouslySetInnerHTML={{ __html: html }} />
    </div>
  );
}
