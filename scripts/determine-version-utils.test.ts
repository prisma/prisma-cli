import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  assertCanonicalBase,
  assertDispatchDistTag,
  assertFollowsOrm,
  assertValidDistTag,
  computeNextReleaseVersion,
  devVersion,
  isReleasePublish,
  parseVersion,
  releaseDistTag,
} from "./determine-version-utils.ts";

const NOT_CANONICAL = /not canonical/;
const NOT_ONE_RELEASE = /is not one release/;
const PAST_8 = /not at 8\.0\.0-rc\.N/;
const AHEAD = /ahead of the ORM/;
const SAME_MAJOR_MINOR = /same major and minor/;
const BEFORE_8 = /before release 8\.0/;
const NOT_A_DIST_TAG = /not a valid dist-tag/;
const LATEST_REFUSED = /cannot use "latest"/;

describe("parseVersion", () => {
  it("parses a clean release", () => {
    assert.deepEqual(parseVersion("0.7.0"), { major: 0, minor: 7, patch: 0 });
  });

  it("parses a multi-digit version", () => {
    assert.deepEqual(parseVersion("12.34.567"), {
      major: 12,
      minor: 34,
      patch: 567,
    });
  });

  it("tolerates a pre-release suffix", () => {
    assert.deepEqual(parseVersion("0.7.0-dev.5"), {
      major: 0,
      minor: 7,
      patch: 0,
    });
    assert.deepEqual(parseVersion("1.2.3-foo"), {
      major: 1,
      minor: 2,
      patch: 3,
    });
  });
});

describe("computeNextReleaseVersion", () => {
  const ORM_RC = "8.0.0-rc.28";

  it("advances an rc base to the next rc while the ORM is on the rc line", () => {
    assert.equal(computeNextReleaseVersion("8.0.0-rc.1", ORM_RC), "8.0.0-rc.2");
    assert.equal(
      computeNextReleaseVersion("8.0.0-rc.41", ORM_RC),
      "8.0.0-rc.42",
    );
  });

  it("takes the ORM's version at release 8.0", () => {
    assert.equal(computeNextReleaseVersion("8.0.0-rc.43", "8.0.1"), "8.0.1");
  });

  it("counts its own releases in the patch while the ORM's minor holds", () => {
    assert.equal(computeNextReleaseVersion("8.0.1", "8.0.1"), "8.0.2");
    assert.equal(computeNextReleaseVersion("8.4.2", "8.4.0"), "8.4.3");
  });

  it("starts the ORM's new minor at the ORM's patch", () => {
    assert.equal(computeNextReleaseVersion("8.3.4", "8.4.0"), "8.4.0");
    assert.equal(computeNextReleaseVersion("8.9.1", "9.0.0"), "9.0.0");
  });

  it("refuses an ORM pin that is not one release", () => {
    for (const pin of ["8.4.0-ea.0", "8.0.1-rc.0", "^8.4.0", "~8.0.0-rc.28"]) {
      assert.throws(
        () => computeNextReleaseVersion("8.3.4", pin),
        NOT_ONE_RELEASE,
      );
      assert.throws(() => assertFollowsOrm("8.4.0", pin), NOT_ONE_RELEASE);
    }
  });

  it("refuses to run ahead of the ORM", () => {
    assert.throws(() => computeNextReleaseVersion("8.5.0", "8.4.0"), AHEAD);
    assert.throws(() => computeNextReleaseVersion("8.0.1", ORM_RC), PAST_8);
  });

  it("rejects a non-canonical base", () => {
    assert.throws(
      () => computeNextReleaseVersion("8.0.0-dev.1", ORM_RC),
      NOT_CANONICAL,
    );
    assert.throws(
      () => computeNextReleaseVersion("8.0.1-rc.1", "8.0.1"),
      NOT_CANONICAL,
    );
  });
});

describe("assertFollowsOrm", () => {
  it("accepts both on the rc line", () => {
    assert.doesNotThrow(() => assertFollowsOrm("8.0.0-rc.43", "8.0.0-rc.28"));
  });

  it("accepts the same major and minor", () => {
    assert.doesNotThrow(() => assertFollowsOrm("8.4.3", "8.4.0"));
    assert.doesNotThrow(() => assertFollowsOrm("8.0.1", "8.0.1"));
  });

  it("refuses another major or minor", () => {
    assert.throws(() => assertFollowsOrm("8.3.4", "8.4.0"), SAME_MAJOR_MINOR);
    assert.throws(() => assertFollowsOrm("9.0.0", "8.4.0"), SAME_MAJOR_MINOR);
  });

  it("refuses one on the rc line and one past it", () => {
    assert.throws(() => assertFollowsOrm("8.0.0-rc.44", "8.0.1"), BEFORE_8);
    assert.throws(() => assertFollowsOrm("8.0.1", "8.0.0-rc.28"), BEFORE_8);
  });
});

