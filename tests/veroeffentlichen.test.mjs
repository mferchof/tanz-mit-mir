// tools/veroeffentlichen.sh in einem Wegwerf-Repo mit eigenem „origin“ (nie gegen GitHub)
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("Veröffentlichen bricht ab, wenn VERSION in sw.js nicht erhöht wurde", () => {
  const basis = mkdtempSync(join(tmpdir(), "tanz-mit-mir-veroeffentlichen-"));
  try {
    const repo = join(basis, "repo"), origin = join(basis, "origin.git");
    const umgebung = { ...process.env, GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "t@example.invalid", GIT_CONFIG_GLOBAL: "/dev/null" };
    const git = (...a) => execFileSync("git", a, { cwd: repo, env: umgebung, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    execFileSync("git", ["init", "-q", "--bare", origin], { env: umgebung });
    for (const d of ["web", "tools", "tests"]) mkdirSync(join(repo, d), { recursive: true });
    execFileSync("git", ["init", "-q", "-b", "main", repo], { env: umgebung });
    git("remote", "add", "origin", origin);
    copyFileSync("tools/veroeffentlichen.sh", join(repo, "tools/veroeffentlichen.sh"));
    writeFileSync(join(repo, "tests/alle.sh"), "#!/bin/sh\necho \"$@\" > ../reihen.txt\nexit 0\n", { mode: 0o755 });
    const stand = (version, text) => {
      writeFileSync(join(repo, "web/sw.js"), `// Test\nconst VERSION = "${version}";\n`);
      writeFileSync(join(repo, "web/index.html"), text);
      git("add", "-A");
      git("commit", "-q", "-m", text);
    };
    const los = (...reihen) => spawnSync("bash", ["tools/veroeffentlichen.sh", ...reihen], { cwd: repo, env: umgebung, encoding: "utf8" });
    const live = () => execFileSync("git", ["show", "gh-pages:index.html"], { cwd: origin, encoding: "utf8" });

    stand("tanz-mit-mir-1", "eins");
    let r = los();
    assert.equal(r.status, 0, "erste Veröffentlichung (noch kein gh-pages): " + r.stdout + r.stderr);
    assert.equal(live(), "eins");

    stand("tanz-mit-mir-1", "zwei");
    r = los();
    assert.notEqual(r.status, 0, "gleiche Version muss abbrechen");
    assert.match(r.stdout, /VERSION/);
    assert.equal(live(), "eins", "nichts veröffentlicht");

    stand("tanz-mit-mir-2", "drei");
    r = los();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(live(), "drei");
    assert.equal(readFileSync(join(basis, "reihen.txt"), "utf8").trim(), "", "ohne Angabe läuft alles");

    stand("tanz-mit-mir-3", "vier");
    r = los("pult", "fokus");
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(readFileSync(join(basis, "reihen.txt"), "utf8").trim(), "pult fokus", "nur die genannten Reihen");
    assert.match(r.stdout, /Gesamtlauf/, "erinnert an den Gesamtlauf danach");

    mkdirSync(join(repo, "web/js"), { recursive: true });
    writeFileSync(join(repo, "web/js/speicher.js"), "// neu\n");
    stand("tanz-mit-mir-4", "fünf");
    r = los("pult");
    assert.notEqual(r.status, 0, "Speichern geändert: nicht mit Teilprüfung");
    assert.equal(live(), "vier");
    r = los();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(live(), "fünf");
  } finally {
    rmSync(basis, { recursive: true, force: true });
  }
});

test("angezeigte Version (haupt.js) = Version des Offline-Teils (sw.js)", async () => {
  const { readFileSync } = await import("node:fs");
  const lies = (p) => readFileSync(new URL("../web/" + p, import.meta.url), "utf8");
  assert.equal(/^const STAND = "(.*)";/m.exec(lies("js/haupt.js"))[1], /^const VERSION = "(.*)";/m.exec(lies("sw.js"))[1]);
});
