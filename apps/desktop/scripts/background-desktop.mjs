import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeModule from "node:module";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeURL from "node:url";
import { _electron } from "playwright-core";

const __dirname = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
export const desktopDir = NodePath.resolve(__dirname, "..");
const repoRoot = NodePath.resolve(desktopDir, "..", "..");
const webDir = NodePath.join(repoRoot, "apps", "web");
const require = NodeModule.createRequire(import.meta.url);
// oxlint-disable-next-line stego/no-global-process-runtime -- Standalone script has no Effect runtime.
const hostPlatform = NodeOS.platform();

const LOOPBACK_HOST = "127.0.0.1";
const PROXIED_PATH_PREFIXES = ["/api", "/oauth", "/.well-known", "/ws", "/mcp"];
const REQUIRED_DESKTOP_FILES = [
  "dist-electron/main.cjs",
  "dist-electron/preload.cjs",
  "dist-electron/electron/WindowsForegroundFocusWorker.cjs",
  "dist-electron/snapShot/GlobalShiftShortcutWorker.cjs",
  "dist-electron/snapShot/RegionSnapShotWorker.cjs",
  "dist-electron/snapShot/SnapShotAccessibilityWorker.cjs",
  "../server/dist/bin.mjs",
];
// Browsers block these ports before networking (https://fetch.spec.whatwg.org/#port-blocking).
const FETCH_BAD_PORTS = new Set([
  0, 1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102,
  103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465,
  512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993,
  995, 1719, 1720, 1723, 2049, 3659, 4045, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669,
  6697, 10080,
]);

const MIME_TYPES = new Map([
  [".css", "text/css; charset=utf-8"],
  [".gif", "image/gif"],
  [".html", "text/html; charset=utf-8"],
  [".ico", "image/x-icon"],
  [".jpeg", "image/jpeg"],
  [".jpg", "image/jpeg"],
  [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".map", "application/json; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".otf", "font/otf"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
  [".ttf", "font/ttf"],
  [".txt", "text/plain; charset=utf-8"],
  [".wasm", "application/wasm"],
  [".webmanifest", "application/manifest+json"],
  [".webp", "image/webp"],
  [".woff", "font/woff"],
  [".woff2", "font/woff2"],
  [".xml", "application/xml; charset=utf-8"],
  [".zst", "application/zstd"],
]);

function getElectronRelativeExecutable() {
  switch (hostPlatform) {
    case "darwin":
      return "Electron.app/Contents/MacOS/Electron";
    case "win32":
      return "electron.exe";
    default:
      return "electron";
  }
}

export function resolveElectronSourceInfo() {
  const packageJsonPath = require.resolve("electron/package.json");
  const packageDir = NodePath.dirname(packageJsonPath);
  const packageJson = JSON.parse(NodeFS.readFileSync(packageJsonPath, "utf8"));
  const distDir = NodePath.join(packageDir, "dist");
  const relativeExecutable = getElectronRelativeExecutable();
  const executablePath = NodePath.join(distDir, relativeExecutable);
  if (!NodeFS.existsSync(executablePath)) {
    throw new Error(
      `Electron runtime binary is missing at ${executablePath}. Run "vp run --filter @stego-dev/desktop ensure:electron" first.`,
    );
  }
  return {
    version: packageJson.version,
    packageDir,
    distDir,
    relativeExecutable,
    executablePath,
  };
}

export async function verifyDesktopBuildArtifacts(baseDir = desktopDir) {
  const missing = [];
  for (const relativePath of REQUIRED_DESKTOP_FILES) {
    const absolutePath = NodePath.resolve(baseDir, relativePath);
    try {
      await NodeFSP.access(absolutePath, NodeFS.constants.R_OK);
    } catch {
      missing.push(absolutePath);
    }
  }
  if (missing.length > 0) {
    throw new Error(
      `Required desktop build artifacts are missing:\n${missing.map((p) => `- ${p}`).join("\n")}`,
    );
  }
}

export function resolveWebDistDir() {
  const candidates = [
    NodePath.join(webDir, "dist"),
    NodePath.join(repoRoot, "apps", "server", "dist", "client"),
  ];
  for (const candidate of candidates) {
    if (NodeFS.existsSync(NodePath.join(candidate, "index.html"))) {
      return candidate;
    }
  }
  throw new Error(
    `Built web client assets (index.html) not found in:\n${candidates.map((c) => `- ${c}`).join("\n")}`,
  );
}

export async function createIsolatedDirectories(root) {
  const dir = root
    ? NodePath.resolve(root)
    : await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "stego-e2e-"));
  const dirs = {
    root: dir,
    home: NodePath.join(dir, "home"),
    profile: NodePath.join(dir, "profile"),
    runtime: NodePath.join(dir, "runtime"),
    artifacts: NodePath.join(dir, "artifacts"),
  };
  await Promise.all([
    NodeFSP.mkdir(dirs.home, { recursive: true }),
    NodeFSP.mkdir(dirs.profile, { recursive: true }),
    NodeFSP.mkdir(dirs.runtime, { recursive: true }),
    NodeFSP.mkdir(dirs.artifacts, { recursive: true }),
  ]);
  return dirs;
}

