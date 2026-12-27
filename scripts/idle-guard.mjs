#!/usr/bin/env node
// Run a command under an INACTIVITY (idle) timeout so a FROZEN worker is caught
// fast instead of blocking to the hard ceiling. If the command produces no
// stdout/stderr for --idle ms, kill its process group and exit 124 with a marker;
// also enforces an optional --timeout (hard) ceiling. The child's stdout/stderr
// are re-emitted verbatim, so the caller captures output exactly as before.
//
// "Output" here means EITHER stdout/stderr OR file activity under a --watch dir —
// many workers stream progress to their own logs / write files rather than to the
// pipe, so watching only the pipe would false-kill a healthy-but-quiet run.
//
// Usage: node idle-guard.mjs --idle <ms> [--timeout <ms>] [--watch <dir>]... -- <cmd> [args...]
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const argv = process.argv.slice(2);
let idleMs = 0;
let hardMs = 0;
let progressFile = "";
const watchDirs = [];
let i = 0;
for (; i < argv.length; i++) {
  if (argv[i] === "--idle") idleMs = Number(argv[++i]) || 0;
  else if (argv[i] === "--timeout") hardMs = Number(argv[++i]) || 0;
  else if (argv[i] === "--progress-file") progressFile = argv[++i];
  else if (argv[i] === "--watch") watchDirs.push(argv[++i]);
  else if (argv[i] === "--") {
    i++;
    break;
  } else break;
}
const cmd = argv[i];
const rest = argv.slice(i + 1);
if (!cmd) {
  process.stderr.write("idle-guard: no command given\n");
  process.exit(2);
}

const child = spawn(cmd, rest, { stdio: ["ignore", "pipe", "pipe"], detached: true });

let last = Date.now();
const start = Date.now();
let reason = null;

const bump = (kind = "activity") => {
  last = Date.now();
  if (!progressFile) return;
  try {
    fs.mkdirSync(path.dirname(progressFile), { recursive: true });
    fs.writeFileSync(progressFile, JSON.stringify({ at: new Date(last).toISOString(), kind }) + "\n");
  } catch {
    /* best-effort only */
  }
};
child.stdout.on("data", (d) => {
  process.stdout.write(d);
  bump("stdout");
});
child.stderr.on("data", (d) => {
  process.stderr.write(d);
  bump("stderr");
});

// File activity under the worktree (and, for agy, its own log dir) ALSO counts as
// progress — so a worker that writes files / logs while silent on the pipe isn't
// mistaken for frozen. Event-driven (fs.watch), best-effort.
const watchers = [];
const watchMtimes = new Map();
// ponytail: bounded subtree scan; use platform-specific recursive watchers if huge worktrees make this too expensive.
const MAX_MTIME_SCAN_ENTRIES = 20000;
function treeMtimeMs(root) {
  let max = 0;
  let seen = 0;
  const stack = [root];
  while (stack.length && seen < MAX_MTIME_SCAN_ENTRIES) {
    const p = stack.pop();
    let st;
    try {
      st = fs.lstatSync(p);
    } catch {
      continue;
    }
    seen += 1;
    max = Math.max(max, st.mtimeMs);
    if (!st.isDirectory()) continue;
    try {
      for (const entry of fs.readdirSync(p, { withFileTypes: true })) {
        stack.push(path.join(p, entry.name));
      }
    } catch {
      /* ignore unreadable/racing dirs */
    }
  }
  return max;
}
const addWatcher = (w) => {
  w.on?.("error", () => {}); // fs.watch can fail asynchronously (EMFILE, races); ignore.
  watchers.push(w);
};
for (const dir of watchDirs) {
  try {
    watchMtimes.set(dir, fs.statSync(dir).mtimeMs);
    addWatcher(fs.watch(dir, { recursive: true }, () => bump("file")));
  } catch {
    try {
      watchMtimes.set(dir, treeMtimeMs(dir));
      addWatcher(fs.watch(dir, () => bump("file"))); // recursive unsupported (older Linux) → top-level only
    } catch {
      const mtime = treeMtimeMs(dir);
      if (mtime) watchMtimes.set(dir, mtime);
    }
  }
}
const closeWatchers = () => {
  for (const w of watchers) {
    try {
      w.close();
    } catch {
      /* ignore */
    }
  }
};

const killTree = (sig) => {
  try {
    process.kill(-child.pid, sig); // the whole group (sandbox-exec + the worker)
  } catch {
    try {
      child.kill(sig);
    } catch {
      /* already gone */
    }
  }
};

// Looking through a large checkout costs real processor time, and fs.watch reports
// most changes by itself, so the look is a slow net under it. What fs.watch missed
// since the last look is caught by one more look before a worker is called frozen.
const LOOK_EVERY_MS = 30000;
let lastLook = 0;
const lookForFileActivity = () => {
  lastLook = Date.now();
  for (const [dir, prev] of watchMtimes) {
    try {
      const mtime = treeMtimeMs(dir);
      if (mtime > prev) {
        watchMtimes.set(dir, mtime);
        bump("file");
      }
    } catch {
      // best-effort only
    }
  }
};

const timer = setInterval(() => {
  const now = Date.now();
  const idle = () => idleMs > 0 && now - last > idleMs;
  if (idle() || now - lastLook >= LOOK_EVERY_MS) lookForFileActivity();
  if (idle()) {
    reason = "idle";
  } else if (hardMs > 0 && now - start > hardMs) {
    reason = "hard";
  }
  if (reason) {
    clearInterval(timer);
    killTree("SIGTERM");
    setTimeout(() => killTree("SIGKILL"), 2000).unref?.();
  }
}, 1000);

// The guarded worker has its own process group. If this guard is cancelled by a
// background-job controller, Node's default signal handling would otherwise
// terminate only the guard and orphan that detached worker. Forward cancellation
// first, wait for the child pipes to close, then exit with the conventional code.
let forwardedSignal = null;
const signalExitCodes = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 };
for (const signal of Object.keys(signalExitCodes)) {
  process.once(signal, () => {
    if (forwardedSignal) return;
    forwardedSignal = signal;
    clearInterval(timer);
    closeWatchers();
    killTree(signal);
    setTimeout(() => killTree("SIGKILL"), 2000).unref?.();
    // A double-forked descendant can escape the worker process group while
    // retaining its stdout/stderr pipes. Do not gate the guard's own lifetime on
    // those pipes closing: cancellation must reach a terminal state regardless.
    setTimeout(() => process.exit(signalExitCodes[signal] ?? 1), 2500);
  });
}

child.on("error", (e) => {
  clearInterval(timer);
  closeWatchers();
  process.stderr.write(`idle-guard: ${e.message}\n`);
  process.exit(2);
});

// 'close' fires after the child AND its stdio are fully drained — so all output
// has been re-emitted before we decide the exit code.
child.on("close", (code, signal) => {
  clearInterval(timer);
  closeWatchers();
  if (forwardedSignal) {
    process.exit(signalExitCodes[forwardedSignal] ?? 1);
  }
  if (reason === "idle") {
    process.stderr.write(`\n[idle-guard] no output for ${Math.round(idleMs / 1000)}s — worker appears frozen; killed.\n`);
    process.exit(124);
  }
  if (reason === "hard") {
    process.stderr.write(`\n[idle-guard] hard timeout after ${Math.round(hardMs / 1000)}s; killed.\n`);
    process.exit(124);
  }
  process.exit(code == null ? (signal ? 1 : 0) : code);
});
