"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ChevronLeft, ChevronRight, Plus, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/Button";
import type { WorkJournalData, WorkJournalTask } from "@/lib/daily-work";
import { formatSessionDuration } from "@/lib/task-time-sessions";
import { hasRunningSession, journalDayEntries, journalTotals, type JournalDayEntry } from "@/lib/work-journal";
import { APP_TIME_ZONE, getAppDateKey } from "@/lib/utils";
import { apiClient } from "@/services/api-client";
import { subtaskService } from "@/services/subtask-service";
import type { SubtaskTimeRecord } from "@/types/subtask";

const dateTime = new Intl.DateTimeFormat("vi-VN", {
  timeZone: APP_TIME_ZONE,
  dateStyle: "short",
  timeStyle: "medium",
});
const fieldClass = "rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm";
const VN_OFFSET_MS = 7 * 3_600_000;
const MODES = [
  { id: "now", label: "Bắt đầu ngay" },
  { id: "manual", label: "Nhập thời gian" },
] as const;

function toLocalInput(ms: number): string {
  return new Date(ms + VN_OFFSET_MS).toISOString().slice(0, 16);
}

function fromLocalInput(value: string): number {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value) ? Date.parse(`${value.slice(0, 16)}:00+07:00`) : NaN;
}

function dayKeyOf(ms: number): string {
  return new Date(ms + VN_OFFSET_MS).toISOString().slice(0, 10);
}