export async function findFreePort(host = LOOPBACK_HOST, exclude = new Set()) {
  for (let attempt = 0; attempt < 25; attempt += 1) {
    const port = await new Promise((resolvePort, rejectPort) => {
      const server = NodeNet.createServer();
      server.unref();
      server.once("error", rejectPort);
      server.listen(0, host, () => {
        const address = server.address();
        const selected = typeof address === "object" && address !== null ? address.port : 0;
        server.close((closeError) => {
          if (closeError) rejectPort(closeError);
          else resolvePort(selected);
        });
      });
    });
    if (port > 0 && !FETCH_BAD_PORTS.has(port) && !exclude.has(port)) {
      return port;
    }
  }
  throw new Error(`Failed to allocate a free TCP port on ${host}.`);
}

export function isPortListening(port, host = LOOPBACK_HOST, timeoutMs = 400) {
  return new Promise((resolveListening) => {
    const socket = NodeNet.createConnection({ host, port });
    let settled = false;
    const finish = (listening) => {
      if (settled) return;
      settled = true;
      socket.removeAllListeners();
      socket.destroy();
      resolveListening(listening);
    };
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
    socket.setTimeout(timeoutMs);
  });
}

export async function waitForPortRelease(
  port,
  { host = LOOPBACK_HOST, timeoutMs = 10_000, intervalMs = 150 } = {},
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!(await isPortListening(port, host))) {
      return true;
    }
    await NodeTimersPromises.setTimeout(intervalMs);
  }
  return !(await isPortListening(port, host));
}

export async function verifyPortsReleased(ports, options) {
  const results = await Promise.all(
    ports.map(async (port) => ({
      port,
      released: await waitForPortRelease(port, options),
    })),
  );
  return results;
}

