import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const IDLE_GUARD = fileURLToPath(new URL("../scripts/idle-guard.mjs", import.meta.url));

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitUntil(predicate, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return predicate();
}

test("idle guard forwards cancellation to its detached worker process group", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ac-idle-cancel-"));
  const pidFile = path.join(dir, "worker.pid");
  const childCode = `
    import fs from 'node:fs';
    fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
    setInterval(() => {}, 1000);
  `;
  const guard = spawn(
    process.execPath,
    [IDLE_GUARD, "--idle", "60000", "--timeout", "60000", "--", process.execPath, "-e", childCode],
    { stdio: "ignore" }
  );
  let childPid = null;
  t.after(() => {
    try { process.kill(guard.pid, "SIGKILL"); } catch {}
    if (childPid) {
      try { process.kill(-childPid, "SIGKILL"); } catch {}
      try { process.kill(childPid, "SIGKILL"); } catch {}
    }
  });

  assert.equal(await waitUntil(() => fs.existsSync(pidFile)), true, "worker must launch");
  childPid = Number(fs.readFileSync(pidFile, "utf8"));
  assert.equal(alive(childPid), true);

  process.kill(guard.pid, "SIGTERM");
  assert.equal(await waitUntil(() => !alive(childPid), 3500), true, "worker must die with the guard");
});

test("idle guard exits after cancellation even when an escaped descendant holds worker pipes", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ac-idle-pipe-holder-"));
  const holderPidFile = path.join(dir, "holder.pid");
  const childCode = `
    import fs from 'node:fs';
    import { spawn } from 'node:child_process';
    const holder = spawn(
      process.execPath,
      ['-e', 'setInterval(() => {}, 1000)'],
      { detached: true, stdio: ['ignore', process.stdout, process.stderr] }
    );
    fs.writeFileSync(${JSON.stringify(holderPidFile)}, String(holder.pid));
    holder.unref();
  `;
  const guard = spawn(
    process.execPath,
    [IDLE_GUARD, "--idle", "60000", "--timeout", "60000", "--", process.execPath, "-e", childCode],
    { stdio: ["ignore", "pipe", "pipe"] }
  );
  let holderPid = null;
  t.after(() => {
    try { process.kill(guard.pid, "SIGKILL"); } catch {}
    if (holderPid) {
      try { process.kill(-holderPid, "SIGKILL"); } catch {}
      try { process.kill(holderPid, "SIGKILL"); } catch {}
    }
  });

  assert.equal(await waitUntil(() => fs.existsSync(holderPidFile)), true, "escaped descendant must launch");
  holderPid = Number(fs.readFileSync(holderPidFile, "utf8"));
  assert.equal(alive(holderPid), true);

  const exited = new Promise((resolve) => guard.once("exit", () => resolve(true)));
  process.kill(guard.pid, "SIGTERM");
  const didExit = await Promise.race([
    exited,
    new Promise((resolve) => setTimeout(() => resolve(false), 3500))
  ]);

  assert.equal(didExit, true, "guard must not wait forever for pipes held by an escaped descendant");
});

// Reading the whole watched tree is the expensive part of the guard: on a large
// checkout one look every second cost about a quarter of a core per review.
test("idle guard looks through the watched tree at the start and then every 30 s", async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ac-idle-looks-")));
  const watched = path.join(dir, "watched");
  const looksFile = path.join(dir, "looks");
  fs.mkdirSync(watched);
  fs.writeFileSync(path.join(watched, "a.txt"), "a");
  const preload = path.join(dir, "count-looks.mjs");
  // The guard's clock runs 12 times too fast, so its ticks are 12 s apart: it looks
  // at the first (12 s) and the fourth (48 s), and the worker is gone before the seventh.
  fs.writeFileSync(
    preload,
    `
      import fs from 'node:fs';
      const { now } = Date;
      const start = now();
      Date.now = () => start + (now() - start) * 12;
      fs.watch = () => ({ on() {}, close() {} });
      const { lstatSync } = fs;
      fs.lstatSync = function countedLstatSync(p, ...args) {
        if (String(p) === ${JSON.stringify(path.join(watched, "a.txt"))}) fs.appendFileSync(${JSON.stringify(looksFile)}, 'x');
        return lstatSync.call(this, p, ...args);
      };
    `
  );
  const guard = spawn(
    process.execPath,
    [`--import=${preload}`, IDLE_GUARD, "--idle", "600000", "--timeout", "600000", "--watch", watched, "--",
      process.execPath, "-e", "setTimeout(() => {}, 5500)"],
    { stdio: "ignore" }
  );
  const code = await new Promise((resolve) => guard.once("exit", resolve));

  assert.equal(code, 0);
  assert.equal(fs.readFileSync(looksFile, "utf8").length, 2, "about 66 s on the guard's clock is two looks");
});

// Between two looks fs.watch is the only one watching, and it can miss a change or
// be unavailable. A quiet worker that did write must not be taken for frozen.
test("idle guard looks once more before it calls a quiet worker frozen", async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ac-idle-last-look-")));
  const nested = path.join(dir, "watched", "nested");
  fs.mkdirSync(nested, { recursive: true });
  fs.writeFileSync(path.join(nested, "a.txt"), "a");
  const preload = path.join(dir, "no-watch.mjs");
  fs.writeFileSync(
    preload,
    "import fs from 'node:fs'; fs.watch = () => { throw new Error('watch unavailable'); };\n"
  );
  const childCode = `
    const fs = require('node:fs');
    setTimeout(() => fs.writeFileSync(${JSON.stringify(path.join(nested, "a.txt"))}, 'b'), 2000);
    setTimeout(() => {}, 8000);
  `;
  const guard = spawn(
    process.execPath,
    [`--import=${preload}`, IDLE_GUARD, "--idle", "5000", "--timeout", "60000", "--watch", path.join(dir, "watched"), "--",
      process.execPath, "-e", childCode],
    { stdio: "ignore" }
  );
  const code = await new Promise((resolve) => guard.once("exit", resolve));

  assert.equal(code, 0, "the worker wrote a file 2 s in, so 5 s of silence is not a freeze");
});
