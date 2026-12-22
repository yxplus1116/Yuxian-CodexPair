import { createHash } from "node:crypto";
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
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${scriptHash}'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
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
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, html);
console.log(`Built assets/dashboard.html (${(Buffer.byteLength(html) / 1024).toFixed(1)} KiB)`);