export async function prepareIsolatedElectronRuntime({
  runtimeDir,
  copyRuntime = hostPlatform === "win32",
}) {
  const source = resolveElectronSourceInfo();
  if (!copyRuntime) {
    return { executablePath: source.executablePath, copied: false, version: source.version };
  }

  const targetExecutable = NodePath.join(runtimeDir, source.relativeExecutable);
  const markerPath = NodePath.join(runtimeDir, ".stego-runtime-marker.json");
  let reuseExisting = false;
  try {
    const [markerRaw, sourceStat, targetStat] = await Promise.all([
      NodeFSP.readFile(markerPath, "utf8"),
      NodeFSP.stat(source.executablePath),
      NodeFSP.stat(targetExecutable),
    ]);
    const marker = JSON.parse(markerRaw);
    reuseExisting =
      marker.version === source.version &&
      marker.sourceExecutable === source.executablePath &&
      marker.size === sourceStat.size &&
      targetStat.size === sourceStat.size;
  } catch {
    reuseExisting = false;
  }

  if (!reuseExisting) {
    await NodeFSP.rm(runtimeDir, { recursive: true, force: true });
    await NodeFSP.mkdir(runtimeDir, { recursive: true });
    await NodeFSP.cp(source.distDir, runtimeDir, {
      recursive: true,
      force: true,
      verbatimSymlinks: true,
    });
    const sourceStat = await NodeFSP.stat(source.executablePath);
    await NodeFSP.writeFile(
      markerPath,
      JSON.stringify(
        {
          version: source.version,
          sourceExecutable: source.executablePath,
          size: sourceStat.size,
        },
        null,
        2,
      ),
    );
  }

  if (hostPlatform !== "win32") {
    await NodeFSP.chmod(targetExecutable, 0o755);
  }
  return { executablePath: targetExecutable, copied: !reuseExisting, version: source.version };
}

function isProxiedPath(pathname) {
  return PROXIED_PATH_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

function safeResolveStaticFile(distDir, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes("\0")) return null;
  const relative = decoded.replace(/^\/+/, "");
  const resolved = NodePath.resolve(distDir, relative);
  const normalizedRoot = NodePath.resolve(distDir);
  if (resolved !== normalizedRoot && !resolved.startsWith(`${normalizedRoot}${NodePath.sep}`)) {
    return null;
  }
  return resolved;
}

function proxyHttpRequest(req, res, backendPort) {
  const proxyReq = NodeHttp.request(
    {
      hostname: LOOPBACK_HOST,
      port: backendPort,
      path: req.url,
      method: req.method,
      headers: req.headers,
    },
    (proxyRes) => {
      res.writeHead(proxyRes.statusCode ?? 502, proxyRes.headers);
      proxyRes.pipe(res);
    },
  );
  proxyReq.once("error", () => {
    if (!res.headersSent) {
      res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
    }
    res.end("Backend unavailable");
  });
  req.pipe(proxyReq);
}

function proxyUpgradeRequest(req, clientSocket, head, backendPort) {
  const upstreamSocket = NodeNet.connect(backendPort, LOOPBACK_HOST, () => {
    const headerLines = [`${req.method ?? "GET"} ${req.url ?? "/"} HTTP/${req.httpVersion}`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      headerLines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
    }
    upstreamSocket.write(`${headerLines.join("\r\n")}\r\n\r\n`);
    if (head && head.length > 0) upstreamSocket.write(head);
    upstreamSocket.pipe(clientSocket);
    clientSocket.pipe(upstreamSocket);
  });
  const teardown = () => {
    upstreamSocket.destroy();
    clientSocket.destroy();
  };
  upstreamSocket.once("error", teardown);
  clientSocket.once("error", teardown);
}

