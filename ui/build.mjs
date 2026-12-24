import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import autoprefixer from "autoprefixer";
import { build } from "esbuild";
import postcss from "postcss";
import tailwindcss from "tailwindcss";
import tailwindConfig from "./tailwind.config.cjs";

const filename = fileURLToPath(import.meta.url);
const root = dirname(filename);
const output = resolve(root, "../assets/dashboard.html");

// React DOM 18 ships a raw HTML prop even when no components use it.
// Disable its reads and branches in the production bundle only. Fail closed on version drift.
const textOnlyReact = {
  name: "text-only-react-dom",
  setup(builder) {
    builder.onLoad({ filter: /react-dom\.production\.min\.js$/ }, ({ path }) => {
      const contents = readFileSync(path, "utf8")
        // Keep React's diagnostic code in the offline panel without the external help link.
        .replace(/for\(var \w+="https:\/\/reactjs\.org\/docs\/error-decoder[^}]+?return"Minified React error #"\+(\w+)\+"; visit "[^}]+/,
          'return"Minified React error #"+$1')
        .replace("children dangerouslySetInnerHTML defaultValue", "children defaultValue")
        .replace(/\b\w+\.dangerouslySetInnerHTML\b/g, "(void 0)")
        .replace(/"dangerouslySetInnerHTML"===\w+/g, "(false)")
        .replace(/"dangerouslySetInnerHTML"!==\w+/g, "(true)");
      return { contents, loader: "js" };
    });
  },
};

const offlineBaseUi = {
  name: "offline-base-ui",
  setup(builder) {
    builder.onLoad({ filter: /[\\/]node_modules[\\/]@base-ui[\\/]utils[\\/]formatErrorMessage\.m?js$/ }, ({ path }) => {
      const source = readFileSync(path, "utf8");
      const formatter = "createFormatErrorMessage('https://base-ui.com/production-error', 'Base UI')";
      if (!source.includes(formatter)) {
        throw new Error("Unexpected Base UI formatErrorMessage: production error URL changed");
      }
      return { contents: source.replace(formatter, 'code => "Base UI error #" + code'), loader: "js" };
    });

    builder.onLoad({ filter: /[\\/]node_modules[\\/]@base-ui[\\/]react[\\/]internals[\\/]PrehydrationScript\.m?js$/ }, ({ path }) => {
      const source = readFileSync(path, "utf8");
      if (!/dangerouslySetInnerHTML:\s*\{\s*__html: script\s*\}/.test(source)) {
        throw new Error("Unexpected Base UI PrehydrationScript: inline script implementation changed");
      }
      // The dashboard mounts with createRoot and never hydrates server-rendered HTML.
      return { contents: "export function PrehydrationScript() { return null; }", loader: "js" };
    });
  },
};

export const dashboardCss = {
  name: "dashboard-css",
  setup(builder) {
    builder.onLoad({ filter: /\.css$/ }, async ({ path }) => {
      const { css } = await postcss([tailwindcss(tailwindConfig), autoprefixer])
        .process(readFileSync(path, "utf8"), { from: path });
      return { contents: css, loader: "css", resolveDir: dirname(path) };
    });
  },
};

export const buildOptions = {
  absWorkingDir: root,
  entryPoints: ["src/main.tsx"],
  outfile: "dashboard.js",
  bundle: true,
  loader: { ".webp": "dataurl" },
  minify: true,
  target: "es2020",
  format: "iife",
  // The bundled SDK creates Zod schemas before App can set its CSP-safe default.
  banner: { js: "globalThis.__zod_globalConfig = { ...globalThis.__zod_globalConfig, jitless: true };" },
  define: { "process.env.NODE_ENV": '"production"' },
  plugins: [textOnlyReact, offlineBaseUi, dashboardCss],
  write: false,
};

export function renderDashboard(outputFiles) {
  // The MCP SDK embeds a documentation example and a fallback base for relative schema IDs.
  // In an opaque iframe the validator only needs a local, hierarchical base.
  const script = outputFiles.find(file => file.path.endsWith(".js")).text
    .replaceAll("https://*.example.com", "*.example.com")
    .replaceAll('new URL("https://github.com/cfworker")', 'new URL("app://codex-pair/schema")')
    // Preserve XML namespace and schema identifiers and the IPv6 parser's protocol at runtime.
    // Only these non-resource literals may be serialized with escaped slashes.
    .replace(/https?:\/\/(?=www\.w3\.org\/(?:1999\/xlink|XML\/1998\/namespace|2000\/svg|1998\/Math\/MathML|1999\/xhtml)"|json-schema\.org\/draft[\w./-]+#?"|\[\$\{\w+\}\])/g,
      scheme => scheme.replaceAll("/", "\\/"))
    .replace(/<\/script/gi, "<\\/script");
  const scriptHash = createHash("sha256").update(script).digest("base64");
  const css = outputFiles.find(file => file.path.endsWith(".css")).text.replace(/<\/style/gi, "<\\/style");
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${scriptHash}'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>YuXian &amp; Codex</title>
  <style>${css}</style>
</head>
<body>
  <div id="root"></div>
  <script>${script}</script>
</body>
</html>
`;

  if (/dangerouslySetInnerHTML|localStorage|indexedDB|<script\b[^>]*\bsrc=|<link\b|https?:\/\//i.test(html)
    || /@import\s|url\(\s*['"]?(?:\/\/|https?:)/i.test(css)) {
    throw new Error("Dashboard contains a forbidden API or an external resource");
  }
  return html;
}

if (process.argv[1] && resolve(process.argv[1]) === filename) {
  const check = process.argv.includes("--check");
  const { outputFiles } = await build(buildOptions);
  const html = renderDashboard(outputFiles);
  if (!check) {
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, html);
  }
  console.log(`${check ? "Checked" : "Built"} assets/dashboard.html (${(Buffer.byteLength(html) / 1024).toFixed(1)} KiB)`);
}
