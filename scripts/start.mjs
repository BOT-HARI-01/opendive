// Cross-platform Electron launcher for `npm start` (cmd.exe cannot set inline env vars).
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const MAIN = "dist/src/electron/main.js";

export function launchPlan(platform, env) {
  if (platform === "win32") return { args: [MAIN], env: { ...env } };
  return {
    args: ["--ozone-platform=x11", "--class=Opendive", "--no-sandbox", MAIN],
    env: { ...env, ELECTRON_OZONE_PLATFORM_HINT: "x11" },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const electron = createRequire(import.meta.url)("electron");
  const plan = launchPlan(process.platform, process.env);
  const child = spawn(electron, [...plan.args, ...process.argv.slice(2)], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    env: plan.env,
    stdio: "inherit",
  });
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
  child.on("error", (err) => {
    console.error(`could not start Electron: ${err.message}`);
    process.exit(1);
  });
  child.on("exit", (code) => process.exit(code ?? 1));
}
