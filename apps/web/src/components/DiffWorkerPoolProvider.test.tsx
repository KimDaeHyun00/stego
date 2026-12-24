import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useSyncExternalStore: <A,>(_subscribe: unknown, getSnapshot: () => A) => getSnapshot(),
}));

const poolState = vi.hoisted(() => {
  type FakePool = {
    initialized: boolean;
    working: boolean;
    initializeCalls: number;
    terminateCalls: number;
    resolveInit: () => void;
    isInitialized: () => boolean;
    isWorkingPool: () => boolean;
    initialize: () => Promise<void>;
    terminate: () => void;
    getDiffRenderOptions: () => { theme: string };
    setRenderOptions: () => Promise<void>;
  };
  const pools: Array<FakePool> = [];
  let contextPool: FakePool | undefined;
  return {
    pools,
    setContextPool: (pool: FakePool | undefined) => {
      contextPool = pool;
    },
    getContextPool: () => contextPool,
  };
});

vi.mock("@pierre/diffs/worker", () => ({
  WorkerPoolManager: class MockWorkerPoolManager {
    initialized = false;
    working = true;
    initializeCalls = 0;
    terminateCalls = 0;
    resolveInit: () => void = () => {};
    private pendingInit: Promise<void> | undefined;

    constructor() {
      poolState.pools.push(this);
    }

    isInitialized() {
      return this.initialized;
    }

    isWorkingPool() {
      return this.working;
    }

    initialize() {
      this.initializeCalls += 1;
      if (this.initialized) return Promise.resolve();
      this.pendingInit ??= new Promise<void>((resolve) => {
        this.resolveInit = () => {
          this.initialized = true;
          resolve();
        };
      });
      return this.pendingInit;
    }

    terminate() {
      this.terminateCalls += 1;
      this.working = false;
    }

    getDiffRenderOptions() {
      return { theme: "pierre-dark" };
    }

    async setRenderOptions() {}
  },
}));

vi.mock("@pierre/diffs/react", () => ({
  WorkerPoolContext: ({ value, children }: { value: unknown; children?: React.ReactNode }) => {
    poolState.setContextPool(value as never);
    return children;
  },
  useWorkerPool: () => poolState.getContextPool(),
}));

vi.mock("@pierre/diffs/worker/worker.js?worker", () => ({
  default: function MockWorker() {},
}));

vi.mock("../hooks/useTheme", () => ({
  getRenderedAppearance: () => "dark",
  subscribeRenderedAppearance: () => () => {},
}));

vi.mock("../lib/diffRendering", () => ({
  resolveDiffThemeName: () => "pierre-dark",
}));

vi.mock("../lib/syntaxHighlighting", () => ({
  PREFERRED_HIGHLIGHTER: "shiki-js",
}));

vi.mock("../themePalette", () => ({
  subscribeToThemeSyntax: () => () => {},
}));

vi.mock("gt-react", () => ({
  T: ({ children }: { children?: React.ReactNode }) => children,
}));

import {
  DIFF_WORKER_IDLE_TTL_MS,
  DiffWorkerPoolProvider,
  DiffWorkerReady,
  prewarmDiffWorkerPool,
} from "./DiffWorkerPoolProvider";

describe("DiffWorkerPoolProvider", () => {
  const originalWindow = globalThis.window;

  beforeEach(() => {
    vi.useFakeTimers();
    poolState.pools.length = 0;
    poolState.setContextPool(undefined);
    Object.defineProperty(globalThis, "window", {
      value: {},
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    vi.advanceTimersByTime(DIFF_WORKER_IDLE_TTL_MS + 100);
    vi.useRealTimers();
    if (originalWindow === undefined) {
      Reflect.deleteProperty(globalThis, "window");
    } else {
      Object.defineProperty(globalThis, "window", {
        value: originalWindow,
        configurable: true,
        writable: true,
      });
    }
  });

  it("prewarms the shared worker pool once, treats repeated calls as no-op, and tears down after the idle TTL", () => {
    prewarmDiffWorkerPool();
    expect(poolState.pools).toHaveLength(1);
    const pool = poolState.pools[0]!;
    expect(pool.initializeCalls).toBe(1);

    // Calling again while initialization is in-flight does not spawn or re-initialize.
    prewarmDiffWorkerPool();
    expect(poolState.pools).toHaveLength(1);
    expect(pool.initializeCalls).toBe(1);

    // Calling again once initialized is a no-op.
    pool.resolveInit();
    prewarmDiffWorkerPool();
    expect(poolState.pools).toHaveLength(1);
    expect(pool.initializeCalls).toBe(1);
    expect(pool.terminateCalls).toBe(0);

    // Advancing past the idle TTL terminates the unused prewarmed pool.
    vi.advanceTimersByTime(DIFF_WORKER_IDLE_TTL_MS);
    expect(pool.terminateCalls).toBe(1);

    // A subsequent prewarm creates a fresh pool.
    prewarmDiffWorkerPool();
    expect(poolState.pools).toHaveLength(2);
  });

  it("renders chrome immediately when blockUntilReady is false while gating code body with DiffWorkerReady", () => {
    prewarmDiffWorkerPool();
    const pool = poolState.pools[0]!;
    expect(pool.isInitialized()).toBe(false);

    // While worker pool is still initializing: chrome + file tree render immediately,
    // and DiffWorkerReady gates only the code view body.
    const unreadyMarkup = renderToStaticMarkup(
      <DiffWorkerPoolProvider blockUntilReady={false}>
        <div data-testid="diff-chrome">Header and stats</div>
        <aside data-testid="diff-file-tree">src/index.ts</aside>
        <DiffWorkerReady fallback={<div data-testid="code-fallback">Loading diff body...</div>}>
          <div data-testid="code-body">Syntax highlighted code</div>
        </DiffWorkerReady>
      </DiffWorkerPoolProvider>,
    );
    expect(unreadyMarkup).toContain("Header and stats");
    expect(unreadyMarkup).toContain("src/index.ts");
    expect(unreadyMarkup).toContain("Loading diff body...");
    expect(unreadyMarkup).not.toContain("Syntax highlighted code");

    // Default blockUntilReady preserves the plain-text/code-view gate for existing callers.
    const defaultGatedMarkup = renderToStaticMarkup(
      <DiffWorkerPoolProvider>
        <div data-testid="plaintext-code">Plain text view</div>
      </DiffWorkerPoolProvider>,
    );
    expect(defaultGatedMarkup).toContain("Loading code...");
    expect(defaultGatedMarkup).not.toContain("Plain text view");

    // Once initialized, DiffWorkerReady reveals the code body.
    pool.resolveInit();
    const readyMarkup = renderToStaticMarkup(
      <DiffWorkerPoolProvider blockUntilReady={false}>
        <div data-testid="diff-chrome">Header and stats</div>
        <DiffWorkerReady fallback={<div data-testid="code-fallback">Loading diff body...</div>}>
          <div data-testid="code-body">Syntax highlighted code</div>
        </DiffWorkerReady>
      </DiffWorkerPoolProvider>,
    );
    expect(readyMarkup).toContain("Header and stats");
    expect(readyMarkup).toContain("Syntax highlighted code");
    expect(readyMarkup).not.toContain("Loading diff body...");
  });
});
