import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

function load(path, imports = {}) {
  const source = readFileSync(new URL(path, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } });
  const exports = {};
  new Function("exports", "require", outputText)(exports, (name) => {
    assert.ok(imports[name], `Unexpected import: ${name}`);
    return imports[name];
  });
  return exports;
}

const { journalSessions, journalDayEntries, journalTotals, hasRunningSession } = load("../src/lib/work-journal.ts", {
  "@/lib/task-time-sessions": load("../src/lib/task-time-sessions.ts"),
});

const hour = 3_600_000;
const minute = 60_000;
const rec = (id, type, at, actorId, detailId = "initial") => ({
  id,
  type,
  at: `${at}+07:00`,
  ...(actorId ? { actorId } : {}),
  ...(detailId === null ? {} : { detailId }),
});
const task = (id, records, extras = {}) => ({
  id,
  title: id,
  workTitle: `Work ${id}`,
  projectName: `Project ${id}`,
  records,
  assigneeIds: ["primary"],
  ...extras,
});

test("journalSessions opens one session per start, groups by detail and attributes the starter", () => {
  const now = Date.parse("2026-10-18T09:30:00+07:00");
  const sessions = journalSessions([
    task("t1", [
      rec("s1", "start", "2026-10-18T08:00:00", "alice", "a"),
      rec("p1", "pause", "2026-10-18T08:30:00", "alice", "a"),
      rec("s2", "start", "2026-10-18T09:00:00", "bob", "a"),
      rec("bad", "start", "not-a-date", "bob", "a"),
      rec("s3", "start", "2026-10-18T08:00:00", "alice", "b"),
      rec("e3", "end", "2026-10-18T09:00:00", "alice", "b"),
      rec("l1", "start", "2026-10-18T07:00:00", null, null),
      rec("l2", "end", "2026-10-18T07:20:00", null, null),
    ]),
  ], now);
  sessions.sort((a, b) => a.id.localeCompare(b.id));
  assert.deepEqual(sessions.map((s) => [s.id, s.detailId, s.actorId, s.employeeId, s.running, s.canEnd]), [
    ["l1", "", undefined, "primary", false, false],
    ["s1", "a", "alice", "alice", false, false],
    ["s2", "a", "bob", "bob", true, true],
    ["s3", "b", "alice", "alice", false, false],
  ]);
  assert.equal(sessions.find((s) => s.id === "s1").endedAt, "2026-10-18T08:30:00+07:00");
});

test("journalDayEntries clips overnight and running sessions to the Vietnam calendar day", () => {
  const tasks = [
    task("t1", [
      rec("s1", "start", "2026-10-17T23:30:00", "alice"),
      rec("e1", "end", "2026-10-18T01:15:00", "alice"),
      rec("s2", "start", "2026-10-18T08:00:00", "bob", "d2"),
    ]),
    task("t2", [
      rec("s3", "start", "2026-10-16T08:00:00", "alice"),
      rec("e3", "end", "2026-10-16T09:00:00", "alice"),
    ]),
  ];
  const now = Date.parse("2026-10-18T08:45:00+07:00");

  const entries18 = journalDayEntries(tasks, "2026-10-18", now);
  assert.deepEqual(entries18.map((e) => [e.id, e.duration, e.running, e.canEnd]), [
    ["s2", 45 * minute, true, true],
    ["s1", 75 * minute, false, false],
  ]);
  assert.equal(entries18[1].intervalStart, Date.parse("2026-10-18T00:00:00+07:00"));
  assert.equal(entries18[1].intervalEnd, Date.parse("2026-10-18T01:15:00+07:00"));

  assert.deepEqual(journalDayEntries(tasks, "2026-10-17", now).map((e) => [e.id, e.duration]), [["s1", 30 * minute]]);
  assert.deepEqual(journalDayEntries(tasks, "2026-10-16", now).map((e) => [e.id, e.duration]), [["s3", hour]]);
  assert.deepEqual(journalDayEntries(tasks, "2026-10-19", now), []);
  assert.deepEqual(journalDayEntries(tasks, "bad-date", now), []);
});

test("journalTotals sums sessions and merges overlaps per employee", () => {
  const entries = journalDayEntries([
    task("t1", [
      rec("a1", "start", "2026-10-18T08:00:00", "alice", "d1"),
      rec("a2", "end", "2026-10-18T09:00:00", "alice", "d1"),
      rec("b1", "start", "2026-10-18T08:30:00", "alice", "d2"),
      rec("b2", "end", "2026-10-18T10:00:00", "alice", "d2"),
      rec("c1", "start", "2026-10-18T09:00:00", "bob", "d3"),
      rec("c2", "end", "2026-10-18T09:30:00", "bob", "d3"),
    ]),
  ], "2026-10-18", Date.parse("2026-10-19T00:00:00+07:00"));
  const totals = journalTotals(entries);
  assert.equal(totals.duration, 3 * hour);
  assert.equal(totals.actualDuration, 2.5 * hour);
  assert.deepEqual(journalTotals([]), { duration: 0, actualDuration: 0 });
});

test("hasRunningSession checks the latest record of each detail", () => {
  assert.equal(hasRunningSession([]), false);
  assert.equal(hasRunningSession([task("t1", [
    rec("s1", "start", "2026-10-18T08:00:00", "alice"),
    rec("p1", "pause", "2026-10-18T08:30:00", "alice"),
  ])]), false);
  assert.equal(hasRunningSession([
    task("t1", [
      rec("s1", "start", "2026-10-18T08:00:00", "alice"),
      rec("p1", "pause", "2026-10-18T08:30:00", "alice"),
    ]),
    task("t2", [rec("s2", "start", "2026-10-18T08:00:00", "bob")]),
  ]), true);
  assert.equal(hasRunningSession([task("t1", [
    rec("s1", "start", "2026-10-18T08:00:00", "alice", "d1"),
    rec("s2", "start", "2026-10-18T08:00:00", "alice", "d2"),
    rec("e1", "end", "2026-10-18T08:10:00", "alice", "d1"),
    rec("e2", "end", "2026-10-18T08:20:00", "alice", "d2"),
  ])]), false);
  assert.equal(hasRunningSession([task("t1", [
    rec("s1", "start", "2026-10-18T08:00:00", "alice"),
    rec("bad", "start", "invalid", "alice"),
  ])]), true);
});