function shiftDay(key: string, days: number): string {
  const [year, month, day] = key.split("-").map(Number);
  if (!year || !month || !day) return key;
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

function taskLabel(task: WorkJournalTask): string {
  return [task.projectName, task.workTitle, task.title].filter(Boolean).join(" / ");
}

function normalizeSearch(value: string): string {
  return value.toLowerCase().replace(/đ/g, "d").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

function defaultManualRange(dateKey: string, nowMs: number): { start: string; end: string } {
  if (dateKey === dayKeyOf(nowMs)) {
    const end = Math.floor(nowMs / 60_000) * 60_000;
    const start = Math.max(Date.parse(`${dateKey}T00:00:00+07:00`), end - 3_600_000);
    return { start: toLocalInput(start), end: toLocalInput(end) };
  }
  return { start: `${dateKey}T08:00`, end: `${dateKey}T09:00` };
}

function fullDuration(entry: JournalDayEntry, now: number): number {
  const started = Date.parse(entry.startedAt);
  const ended = entry.endedAt ? Date.parse(entry.endedAt) : now;
  return Number.isFinite(started) && Number.isFinite(ended) ? Math.max(0, ended - started) : 0;
}

export default function WorkJournalPage() {
  const [date, setDate] = useState(() => getAppDateKey());
  const [now, setNow] = useState(() => Date.now());
  const [data, setData] = useState<WorkJournalData>();
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [mode, setMode] = useState<"now" | "manual">("now");
  const [taskId, setTaskId] = useState("");
  const [detailIds, setDetailIds] = useState<string[]>([]);
  const [editedContent, setEditedContent] = useState<string | null>(null);
  const [taskQuery, setTaskQuery] = useState("");
  const [manualStart, setManualStart] = useState("");
  const [manualEnd, setManualEnd] = useState("");
  const [employee, setEmployee] = useState("all");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      setLoading(true);
      const today = getAppDateKey();
      try {
        const result = await apiClient.get<WorkJournalData>(`/daily-work?view=journal&start=${today}&end=${today}`, { signal: controller.signal });
        if (!controller.signal.aborted) setData(result);
      } catch (reason) {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Không tải được nhật ký.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [revision]);

  const tasks = data?.tasks ?? [];
  const hasRunning = hasRunningSession(tasks);

  useEffect(() => {
    if (!hasRunning) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [hasRunning]);

  const dayEntries = journalDayEntries(tasks, date, now)
    .filter((entry) => !data?.ownOnly || entry.employeeId === data.accountId);
  const employeeName = (id: string) => data?.employeeNames[id] || "Chưa xác định";
  const employees = [...new Map(dayEntries.map((entry) => [entry.employeeId, employeeName(entry.employeeId)])).entries()]
    .sort((a, b) => a[1].localeCompare(b[1], "vi"));
  const entries = dayEntries.filter((entry) => employee === "all" || entry.employeeId === employee);
  const totals = journalTotals(entries);

  const selected = tasks.find((task) => task.id === taskId);
  const detailOptions = Object.entries(selected?.detailTitles ?? {});
  const defaultContent = detailIds.map((id) =>
    selected?.detailDescriptions?.[id]?.trim() || selected?.detailTitles?.[id] || ""
  ).filter(Boolean).join("\n\n").slice(0, 10000);
  const workContent = editedContent ?? defaultContent;
  const query = normalizeSearch(taskQuery.trim());
  const taskOptions = tasks
    .filter((task) => !query || task.id === taskId || normalizeSearch(taskLabel(task)).includes(query))
    .sort((a, b) => taskLabel(a).localeCompare(taskLabel(b), "vi"));

  function openAdd() {
    setError("");
    setMode("now");
    setTaskQuery("");
    setTaskId("");
    setDetailIds([]);
    setEditedContent(null);
    const range = defaultManualRange(date, Date.now());
    setManualStart(range.start);
    setManualEnd(range.end);
    setAdding(true);
  }

  function applyRecords(id: string, records: SubtaskTimeRecord[]) {
    setData((current) => current && {
      ...current,
      tasks: current.tasks.map((task) => task.id === id
        ? { ...task, records: records.filter((entry) => !entry.detailId || Object.hasOwn(task.detailTitles ?? {}, entry.detailId)) }
        : task),
    });
  }

  function closeAdd() {
    setAdding(false);
    setTaskId("");
    setDetailIds([]);
    setEditedContent(null);
  }

  async function startNow() {
    if (saving || !taskId || !detailIds.length) return;
    setSaving(true);
    setError("");
    try {
      applyRecords(taskId, await subtaskService.startJournalSessions(taskId, detailIds, workContent));
      setNow(Date.now());
      setDate(getAppDateKey());
      closeAdd();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Không ghi nhận được thời gian.");
      setRevision((value) => value + 1);
    } finally {
      setSaving(false);
    }
  }

  async function saveManual() {
    if (saving || !taskId || !detailIds.length) return;
    const startMs = fromLocalInput(manualStart);
    const endMs = fromLocalInput(manualEnd);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
      setError("Vui lòng nhập đủ thời gian bắt đầu và kết thúc.");
      return;
    }
    if (endMs <= startMs) {
      setError("Thời gian kết thúc phải sau thời gian bắt đầu.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      applyRecords(taskId, await subtaskService.startJournalSessions(taskId, detailIds, workContent, {
        at: new Date(startMs).toISOString(),
        endedAt: new Date(endMs).toISOString(),
      }));
      setNow(Date.now());
      setDate(dayKeyOf(startMs));
      closeAdd();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Không lưu được phiên làm việc.");
      setRevision((value) => value + 1);
    } finally {
      setSaving(false);
    }
  }

  async function endEntry(entry: JournalDayEntry) {
    if (saving || !entry.detailId) return;
    setSaving(true);
    setError("");
    try {
      applyRecords(entry.task.id, await subtaskService.appendTimeRecord(entry.task.id, "end", entry.detailId));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Không ghi nhận được thời gian.");
      setRevision((value) => value + 1);
    } finally {
      setSaving(false);
    }
  }

  const hasData = Boolean(data);
  const summary = [
    { label: "Số phiên", value: hasData ? String(entries.length) : "—", tone: "text-gray-900" },
    { label: "Tổng thời lượng", value: hasData ? formatSessionDuration(totals.duration) : "—", tone: "text-violet-700" },
    { label: "Tổng thời gian thực tế", value: hasData ? formatSessionDuration(totals.actualDuration) : "—", tone: "text-emerald-700" },
  ];

  return (
    <div className="h-full overflow-y-auto bg-gray-50 p-4 md:p-6">
      <div className="mx-auto max-w-7xl space-y-4">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold text-gray-900">Nhật ký công việc</h1>
            <p className="mt-1 text-sm text-gray-500">Các phiên làm việc thực tế theo ngày, ghi theo nhân sự và chi tiết Task.</p>
          </div>
          <Button disabled={!data || loading || saving || adding} onClick={openAdd}>
            <Plus className="h-4 w-4" /> Thêm mới
          </Button>
        </header>

        <div className="flex flex-wrap items-end gap-3 rounded-xl border border-gray-200 bg-white p-4">
          <div className="flex flex-wrap items-end gap-2">
            <Button type="button" variant="secondary" size="sm" aria-label="Ngày trước" onClick={() => setDate((current) => shiftDay(current, -1))}>
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <label className="flex flex-col gap-1 text-sm text-gray-600">
              Ngày <input className={fieldClass} type="date" value={date} onChange={(event) => event.target.value && setDate(event.target.value)} />
            </label>
            <Button type="button" variant="secondary" size="sm" aria-label="Ngày sau" onClick={() => setDate((current) => shiftDay(current, 1))}>
              <ChevronRight className="h-4 w-4" />
            </Button>
            <Button type="button" variant="secondary" onClick={() => setDate(getAppDateKey())}>Hôm nay</Button>
          </div>
          {data && !data.ownOnly && (
            <label className="flex min-w-48 flex-col gap-1 text-sm text-gray-600">
              Nhân sự
              <select className={fieldClass} value={employee} onChange={(event) => setEmployee(event.target.value)}>
                <option value="all">Tất cả nhân sự</option>
                {employee !== "all" && !employees.some(([id]) => id === employee) && <option value={employee}>Nhân sự đã chọn (không có dữ liệu)</option>}
                {employees.map(([id, name]) => <option key={id || "unknown"} value={id}>{name}</option>)}
              </select>
            </label>
          )}
          <Button type="button" variant="secondary" className="ml-auto" disabled={saving} onClick={() => { setError(""); setRevision((value) => value + 1); }}>
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} /> Làm mới
          </Button>
        </div>

        {adding && (
          <form className="space-y-3 rounded-xl border border-gray-200 bg-white p-4" onSubmit={(event) => {
            event.preventDefault();
            void (mode === "manual" ? saveManual() : startNow());
          }}>
            <div className="flex flex-wrap gap-2" role="group" aria-label="Hình thức ghi nhận">
              {MODES.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={mode === item.id}
                  disabled={saving}
                  onClick={() => { setError(""); setMode(item.id); }}
                  className={`rounded-lg border px-3 py-1.5 text-sm font-medium transition disabled:opacity-50 ${mode === item.id ? "border-violet-300 bg-violet-50 text-violet-700" : "border-gray-200 bg-white text-gray-600 hover:bg-gray-50"}`}
                >
                  {item.label}
                </button>
              ))}
            </div>
            <div className="grid gap-3 md:grid-cols-3">
              <label className="flex flex-col gap-1 text-sm text-gray-600">
                Tìm Task
                <input className={fieldClass} type="search" placeholder="Tên task, công việc, dự án…" value={taskQuery} disabled={saving} onChange={(event) => setTaskQuery(event.target.value)} />
              </label>
              <label className="flex flex-col gap-1 text-sm text-gray-600">
                Task
                <select required className={fieldClass} value={taskId} disabled={saving} onChange={(event) => {
                  const id = event.target.value;
                  setTaskId(id);
                  const details = tasks.find((task) => task.id === id)?.detailTitles ?? {};
                  setDetailIds(Object.keys(details).slice(0, 1));
                  setEditedContent(null);
                }}>
                  <option value="">{taskOptions.length === 0 && query ? "Không tìm thấy Task" : "Chọn Task"}</option>
                  {taskOptions.map((task) => <option key={task.id} value={task.id}>{taskLabel(task)}</option>)}
                </select>
              </label>
              <fieldset className="min-w-0 text-sm text-gray-600" disabled={saving || !taskId}>
                <legend className="mb-1">Chi tiết Task</legend>
                <div className="max-h-36 space-y-2 overflow-y-auto rounded-lg border border-gray-200 px-3 py-2">
                  {detailOptions.length === 0 && <p>{taskId ? "Task chưa có chi tiết" : "Chọn Task để xem chi tiết"}</p>}
                  {detailOptions.map(([id, title]) => (
                    <label key={id} className="flex items-start gap-2">
                      <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0" checked={detailIds.includes(id)} onChange={(event) => {
                        const checked = event.target.checked;
                        setDetailIds((ids) => checked ? [...ids, id] : ids.filter((value) => value !== id));
                      }} />
                      <span className="min-w-0 break-words">{title}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
            </div>
            <label className="flex flex-col gap-1 text-sm text-gray-600">
              Nội dung công việc
              <textarea className={fieldClass} rows={3} maxLength={10000} value={workContent} disabled={saving || !taskId}
                onChange={(event) => setEditedContent(event.target.value)} />
            </label>
            {mode === "manual" && (
              <div className="grid gap-3 sm:grid-cols-2 xl:max-w-2xl">
                <label className="flex flex-col gap-1 text-sm text-gray-600">
                  Bắt đầu
                  <input required className={fieldClass} type="datetime-local" value={manualStart} max={manualEnd || undefined} disabled={saving} onChange={(event) => setManualStart(event.target.value)} />
                </label>
                <label className="flex flex-col gap-1 text-sm text-gray-600">
                  Kết thúc
                  <input required className={fieldClass} type="datetime-local" value={manualEnd} min={manualStart || undefined} disabled={saving} onChange={(event) => setManualEnd(event.target.value)} />
                </label>
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={saving || !taskId || !detailIds.length}>{mode === "manual" ? "Lưu phiên" : "Bắt đầu"}</Button>
              <Button type="button" variant="secondary" disabled={saving} onClick={closeAdd}>Hủy</Button>
            </div>
          </form>
        )}

        {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p>}

        <div className="grid gap-3 sm:grid-cols-3">
          {summary.map((item) => (
            <div key={item.label} className="rounded-xl border border-gray-200 bg-white p-4">
              <p className="text-xs font-medium uppercase tracking-wide text-gray-500">{item.label}</p>
              <p className={`mt-1 text-2xl font-semibold tabular-nums ${item.tone}`}>{item.value}</p>
            </div>
          ))}
        </div>

        <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white" aria-busy={loading}>
          <table className="w-full min-w-[960px] text-left text-sm">
            <caption className="sr-only">Nhật ký phiên làm việc theo ngày</caption>
            <thead className="border-b border-gray-200 bg-gray-50 text-gray-600">
              <tr className="whitespace-nowrap">
                {["Nhân sự", "Dự án", "Công việc", "Task", "Nội dung công việc", "Bắt đầu", "Kết thúc", "Thời lượng", "Thao tác"].map((label) => (
                  <th key={label} scope="col" className="px-4 py-3">{label}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {entries.map((entry) => {
                const canEnd = entry.running && entry.canEnd && Boolean(entry.detailId) && entry.employeeId === data?.accountId;
                const elapsed = fullDuration(entry, now);
                const clipped = elapsed > entry.duration;
                return (
                  <tr key={`${entry.task.id}:${entry.id}`} className="[&>td]:px-4 [&>td]:py-3">
                    <td>{employeeName(entry.employeeId)}</td>
                    <td>{entry.task.projectName || "—"}</td>
                    <td>{entry.task.workTitle || "—"}</td>
                    <td>
                      <Link className="font-medium text-brand-700 hover:underline" href={`/quan-ly-cong-viec/danh-sach-task/${entry.task.id}`}>{entry.task.title}</Link>
                      {entry.detailId && <div className="text-xs text-gray-500">{entry.task.detailTitles?.[entry.detailId]}</div>}
                    </td>
                    <td className="min-w-48 max-w-sm whitespace-pre-wrap break-words">{entry.workContent ?? entry.task.detailTitles?.[entry.detailId] ?? "—"}</td>
                    <td className="whitespace-nowrap">{dateTime.format(new Date(entry.startedAt))}</td>
                    <td className="whitespace-nowrap">
                      {entry.endedAt ? dateTime.format(new Date(entry.endedAt)) : (
                        <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700">
                          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" aria-hidden="true" />Đang làm
                        </span>
                      )}
                    </td>
                    <td className="tabular-nums" title={clipped ? `Thời lượng cả phiên: ${formatSessionDuration(elapsed)}` : undefined}>
                      {formatSessionDuration(entry.duration)}
                      {clipped && <span className="ml-1 text-xs text-gray-400" title="Phiên kéo dài qua ngày đang xem">*</span>}
                    </td>
                    <td>
                      {canEnd && (
                        <Button size="sm" variant="secondary" disabled={saving} onClick={() => void endEntry(entry)}>Kết thúc</Button>
                      )}
                    </td>
                  </tr>
                );
              })}
              {entries.length === 0 && (
                <tr><td colSpan={9} className="p-8 text-center text-gray-500">
                  {data ? "Chưa có phiên làm việc trong ngày này." : error ? "Không tải được nhật ký." : "Đang tải nhật ký…"}
                </td></tr>
              )}
            </tbody>
          </table>
        </div>

        <p className="text-xs leading-5 text-gray-500">
          Mỗi dòng là một phiên làm việc (bắt đầu → kết thúc/tạm dừng) của một chi tiết Task. Thời lượng tính theo ngày đang xem (giờ Việt Nam); phiên qua nửa đêm được chia theo ngày và đánh dấu *. Tổng thời gian thực tế gộp các phiên trùng nhau của cùng một nhân sự. Nhập thời gian cho phép ghi bù phiên đã hoàn thành. Chỉ nhân sự đã bắt đầu phiên mới kết thúc được phiên đang chạy.
        </p>
      </div>
    </div>
  );
}