async function startStaticPreviewServer({ distDir, webPort, backendPort }) {
  const indexHtmlPath = NodePath.join(distDir, "index.html");
  const server = NodeHttp.createServer(async (req, res) => {
    try {
      const requestUrl = new URL(req.url ?? "/", `http://${LOOPBACK_HOST}:${webPort}`);
      if (isProxiedPath(requestUrl.pathname)) {
        proxyHttpRequest(req, res, backendPort);
        return;
      }

      const candidate = safeResolveStaticFile(distDir, requestUrl.pathname);
      if (!candidate) {
        res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
        res.end("Bad request");
        return;
      }

      let filePath = candidate;
      let stat = await NodeFSP.stat(filePath).catch(() => null);
      if (stat?.isDirectory()) {
        filePath = NodePath.join(filePath, "index.html");
        stat = await NodeFSP.stat(filePath).catch(() => null);
      }
      if (!stat?.isFile()) {
        if (NodePath.extname(requestUrl.pathname) !== "") {
          res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
          res.end("Not found");
          return;
        }
        filePath = indexHtmlPath;
        stat = await NodeFSP.stat(filePath);
      }

      const ext = NodePath.extname(filePath).toLowerCase();
      res.writeHead(200, {
        "content-type": MIME_TYPES.get(ext) ?? "application/octet-stream",
        "content-length": stat.size,
        "cache-control": ext === ".html" ? "no-cache" : "public, max-age=3600",
      });
      if (req.method === "HEAD") {
        res.end();
        return;
      }
      NodeFS.createReadStream(filePath).pipe(res);
    } catch {
      if (!res.headersSent) {
        res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
      }
      res.end("Internal server error");
    }
  });

  server.on("upgrade", (req, socket, head) => {
    const requestUrl = new URL(req.url ?? "/", `http://${LOOPBACK_HOST}:${webPort}`);
    if (!isProxiedPath(requestUrl.pathname)) {
      socket.destroy();
      return;
    }
    proxyUpgradeRequest(req, socket, head, backendPort);
  });

  await new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(webPort, LOOPBACK_HOST, () => {
      server.removeListener("error", rejectListen);
      resolveListen();
    });
  });

  return {
    mode: "preview",
    url: `http://${LOOPBACK_HOST}:${webPort}`,
    port: webPort,
    pid: process.pid,
    distDir,
    async close() {
      server.closeAllConnections?.();
      await new Promise((resolveClose) => {
        server.close(() => resolveClose());
      });
    },
  };
}

function killCapturedPidTree(pid, timeoutMs = 5_000) {
  if (!Number.isInteger(pid) || pid <= 0) return Promise.resolve();
  if (hostPlatform === "win32") {
    return new Promise((resolveKill) => {
      const killer = NodeChildProcess.spawn("taskkill", ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
      });
      const timer = setTimeout(() => {
        killer.kill();
        resolveKill();
      }, timeoutMs);
      timer.unref?.();
      killer.once("exit", () => {
        clearTimeout(timer);
        resolveKill();
      });
      killer.once("error", () => {
        clearTimeout(timer);
        resolveKill();
      });
    });
  }
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      return Promise.resolve();
    }
  }
  return NodeTimersPromises.setTimeout(300).then(() => {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Already exited.
      }
    }
  });
}

async function waitForHttpReady(url, { timeoutMs = 60_000, intervalMs = 150, signal } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    if (signal?.aborted) {
      throw new Error(`Aborted while waiting for ${url}`);
    }
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2_000) });
      await response.body?.cancel().catch(() => undefined);
      if (response.status >= 200 && response.status < 500) {
        return response.status;
      }
      lastError = new Error(`Unexpected HTTP status ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await NodeTimersPromises.setTimeout(intervalMs);
  }
  throw new Error(
    `Timed out waiting for HTTP server at ${url} after ${timeoutMs}ms${lastError ? `: ${String(lastError)}` : ""}`,
  );
}

async function startWebDevServer({ webPort, backendPort, logPath, timeoutMs = 90_000 }) {
  const logStream = NodeFS.createWriteStream(logPath, { flags: "a" });
  const env = {
    ...process.env,
    PORT: String(webPort),
    STEGO_PORT: String(backendPort),
    STEGO_DEV_WEB_HOST: LOOPBACK_HOST,
    STEGO_TELEMETRY_ENABLED: "false",
    DO_NOT_TRACK: "1",
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.VITE_DEV_SERVER_URL;
  delete env.VITE_HTTP_URL;
  delete env.VITE_WS_URL;

  const isWin = hostPlatform === "win32";
  const child = NodeChildProcess.spawn(isWin ? "vp.cmd" : "vp", ["dev"], {
    cwd: webDir,
    env,
    shell: isWin,
    detached: !isWin,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const capturedPid = child.pid;
  child.stdout?.pipe(logStream);
  child.stderr?.pipe(logStream);

  const exitedEarly = new Promise((_, rejectExit) => {
    child.once("error", (error) => rejectExit(error));
    child.once("exit", (code, signal) => {
      rejectExit(
        new Error(
          `Web dev server (pid ${String(capturedPid)}) exited before ready (code=${String(code)}, signal=${String(signal)}).`,
        ),
      );
    });
  });

  const url = `http://${LOOPBACK_HOST}:${webPort}`;
  try {
    await Promise.race([waitForHttpReady(url, { timeoutMs }), exitedEarly]);
  } catch (error) {
    await killCapturedPidTree(capturedPid);
    logStream.end();
    throw error;
  }

  return {
    mode: "dev",
    url,
    port: webPort,
    pid: capturedPid,
    logPath,
    async close() {
      await killCapturedPidTree(capturedPid);
      if (child.exitCode === null && child.signalCode === null) {
        await new Promise((resolveExit) => {
          const timer = setTimeout(resolveExit, 3_000);
          timer.unref?.();
          child.once("exit", () => {
            clearTimeout(timer);
            resolveExit();
          });
        });
      }
      logStream.end();
    },
  };
}

