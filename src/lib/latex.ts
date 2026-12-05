/**
 * LaTeX -> standalone SVG via MathJax (same approach as Obsidian's Excalidraw plugin).
 * MathJax is ~1.5 MB, so it is imported only the first time a formula is rendered.
 */
type Convert = (tex: string, display: boolean) => string;
let conv: Promise<Convert> | null = null;

function load(): Promise<Convert> {
  conv ??= (async () => {
    const [{ mathjax }, { TeX }, { SVG }, { liteAdaptor }, { RegisterHTMLHandler }, { AllPackages }] = await Promise.all([
      import("mathjax-full/js/mathjax.js"),
      import("mathjax-full/js/input/tex.js"),
      import("mathjax-full/js/output/svg.js"),
      import("mathjax-full/js/adaptors/liteAdaptor.js"),
      import("mathjax-full/js/handlers/html.js"),
      import("mathjax-full/js/input/tex/AllPackages.js"),
    ]);
    const adaptor = liteAdaptor();
    RegisterHTMLHandler(adaptor);
    const doc = mathjax.document("", {
      InputJax: new TeX({ packages: AllPackages.filter((p: string) => p !== "bussproofs") }),
      OutputJax: new SVG({ fontCache: "none" }),
    });
    return (tex: string, display: boolean) => adaptor.innerHTML(doc.convert(tex, { display }) as never);
  })();
  return conv;
}

export interface RenderedTex { svg: string; dataURL: string; width: number; height: number }

const EX = 9; // px per ex at Excalidraw's default ~20px font

export async function texToSvg(tex: string, color: string, display = true): Promise<RenderedTex> {
  const convert = await load();
  let svg = convert(tex, display);
  if (/data-mjx-error|merror/.test(svg)) {
    const msg = svg.match(/data-mjx-error="([^"]+)"/)?.[1] ?? "invalid LaTeX";
    throw new Error(msg);
  }
  const num = (attr: string) => parseFloat(svg.match(new RegExp(`${attr}="([\\d.]+)ex"`))?.[1] ?? "1");
  const width = Math.max(4, num("width") * EX);
  const height = Math.max(4, num("height") * EX);
  svg = svg
    .replace(/width="[\d.]+ex"/, `width="${width}"`)
    .replace(/height="[\d.]+ex"/, `height="${height}"`)
    .replace(/currentColor/g, color)
    .replace(/style="[^"]*"/, "");
  const dataURL = "data:image/svg+xml;base64," + btoa(unescape(encodeURIComponent(svg)));
  return { svg, dataURL, width, height };
}
