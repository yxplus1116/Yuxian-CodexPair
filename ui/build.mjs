import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createRequire } from "node:module";

const require = createRequire("/tmp/codex-pair-ui-build/package.json");
const esbuild = require("esbuild");

const pluginRoot = resolve("/Users/gongyuxian/.gemini/config/plugins/codex-pair");
const entryTs = resolve(pluginRoot, "ui/app.ts");
const stylesCss = readFileSync(resolve(pluginRoot, "ui/styles.css"), "utf8");
const outHtml = resolve(pluginRoot, "assets/dashboard.html");

const built = await esbuild.build({
  entryPoints: [entryTs],
  bundle: true,
  minify: true,
  format: "iife",
  target: ["es2020"],
  write: false,
  nodePaths: ["/tmp/codex-pair-ui-build/node_modules"],
});

const jsCode = built.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
const safeCss = stylesCss.replace(/<\/style/gi, "<\\/style");

const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Codex Pair</title>
  <style>${safeCss}</style>
</head>
<body>
  <div id="root"></div>
  <script>${jsCode}</script>
</body>
</html>
`;

mkdirSync(dirname(outHtml), { recursive: true });
writeFileSync(outHtml, html, "utf8");
console.log(`Built ${outHtml} (${(Buffer.byteLength(html, "utf8") / 1024).toFixed(1)} KiB)`);