function buildHiddenBootstrapSource(mainEntryPath) {
  return `
const { app } = require("electron");
app.focus = () => {};
app.on("web-contents-created", (_, contents) => {
  contents.openDevTools = () => {};
});
app.on("browser-window-created", (_, window) => {
  window.setSkipTaskbar(true);
  window.setFocusable(false);
  for (const method of ["show", "showInactive", "focus", "moveTop", "restore", "flashFrame"]) {
    window[method] = () => {};
  }
  window.webContents.setBackgroundThrottling(false);
  window.on("show", () => {
    window.hide();
    console.error("Unexpected visible test window");
    app.exit(81);
  });
});
require(${JSON.stringify(mainEntryPath)});
`;
}

export async function captureVerifiedScreenshot(
  page,
  targetPath,
  { electronApp, windowId, timeout = 5_000, ...options } = {},
) {
  const resolvedPath = NodePath.resolve(targetPath);
  await NodeFSP.mkdir(NodePath.dirname(resolvedPath), { recursive: true });
  let method = "playwright";
  let playwrightTimeout = null;
  try {
    await page.screenshot({ path: resolvedPath, timeout, ...options });
  } catch (error) {
    const isTimeout =
      error instanceof Error &&
      (error.name === "TimeoutError" || /Timeout \d+ms exceeded/i.test(error.message));
    if (!electronApp || !isTimeout) {
      throw error;
    }
    playwrightTimeout = error;
  }
  if (playwrightTimeout !== null) {
    const base64Png = await electronApp.evaluate(async ({ BrowserWindow }, targetWindowId) => {
      const windows = BrowserWindow.getAllWindows();
      const target =
        (typeof targetWindowId === "number"
          ? windows.find((window) => window.id === targetWindowId)
          : undefined) ?? windows[0];
      if (!target) {
        throw new Error("No Electron BrowserWindow available for capturePage fallback.");
      }
      const image = await target.webContents.capturePage();
      if (image.isEmpty()) {
        throw new Error("Electron capturePage returned an empty image.");
      }
      return image.toPNG().toString("base64");
    }, windowId);
    await NodeFSP.writeFile(resolvedPath, Buffer.from(base64Png, "base64"));
    method = "capturePage";
  }
  const stat = await NodeFSP.stat(resolvedPath);
  NodeAssert.ok(stat.isFile() && stat.size > 0, `Screenshot file is empty: ${resolvedPath}`);
  return { path: resolvedPath, bytes: stat.size, method };
}