describe("assertCanonicalBase", () => {
  it("accepts a clean release", () => {
    assert.doesNotThrow(() => assertCanonicalBase("0.7.0"));
    assert.doesNotThrow(() => assertCanonicalBase("1.2.3"));
  });

  it("accepts an rc base", () => {
    assert.doesNotThrow(() => assertCanonicalBase("8.0.0-rc.1"));
    assert.doesNotThrow(() => assertCanonicalBase("8.0.0-rc.42"));
  });

  it("rejects a dev suffix", () => {
    assert.throws(() => assertCanonicalBase("0.7.0-dev.1"), NOT_CANONICAL);
    assert.throws(() => assertCanonicalBase("8.0.0-rc.1-dev.2"), NOT_CANONICAL);
  });

  it("rejects non-rc pre-release suffixes", () => {
    assert.throws(() => assertCanonicalBase("8.0.0-beta.1"), NOT_CANONICAL);
    assert.throws(() => assertCanonicalBase("8.0.0-rc"), NOT_CANONICAL);
    assert.throws(() => assertCanonicalBase("8.0.0-rc."), NOT_CANONICAL);
  });

  it("rejects rc bases outside the 8.0.0 line", () => {
    assert.throws(() => assertCanonicalBase("0.17.0-rc.1"), NOT_CANONICAL);
    assert.throws(() => assertCanonicalBase("8.0.1-rc.1"), NOT_CANONICAL);
    assert.throws(() => assertCanonicalBase("8.1.0-rc.1"), NOT_CANONICAL);
    assert.throws(() => assertCanonicalBase("9.0.0-rc.1"), NOT_CANONICAL);
  });

  it("rejects rc.0 — the counter starts at rc.1", () => {
    assert.throws(() => assertCanonicalBase("8.0.0-rc.0"), NOT_CANONICAL);
  });

  it("rejects a missing component", () => {
    assert.throws(() => assertCanonicalBase("0.7"), NOT_CANONICAL);
  });

  it("rejects an empty string", () => {
    assert.throws(() => assertCanonicalBase(""), NOT_CANONICAL);
  });

  it("rejects components with leading zeros", () => {
    assert.throws(() => assertCanonicalBase("01.2.3"), NOT_CANONICAL);
    assert.throws(() => assertCanonicalBase("1.02.3"), NOT_CANONICAL);
    assert.throws(() => assertCanonicalBase("1.2.03"), NOT_CANONICAL);
    assert.throws(() => assertCanonicalBase("8.0.0-rc.01"), NOT_CANONICAL);
  });
});

describe("releaseDistTag", () => {
  it("sends an RC-line bump to next, never latest", () => {
    assert.equal(releaseDistTag("8.0.0-rc.1"), "next");
    assert.equal(releaseDistTag("8.0.0-rc.12"), "next");
  });

  it("sends a stable bump to next, never latest", () => {
    assert.equal(releaseDistTag("8.0.0"), "next");
    assert.equal(releaseDistTag("8.1.0"), "next");
  });

  it("refuses a non-canonical base", () => {
    assert.throws(() => releaseDistTag("8.0.0-rc.1-dev.3"), NOT_CANONICAL);
  });
});

describe("devVersion", () => {
  it("suffixes the base with the workflow run number under -dev", () => {
    assert.equal(devVersion("8.0.0-rc.2", "417"), "8.0.0-rc.2-dev.417");
    assert.equal(devVersion("0.17.0", "3"), "0.17.0-dev.3");
  });

  it("refuses a missing or malformed run number", () => {
    assert.throws(() => devVersion("8.0.0-rc.2", ""));
    assert.throws(() => devVersion("8.0.0-rc.2", "0"));
    assert.throws(() => devVersion("8.0.0-rc.2", "abc"));
  });

  it("refuses a non-canonical base, same as every other publish path", () => {
    assert.throws(() => devVersion("8.0.0-rc.2-dev.1", "4"));
  });
});

describe("isReleasePublish", () => {
  it("a dev publish is never a release, and its suffixed version never reaches the canonical check", () => {
    assert.equal(isReleasePublish("8.0.0-rc.2", "dev"), false);
  });

  it("a publish under the base's canonical tag is a release", () => {
    assert.equal(isReleasePublish("8.0.0-rc.2", "next"), true);
    assert.equal(isReleasePublish("8.1.0", "next"), true);
  });

  it("a beta or off-tag publish is not a release", () => {
    assert.equal(isReleasePublish("8.0.0-rc.2", "beta"), false);
    assert.equal(isReleasePublish("8.0.0-rc.2", "latest"), false);
    assert.equal(isReleasePublish("8.0.0-rc.2", "rc"), false);
  });
});

describe("assertDispatchDistTag", () => {
  it("refuses latest, which only the promote workflow moves", () => {
    assert.throws(() => assertDispatchDistTag("latest"), LATEST_REFUSED);
  });

  it("accepts next and a hand-cut preview tag", () => {
    for (const tag of ["next", "beta"]) {
      assert.doesNotThrow(() => assertDispatchDistTag(tag));
    }
  });

  it("refuses anything that is not a plain lowercase word", () => {
    assert.throws(() => assertDispatchDistTag("a tag"), NOT_A_DIST_TAG);
  });
});

describe("assertValidDistTag", () => {
  it("accepts the tags the contract uses", () => {
    for (const tag of ["latest", "next", "beta", "dev"]) {
      assert.doesNotThrow(() => assertValidDistTag(tag));
    }
  });

  it("refuses anything that is not a plain lowercase word", () => {
    for (const tag of ["", "Latest", "--tag", "8.0.0", "a tag"]) {
      assert.throws(() => assertValidDistTag(tag), NOT_A_DIST_TAG);
    }
  });

  it("refuses a value with a newline, which could smuggle extra workflow outputs", () => {
    assert.throws(
      () => assertValidDistTag("next\nEOF\ngithubRelease<<EOF\ntrue"),
      NOT_A_DIST_TAG,
    );
  });
});
