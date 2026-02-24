import { app, BrowserWindow, ipcMain } from "electron";
import { spawn } from "node:child_process";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import net from "node:net";
import http from "node:http";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const desktopRoot = path.resolve(__dirname, "..");
const projectRoot = path.resolve(desktopRoot, "..");
const rendererUrl = process.env.NANOBOT_DESKTOP_URL || "";
const isDev = Boolean(rendererUrl);
const workRoot = path.join(os.homedir(), ".nanobot-mvp");
const reposRoot = path.join(workRoot, "repos");
const sandboxesRoot = path.join(workRoot, "sandboxes");

let mainWindow = null;
let devServerProc = null;
let currentRepoPath = "";
let currentSandbox = null;

function readJsonSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf-8"));
  } catch {
    return null;
  }
}

function detectFramework(projectPath) {
  const pkgPath = path.join(projectPath, "package.json");
  const pkg = readJsonSafe(pkgPath);
  const has = (name) => Boolean(pkg?.dependencies?.[name] || pkg?.devDependencies?.[name]);
  if (has("next")) return "next";
  if (has("astro")) return "astro";
  if (has("vite")) return "vite";
  return "generic";
}

function detectProjectSettings(projectPath) {
  const pkgPath = path.join(projectPath, "package.json");
  const pkg = readJsonSafe(pkgPath);

  const framework = detectFramework(projectPath);
  const scripts = pkg?.scripts || {};

  const pmField = pkg?.packageManager || "";
  let pm = "npm";
  if (pmField.startsWith("pnpm")) pm = "pnpm";
  else if (pmField.startsWith("yarn")) pm = "yarn";
  else if (fs.existsSync(path.join(projectPath, "pnpm-lock.yaml"))) pm = "pnpm";
  else if (fs.existsSync(path.join(projectPath, "yarn.lock"))) pm = "yarn";
  else if (fs.existsSync(path.join(projectPath, "package-lock.json"))) pm = "npm";

  let port = "5173";
  if (framework === "next") port = "3000";
  else if (framework === "astro") port = "4321";
  else if (framework === "vite") port = "5173";

  const devScript = scripts.dev ? "dev" : scripts.start ? "start" : "";
  const devCmd = devScript ? `${pm} ${devScript}` : `${pm} dev`;

  const installCmd = `${pm} install`;

  return { installCmd, devCmd, port, packageManager: pm, framework };
}