export async function launchBackgroundDesktop({
  executablePath,
  root,
  port,
  webPort,
  webMode = "preview",
  webDistDir,
  copyRuntime = hostPlatform === "win32",
  timeoutMs = 60_000,
  artifactDir,
  removeRootOnClose = false,
} = {}) {
  await verifyDesktopBuildArtifacts(desktopDir);

  const dirs = await createIsolatedDirectories(root);
  if (artifactDir) {
    dirs.artifacts = NodePath.resolve(artifactDir);
    await NodeFSP.mkdir(dirs.artifacts, { recursive: true });
  }

  const allocatedBackendPort = port ?? (await findFreePort(LOOPBACK_HOST));
  const usedPorts = new Set([allocatedBackendPort]);
  const allocatedWebPort = webPort ?? (await findFreePort(LOOPBACK_HOST, usedPorts));

  let webServer = null;
  let electronApp = null;
  let electronPid = null;
  let closed = false;
  const cleanupCallbacks = [];
  const registerCleanup = (fn) => {
    cleanupCallbacks.push(fn);
  };

  const close = async ({ verifyPorts = true } = {}) => {
    if (closed) return { ports: [] };
    closed = true;

    const errors = [];
    for (const callback of cleanupCallbacks.splice(0).reverse()) {
      try {
        await callback();
      } catch (error) {
        errors.push(error);
      }
    }

    if (electronApp) {
      const appToClose = electronApp;
      electronApp = null;
      try {
        await Promise.race([
          appToClose.close(),
          NodeTimersPromises.setTimeout(8_000).then(() => {
            throw new Error("Timed out waiting for Electron app.close()");
          }),
        ]);
      } catch (error) {
        errors.push(error);
        if (electronPid) {
          await killCapturedPidTree(electronPid);
        }
      }
    } else if (electronPid) {
      await killCapturedPidTree(electronPid);
    }

    if (webServer) {
      const serverToClose = webServer;
      webServer = null;
      try {
        await serverToClose.close();
      } catch (error) {
        errors.push(error);
      }
    }

    const portsToCheck =
      webMode === "external" ? [allocatedBackendPort] : [allocatedBackendPort, allocatedWebPort];
    const portResults = verifyPorts ? await verifyPortsReleased(portsToCheck) : [];

    if (removeRootOnClose) {
      await NodeFSP.rm(dirs.root, { recursive: true, force: true }).catch((error) => {
        errors.push(error);
      });
    }

    if (errors.length > 0) {
      throw new AggregateError(errors, "Errors occurred while closing background desktop session.");
    }
    return { ports: portResults };
  };

  try {
    let resolvedExecutablePath = executablePath;
    let runtimeCopied = false;
    if (!resolvedExecutablePath) {
      const runtimeInfo = await prepareIsolatedElectronRuntime({
        runtimeDir: dirs.runtime,
        copyRuntime,
      });
      resolvedExecutablePath = runtimeInfo.executablePath;
      runtimeCopied = runtimeInfo.copied;
    }

    if (webMode === "preview") {
      const distDir = webDistDir ? NodePath.resolve(webDistDir) : resolveWebDistDir();
      webServer = await startStaticPreviewServer({
        distDir,
        webPort: allocatedWebPort,
        backendPort: allocatedBackendPort,
      });
    } else if (webMode === "dev") {
      webServer = await startWebDevServer({
        webPort: allocatedWebPort,
        backendPort: allocatedBackendPort,
        logPath: NodePath.join(dirs.artifacts, "web-dev.log"),
        timeoutMs: Math.max(timeoutMs, 90_000),
      });
    } else if (webMode !== "external") {
      throw new Error(`Unsupported webMode: ${String(webMode)}`);
    }

    const webUrl = webServer?.url ?? `http://${LOOPBACK_HOST}:${allocatedWebPort}`;
    const bootstrapPath = NodePath.join(dirs.root, "hidden.cjs");
    const mainEntryPath = NodePath.resolve(desktopDir, "dist-electron/main.cjs");
    await NodeFSP.writeFile(bootstrapPath, buildHiddenBootstrapSource(mainEntryPath), "utf8");

    const env = {
      ...process.env,
      STEGO_HOME: dirs.home,
      STEGO_PORT: String(allocatedBackendPort),
      STEGO_TELEMETRY_ENABLED: "false",
      DO_NOT_TRACK: "1",
      VITE_DEV_SERVER_URL: webUrl,
    };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.VITE_HTTP_URL;
    delete env.VITE_WS_URL;

    electronApp = await _electron.launch({
      executablePath: resolvedExecutablePath,
      cwd: desktopDir,
      args: [
        `--user-data-dir=${dirs.profile}`,
        "--disable-background-timer-throttling",
        "--disable-renderer-backgrounding",
        "--disable-backgrounding-occluded-windows",
        bootstrapPath,
      ],
      env,
      timeout: timeoutMs,
    });
    electronPid = electronApp.process().pid ?? null;

    const stderrLogPath = NodePath.join(dirs.artifacts, "electron-stderr.log");
    const stderrStream = NodeFS.createWriteStream(stderrLogPath, { flags: "a" });
    registerCleanup(() => {
      stderrStream.end();
    });
    electronApp.process().stderr?.pipe(stderrStream);

    const page = await electronApp.firstWindow({ timeout: timeoutMs });
    page.setDefaultTimeout(12_000);

    const getWindowStates = () =>
      electronApp.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().map((window) => ({
          id: window.id,
          title: window.getTitle(),
          isVisible: window.isVisible(),
          isFocused: window.isFocused(),
        })),
      );

    const assertHidden = async () => {
      const states = await getWindowStates();
      const exposed = states.filter((state) => state.isVisible || state.isFocused);
      NodeAssert.equal(
        exposed.length,
        0,
        `Expected all desktop windows to remain hidden and unfocused, found: ${JSON.stringify(exposed)}`,
      );
      return states;
    };

    const captureScreenshot = async (nameOrPath, options) => {
      const filePath = NodePath.isAbsolute(nameOrPath)
        ? nameOrPath
        : NodePath.join(
            dirs.artifacts,
            nameOrPath.endsWith(".png") ? nameOrPath : `${nameOrPath}.png`,
          );
      return captureVerifiedScreenshot(page, filePath, { electronApp, ...options });
    };

    await assertHidden();

    return {
      app: electronApp,
      page,
      dir: dirs.root,
      dirs,
      ports: {
        backend: allocatedBackendPort,
        web: allocatedWebPort,
      },
      webUrl,
      webMode,
      executablePath: resolvedExecutablePath,
      runtimeCopied,
      electronPid,
      webPid: webServer?.pid ?? null,
      stderrLogPath,
      getWindowStates,
      assertHidden,
      captureScreenshot,
      registerCleanup,
      verifyPortsReleased: (options) =>
        verifyPortsReleased(
          webMode === "external"
            ? [allocatedBackendPort]
            : [allocatedBackendPort, allocatedWebPort],
          options,
        ),
      close,
    };
  } catch (error) {
    await close({ verifyPorts: false }).catch(() => undefined);
    throw error;
  }
}

