// Dev loop: Vite dev server for the panel + esbuild watch for main/preload + Electron (restarts on main changes).
import { spawn } from "node:child_process";
import { context } from "esbuild";
import { createServer } from "vite";

const vite = await createServer({ configFile: "vite.config.ts" });
await vite.listen();
const url = `http://localhost:${vite.config.server.port}/`;

let electron = null;
const restart = () => {
  if (electron) {
    electron.removeAllListeners("exit");
    electron.kill();
  }
  electron = spawn(process.platform === "win32" ? "npx.cmd" : "npx", ["electron", "."], { stdio: "inherit", env: { ...process.env, VITE_DEV_URL: url } });
  electron.on("exit", () => process.exit(0));
};

const common = { bundle: true, platform: "node", target: "node22", sourcemap: true, logLevel: "info" };
const main = await context({ ...common, entryPoints: ["src/main/index.ts"], format: "esm", packages: "external", outfile: "out/main/index.js", plugins: [{ name: "restart", setup: (b) => b.onEnd((r) => !r.errors.length && restart()) }] });
const preload = await context({ ...common, entryPoints: ["src/preload/index.ts"], format: "cjs", external: ["electron"], outfile: "out/preload/index.cjs" });
await preload.rebuild();
await preload.watch();
await main.watch();