function hasUnsafeShellChars(cmd) {
  return /[;&|><`$]/.test(cmd);
}

function isAllowedInstallCmd(cmd) {
  if (!cmd || hasUnsafeShellChars(cmd)) return false;
  return /^(pnpm|yarn)\s+install(\s+[-\w./:=@]+)*$/.test(cmd) || /^npm\s+(install|i)(\s+[-\w./:=@]+)*$/.test(cmd);
}

function isAllowedDevCmd(cmd) {
  if (!cmd || hasUnsafeShellChars(cmd)) return false;
  return (
    /^(pnpm|yarn)\s+(dev|start)(\s+[-\w./:=@]+)*$/.test(cmd) ||
    /^npm\s+run\s+(dev|start)(\s+[-\w./:=@]+)*$/.test(cmd)
  );
}

function extractFirstJsonObject(text) {
  const input = String(text || "").trim();
  if (!input) return null;
  try {
    return JSON.parse(input);
  } catch {
    // Keep scanning.
  }

  const block = input.match(/```json\s*([\s\S]*?)```/i);
  if (block?.[1]) {
    try {
      return JSON.parse(block[1].trim());
    } catch {
      // Keep scanning.
    }
  }

  const start = input.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < input.length; i += 1) {
    const ch = input[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === "\"") {
        inString = false;
      }
      continue;
    }
    if (ch === "\"") {
      inString = true;
      continue;
    }
    if (ch === "{") depth += 1;
    if (ch === "}") depth -= 1;
    if (depth === 0) {
      const candidate = input.slice(start, i + 1);
      try {
        return JSON.parse(candidate);
      } catch {
        return null;
      }
    }
  }
  return null;
}

function normalizePlanCandidate(candidate, fallback) {
  const installCmd = isAllowedInstallCmd(candidate?.installCmd) ? String(candidate.installCmd).trim() : fallback.installCmd;
  const devCmd = isAllowedDevCmd(candidate?.devCmd) ? String(candidate.devCmd).trim() : fallback.devCmd;
  return { installCmd, devCmd };
}

function resolveNanobotBin() {
  const localBin = path.join(projectRoot, ".venv", "bin", "nanobot");
  if (fs.existsSync(localBin)) return localBin;
  return "nanobot";
}

async function decideProjectStart(projectPath) {
  const fallback = detectProjectSettings(projectPath);
  const prompt = [
    "You are a project start planner.",
    `Analyze project at path: ${projectPath}`,
    "Output strict JSON only (no markdown, no explanation):",
    "{\"installCmd\":\"...\",\"devCmd\":\"...\"}",
    "Rules:",
    "- installCmd must use npm/pnpm/yarn install only",
    "- devCmd must use npm run dev/start OR pnpm/yarn dev/start"
  ].join("\n");

  try {
    const nanobotBin = resolveNanobotBin();
    const { stdout, stderr } = await runCmd(nanobotBin, ["agent", "-m", prompt], {
      cwd: projectPath,
      timeoutMs: 45000
    });
    const parsed = extractFirstJsonObject(stdout) || extractFirstJsonObject(`${stdout}\n${stderr}`);
    if (!parsed) {
      return { ...normalizePlanCandidate({}, fallback), preferredPort: fallback.port, source: "fallback", reason: "nanobot output is not valid JSON" };
    }
    return { ...normalizePlanCandidate(parsed, fallback), preferredPort: fallback.port, source: "nanobot" };
  } catch (err) {
    return { ...normalizePlanCandidate({}, fallback), preferredPort: fallback.port, source: "fallback", reason: err?.message || "nanobot planner failed" };
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function checkPortAvailable(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.once("listening", () => {
      server.close(() => resolve(true));
    });
    server.listen(port, "127.0.0.1");
  });
}

function buildPortCandidates(preferredPort, maxAttempts = 20) {
  const base = Number.parseInt(preferredPort, 10) || 5173;
  return Array.from({ length: maxAttempts }, (_, i) => String(base + i));
}

function hasPortConflictHint(text) {
  const t = String(text || "").toLowerCase();
  return t.includes("eaddrinuse") || t.includes("already in use") || t.includes("address already in use");
}

function checkHttpReady(port) {
  return new Promise((resolve) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port: Number.parseInt(port, 10),
        method: "GET",
        path: "/",
        timeout: 1200
      },
      () => resolve(true)
    );
    req.on("timeout", () => {
      req.destroy();
      resolve(false);
    });
    req.on("error", () => resolve(false));
    req.end();
  });
}

async function waitUntilReady(port, child, timeoutMs = 60000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (child.exitCode !== null) return false;
    // eslint-disable-next-line no-await-in-loop
    if (await checkHttpReady(port)) return true;
    // eslint-disable-next-line no-await-in-loop
    await sleep(800);
  }
  return false;
}

function injectPortIntoDevCmd(devCmd, framework, port) {
  let cmd = String(devCmd || "").trim();
  if (!cmd) return cmd;

  // Next.js reads PORT from env reliably; CLI injection via pnpm/npm can break parsing.
  if (framework === "next") {
    return cmd;
  }

  const hasPortArg = /(^|\s)(--port|-p)(\s+|=)\d+/.test(cmd);
  if (!hasPortArg) {
    if (cmd.startsWith("npm run ")) cmd += ` -- --port ${port}`;
    else if (cmd.startsWith("pnpm ")) cmd += ` -- --port ${port}`;
    else if (cmd.startsWith("yarn ")) cmd += ` --port ${port}`;
    else cmd += ` --port ${port}`;
  }

  if (framework === "vite" && !/(^|\s)(--host|-H)(\s+|=)/.test(cmd)) {
    if (cmd.startsWith("npm run ") || cmd.startsWith("pnpm ")) cmd += " --host 127.0.0.1";
    else cmd += " --host 127.0.0.1";
  }

  return cmd;
}

function ensureDirs() {
  fs.mkdirSync(reposRoot, { recursive: true });
  fs.mkdirSync(sandboxesRoot, { recursive: true });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true
    }
  });

  if (isDev) {
    mainWindow.loadURL(rendererUrl);
  } else {
    mainWindow.loadFile(path.join(process.cwd(), "dist/index.html"));
  }
}

function runCmd(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const { timeoutMs, ...spawnOpts } = opts;
    const child = spawn(cmd, args, { ...spawnOpts });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          child.kill("SIGTERM");
        }, timeoutMs)
      : null;

    child.stdout?.on("data", (chunk) => {
      const text = chunk.toString();
      stdout += text;
      process.stdout.write(text);
      mainWindow?.webContents.send("dev-server-log", text);
    });

    child.stderr?.on("data", (chunk) => {
      const text = chunk.toString();
      stderr += text;
      process.stderr.write(text);
      mainWindow?.webContents.send("dev-server-log", text);
    });

    child.on("error", reject);
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      if (timedOut) {
        reject(new Error(`Command timed out after ${timeoutMs}ms: ${cmd} ${args.join(" ")}`));
        return;
      }
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        reject(new Error(`Command failed: ${cmd} ${args.join(" ")} (code ${code})\n${stderr}`));
      }
    });
  });
}

ipcMain.handle("clone-repo", async (_evt, { repoUrl }) => {
  if (!repoUrl) throw new Error("repoUrl is required");
  ensureDirs();

  const name = repoUrl.split("/").pop()?.replace(/\.git$/i, "") || `repo-${Date.now()}`;
  const dest = path.join(reposRoot, `${name}-${Date.now()}`);
  const cloneEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GIT_ASKPASS: "echo",
    SSH_ASKPASS: "echo"
  };
  if (repoUrl.startsWith("git@")) {
    cloneEnv.GIT_SSH_COMMAND =
      "ssh -o BatchMode=yes -o ConnectTimeout=10 -o StrictHostKeyChecking=accept-new";
  }

  await runCmd("git", ["clone", "--progress", repoUrl, dest], {
    cwd: reposRoot,
    env: cloneEnv,
    timeoutMs: 90000
  });
  currentRepoPath = dest;
  return { repoPath: dest };
});

ipcMain.handle("detect-project", async (_evt, { repoPath }) => {
  if (!repoPath) throw new Error("repoPath is required");
  return detectProjectSettings(repoPath);
});

ipcMain.handle("decide-project-start", async (_evt, { repoPath }) => {
  if (!repoPath) throw new Error("repoPath is required");
  return decideProjectStart(repoPath);
});

ipcMain.handle("start-dev-server", async (_evt, { repoPath, installCmd, devCmd }) => {
  if (!repoPath) throw new Error("repoPath is required");
  const detected = detectProjectSettings(repoPath);
  const safeInstallCmd = isAllowedInstallCmd(installCmd) ? installCmd : detected.installCmd;
  const safeDevCmd = isAllowedDevCmd(devCmd) ? devCmd : detected.devCmd;

  if (devServerProc) {
    devServerProc.kill();
    devServerProc = null;
  }

  if (safeInstallCmd) {
    await runCmd("/bin/sh", ["-lc", safeInstallCmd], { cwd: repoPath });
  }
  const candidates = buildPortCandidates(detected.port, 20);
  let lastError = "";

  for (const candidatePort of candidates) {
    // eslint-disable-next-line no-await-in-loop
    const free = await checkPortAvailable(candidatePort);
    if (!free) {
      const msg = `[port-skip] ${candidatePort} already occupied\n`;
      process.stdout.write(msg);
      mainWindow?.webContents.send("dev-server-log", msg);
      continue;
    }

    const finalDevCmd = injectPortIntoDevCmd(safeDevCmd, detected.framework, candidatePort);
    if (!isAllowedDevCmd(finalDevCmd)) {
      throw new Error(`Generated dev command is not allowed: ${finalDevCmd}`);
    }

    const startMsg = `[port-try] start on ${candidatePort} with: ${finalDevCmd}\n`;
    process.stdout.write(startMsg);
    mainWindow?.webContents.send("dev-server-log", startMsg);

    const child = spawn("/bin/sh", ["-lc", finalDevCmd], {
      cwd: repoPath,
      env: {
        ...process.env,
        PORT: candidatePort,
        HOST: "127.0.0.1",
        HOSTNAME: "127.0.0.1"
      }
    });

    let output = "";
    child.stdout?.on("data", (chunk) => {
      const text = chunk.toString();
      output += text;
      process.stdout.write(text);
      mainWindow?.webContents.send("dev-server-log", text);
    });
    child.stderr?.on("data", (chunk) => {
      const text = chunk.toString();
      output += text;
      process.stderr.write(text);
      mainWindow?.webContents.send("dev-server-log", text);
    });

    // eslint-disable-next-line no-await-in-loop
    const ready = await waitUntilReady(candidatePort, child, 90000);
    if (ready) {
      devServerProc = child;
      return { ok: true, port: candidatePort, installCmd: safeInstallCmd, devCmd: finalDevCmd };
    }

    if (child.exitCode === null) {
      child.kill("SIGTERM");
      // eslint-disable-next-line no-await-in-loop
      await sleep(300);
    }

    if (hasPortConflictHint(output)) {
      const msg = `[port-retry] conflict on ${candidatePort}, trying next\n`;
      process.stdout.write(msg);
      mainWindow?.webContents.send("dev-server-log", msg);
      continue;
    }

    lastError = output.trim().slice(-1200);
    break;
  }

  const details = lastError ? `\n${lastError}` : "";
  throw new Error(`Dev server failed after trying multiple ports${details}`);
});

ipcMain.handle("stop-dev-server", async () => {
  if (devServerProc) {
    devServerProc.kill();
    devServerProc = null;
  }
  return { ok: true };
});

ipcMain.handle("create-sandbox", async (_evt, { repoPath }) => {
  if (!repoPath) throw new Error("repoPath is required");
  ensureDirs();

  const id = Date.now().toString();
  const branch = `sandbox/${id}`;
  const sandboxPath = path.join(sandboxesRoot, `sandbox-${id}`);

  await runCmd("git", ["-C", repoPath, "worktree", "add", sandboxPath, "-b", branch]);

  currentSandbox = { sandboxPath, branch, repoPath };
  return currentSandbox;
});

ipcMain.handle("apply-sandbox", async () => {
  if (!currentSandbox) throw new Error("no active sandbox");
  const { repoPath, branch, sandboxPath } = currentSandbox;

  await runCmd("git", ["-C", repoPath, "merge", "--no-ff", branch]);
  await runCmd("git", ["-C", repoPath, "worktree", "remove", "--force", sandboxPath]);
  await runCmd("git", ["-C", repoPath, "branch", "-D", branch]);

  currentSandbox = null;
  return { ok: true };
});

ipcMain.handle("discard-sandbox", async () => {
  if (!currentSandbox) throw new Error("no active sandbox");
  const { repoPath, branch, sandboxPath } = currentSandbox;

  await runCmd("git", ["-C", repoPath, "worktree", "remove", "--force", sandboxPath]);
  await runCmd("git", ["-C", repoPath, "branch", "-D", branch]);

  currentSandbox = null;
  return { ok: true };
});

ipcMain.handle("get-state", async () => {
  return {
    repoPath: currentRepoPath,
    sandbox: currentSandbox
  };
});

app.whenReady().then(() => {
  ensureDirs();
  createWindow();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
