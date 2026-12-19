import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = dirname(fileURLToPath(import.meta.url));
const output = resolve(root, "../assets/dashboard.html");

// React DOM 18 ships a raw HTML prop even when no components use it.
// Disable its reads and branches in the production bundle only. Fail closed on version drift.
const textOnlyReact = {
  name: "text-only-react-dom",
  setup(builder) {
    builder.onLoad({ filter: /react-dom\.production\.min\.js$/ }, ({ path }) => {
      const contents = readFileSync(path, "utf8")
        .replace("children dangerouslySetInnerHTML defaultValue", "children defaultValue")
        .replace(/\b\w+\.dangerouslySetInnerHTML\b/g, "(void 0)")
        .replace(/"dangerouslySetInnerHTML"===\w+/g, "(false)")
        .replace(/"dangerouslySetInnerHTML"!==\w+/g, "(true)");
      return { contents, loader: "js" };
    });
  },
};

const { outputFiles } = await build({
  absWorkingDir: root,
  entryPoints: ["src/main.tsx"],
  outfile: "dashboard.js",
  bundle: true,
  minify: true,
  target: "es2020",
  format: "iife",
  // The bundled SDK creates Zod schemas before App can set its CSP-safe default.
  banner: { js: "globalThis.__zod_globalConfig = { ...globalThis.__zod_globalConfig, jitless: true };" },
  define: { "process.env.NODE_ENV": '"production"' },
  plugins: [textOnlyReact],
  write: false,
});

const script = outputFiles.find(file => file.path.endsWith(".js")).text.replace(/<\/script/gi, "<\\/script");
const css = outputFiles.find(file => file.path.endsWith(".css")).text.replace(/<\/style/gi, "<\\/style");
const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Codex Pair</title>
  <style>${css}</style>
</head>
<body>
  <div id="root"></div>
  <script>${script}</script>
</body>
</html>
`;

if (/dangerouslySetInnerHTML|localStorage|indexedDB|<script\b[^>]*\bsrc=|<link\b|fonts\.googleapis\.com/i.test(html)
  || /@import\s|url\(\s*['"]?https?:/i.test(css)) {
  throw new Error("Dashboard contains a forbidden API or an external resource");
}
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, html);
console.log(`Built assets/dashboard.html (${(Buffer.byteLength(html) / 1024).toFixed(1)} KiB)`);
