import { createRoot } from "react-dom/client";
import { applyDocumentTheme } from "@modelcontextprotocol/ext-apps/app-with-deps";
import { App } from "./App";
import "./styles/tokens.css";
import "./styles/globals.css";
import "./styles/app.css";
import "./styles/workbench.css";

/** 首帧使用系统配色，握手完成后以宿主上下文为准 */
applyDocumentTheme(window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
const root = document.getElementById("root");
if (!root) throw new Error("缺少看板挂载节点");
createRoot(root).render(<App />);
