import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isNotFoundError, waitForAll } from "./verify-published.mjs";

const NETWORK_ERROR = /ECONNRESET/;

/** A registry on a clock that only sleeping moves. */
function registry(answers) {
  let now = 0;
  const waits = [];
  const checked = [];
  return {
    waits,
    checked,
    io: {
      now: () => now,
      sleep: (ms) => {
        waits.push(ms);
        now += ms;
        return Promise.resolve();
      },
      check: async (spec) => {
        checked.push(spec);
        return answers(spec, now);
      },
      timeoutMs: 60_000,
      delayMs: 15_000,
    },
  };
}

function networkError() {
  return Object.assign(new Error("Command failed: npm view"), {
    code: 1,
    stderr: "npm error code ECONNRESET",
  });
}

describe("waitForAll", () => {
  it("passes when every spec resolves at once, without waiting", async () => {
    const { io, waits } = registry(() => true);
    assert.deepEqual(await waitForAll(["a@1", "b@1"], io), { ok: true });
    assert.deepEqual(waits, []);
  });

  /** The registry is eventually consistent; a miss is not a failure. */
  it("keeps waiting while a spec has not appeared yet", async () => {
    const { io, waits } = registry((_, now) => now >= 45_000);
    assert.deepEqual(await waitForAll(["a@1"], io), { ok: true });
    assert.deepEqual(waits, [15_000, 15_000, 15_000]);
  });

  it("gives up at the deadline and names the spec that never appeared", async () => {
    const { io, waits } = registry((spec) => spec === "a@1");
    assert.deepEqual(await waitForAll(["a@1", "b@2"], io), {
      ok: false,
      spec: "b@2",
      error: undefined,
    });
    assert.deepEqual(waits, [15_000, 15_000, 15_000, 15_000]);
  });

  it("gives all specs one deadline, not one each", async () => {
    const { io, waits } = registry(
      (spec, now) => spec === "a@1" && now >= 45_000,
    );
    const result = await waitForAll(["a@1", "b@2"], io);
    assert.equal(result.spec, "b@2");
    assert.equal(
      waits.reduce((total, ms) => total + ms, 0),
      60_000,
    );
  });

  it("checks every later spec at least once when an earlier one used all the time", async () => {
    const { io } = registry((spec, now) => spec !== "a@1" || now >= 60_000);
    assert.deepEqual(await waitForAll(["a@1", "b@2", "c@3"], io), { ok: true });
  });

  it("stops at the first spec that never appears", async () => {
    const { io, checked } = registry(() => false);
    await waitForAll(["a@1", "b@2", "c@3"], io);
    assert.deepEqual(new Set(checked), new Set(["a@1"]));
  });

  it("tries again after a registry error", async () => {
    const { io } = registry((_, now) => {
      if (now < 30_000) throw networkError();
      return true;
    });
    assert.deepEqual(await waitForAll(["a@1"], io), { ok: true });
  });

  it("reports the last registry error when the deadline passes", async () => {
    const { io } = registry(() => {
      throw networkError();
    });
    const result = await waitForAll(["a@1"], io);
    assert.equal(result.ok, false);
    assert.match(result.error.stderr, NETWORK_ERROR);
  });

  it("reports no error when the registry's last answer was only that the spec is absent", async () => {
    const { io } = registry((_, now) => {
      if (now === 0) throw networkError();
      return false;
    });
    assert.deepEqual(await waitForAll(["a@1"], io), {
      ok: false,
      spec: "a@1",
      error: undefined,
    });
  });

  it("stops at once when npm itself cannot start", async () => {
    const { io, checked } = registry(() => {
      throw Object.assign(new Error("spawn npm ENOENT"), { code: "ENOENT" });
    });
    await assert.rejects(waitForAll(["a@1"], io), { code: "ENOENT" });
    assert.equal(checked.length, 1);
  });

  it("treats no specs as nothing to prove, not as a pass to celebrate", async () => {
    const { io } = registry(() => false);
    assert.deepEqual(await waitForAll([], io), { ok: true });
  });
});

describe("isNotFoundError", () => {
  it("recognises npm's E404 for a version the registry does not have", () => {
    const error = new Error("Command failed: npm view ...");
    error.stderr = "npm error code E404\nnpm error 404 Not Found";
    assert.equal(isNotFoundError(error), true);
  });

  it("treats a network failure as a real error, not an absent version", () => {
    const error = new Error("Command failed: npm view ...");
    error.stderr = "npm error code ENOTFOUND\nnpm error network request failed";
    assert.equal(isNotFoundError(error), false);
  });

  it("treats a missing npm binary as a real error", () => {
    const error = new Error("spawn npm ENOENT");
    error.code = "ENOENT";
    assert.equal(isNotFoundError(error), false);
  });
});