function parseCliArgs(argv) {
  const options = {
    smoke: false,
    root: undefined,
    artifactDir: undefined,
    webMode: "preview",
    port: undefined,
    webPort: undefined,
    screenshot: "smoke.png",
    timeoutMs: 60_000,
    cleanup: false,
    json: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      i += 1;
      if (i >= argv.length) {
        throw new Error(`Missing value for ${arg}`);
      }
      return argv[i];
    };
    switch (arg) {
      case "--smoke":
        options.smoke = true;
        break;
      case "--root":
        options.root = next();
        break;
      case "--artifact-dir":
        options.artifactDir = next();
        break;
      case "--web-mode":
        options.webMode = next();
        break;
      case "--port":
        options.port = Number.parseInt(next(), 10);
        break;
      case "--web-port":
        options.webPort = Number.parseInt(next(), 10);
        break;
      case "--screenshot":
        options.screenshot = next();
        break;
      case "--timeout":
        options.timeoutMs = Number.parseInt(next(), 10);
        break;
      case "--cleanup":
        options.cleanup = true;
        break;
      case "--json":
        options.json = true;
        break;
      case "-h":
      case "--help":
        options.help = true;
        break;
      default:
        throw new Error(`Unknown option: ${arg}`);
    }
  }
  return options;
}

function printHelp() {
  process.stdout.write(`Usage: node apps/desktop/scripts/background-desktop.mjs [options]

Options:
  --smoke                 Launch hidden isolated desktop, verify state, capture screenshot, and close
  --root <dir>            Use explicit isolated root directory (default: temp mkdtemp)
  --artifact-dir <dir>    Directory for screenshots and logs (default: <root>/artifacts)
  --web-mode <mode>       preview | dev | external (default: preview)
  --port <port>           Backend port (default: auto-assigned free loopback port)
  --web-port <port>       Web server port (default: auto-assigned free loopback port)
  --screenshot <name>     Screenshot file name or absolute path (default: smoke.png)
  --timeout <ms>          Launch and readiness timeout in ms (default: 60000)
  --cleanup               Remove isolated root directory on close
  --json                  Print result as JSON
  -h, --help              Show this help
`);
}

async function runSmokeCli(options) {
  let session = null;
  let closeResult = null;
  let result;
  try {
    session = await launchBackgroundDesktop({
      root: options.root,
      artifactDir: options.artifactDir,
      webMode: options.webMode,
      port: options.port,
      webPort: options.webPort,
      timeoutMs: options.timeoutMs,
      removeRootOnClose: options.cleanup,
    });

    await session.page.waitForLoadState("domcontentloaded", { timeout: options.timeoutMs });
    await NodeTimersPromises.setTimeout(1_500);
    const windowStates = await session.assertHidden();
    const screenshot = await session.captureScreenshot(options.screenshot);
    await session.assertHidden();

    const meta = {
      root: session.dir,
      dirs: session.dirs,
      ports: session.ports,
      webMode: session.webMode,
      webUrl: session.webUrl,
      executablePath: session.executablePath,
      runtimeCopied: session.runtimeCopied,
      electronPid: session.electronPid,
      webPid: session.webPid,
      windowStates,
      screenshot,
      stderrLogPath: session.stderrLogPath,
    };

    closeResult = await session.close({ verifyPorts: true });
    session = null;

    const leakedPorts = closeResult.ports.filter((entry) => !entry.released);
    result = {
      status: leakedPorts.length === 0 ? "PASS" : "ISSUES",
      ...meta,
      portsReleased: closeResult.ports,
    };
  } finally {
    if (session) {
      await session.close({ verifyPorts: true }).catch(() => undefined);
    }
  }

  if (options.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    process.stdout.write(
      [
        `status: ${result.status}`,
        `root: ${result.root}`,
        `webMode: ${result.webMode} (${result.webUrl})`,
        `ports: backend=${result.ports.backend}, web=${result.ports.web}`,
        `electronPid: ${result.electronPid}`,
        `executablePath: ${result.executablePath}`,
        `windows: ${JSON.stringify(result.windowStates)}`,
        `screenshot: ${result.screenshot.path} (${result.screenshot.bytes} bytes, method=${result.screenshot.method})`,
        `portsReleased: ${result.portsReleased.map((p) => `${p.port}=${p.released}`).join(", ")}`,
      ].join("\n") + "\n",
    );
  }

  process.exitCode = result.status === "PASS" ? 0 : 1;
}

if (process.argv[1] && NodeURL.pathToFileURL(process.argv[1]).href === import.meta.url) {
  const options = parseCliArgs(process.argv.slice(2));
  if (options.help || !options.smoke) {
    printHelp();
    if (!options.help && !options.smoke) {
      process.exitCode = 1;
    }
  } else {
    runSmokeCli(options).catch((error) => {
      process.stderr.write(
        `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
      );
      process.exitCode = 1;
    });
  }
}
