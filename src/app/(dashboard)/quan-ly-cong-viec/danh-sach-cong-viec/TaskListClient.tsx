"use client";

import { useEffect, useMemo, useOptimistic, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import {
  AlertTriangle,
  ArrowLeft,
  Download,
  LayoutGrid,
  FolderOpen,
  ListTree,
  Plus,
  Search,
  Table as TableIcon,
  Trash2,
  ListChecks,
} from "lucide-react";
import { projectService } from "@/services/project-service";
import { taskService, type TaskFilters, type TaskPage as TaskPageResult } from "@/services/task-service";
import type { ProjectDirectoryItem, ProjectMember } from "@/types/project";
import type { AccountRole } from "@/types/account";
import type { WorkTask, WorkTaskDirectoryItem, WorkTaskInput, TaskPriority, TaskStatus } from "@/types/task";
import { isTaskOverdue, TASK_PRIORITY_OPTIONS, TASK_STATUS_OPTIONS } from "@/types/task";
import { Button } from "@/components/ui/Button";
import { FilterSelect } from "@/components/ui/FilterSelect";
import { SearchableFilterSelect } from "@/components/ui/SearchableFilterSelect";
import { MemberFilterMultiSelect } from "@/components/ui/MemberFilterMultiSelect";
import { EmptyState } from "@/components/ui/EmptyState";
import { ErrorState } from "@/components/ui/ErrorState";
import { TableSkeleton } from "@/components/ui/Skeleton";
import { TaskTable, buildTaskGroups } from "@/components/tasks/TaskTable";
import { TaskCard } from "@/components/tasks/TaskCard";
import { ModalLoadingFallback } from "@/components/ui/ModalLoadingFallback";
import { ListPaginationFooter } from "@/components/ui/ListPaginationFooter";
import { cn, formatDateVN } from "@/lib/utils";
import { useFeedback } from "@/components/ui/FeedbackProvider";
import { getErrorMessage } from "@/lib/errors";
import { exportTablePdf } from "@/lib/pdf-export";
import { useSessionQuery } from "@/hooks/useSessionQuery";
import { useSessionDataCache } from "@/components/providers/SessionDataCacheProvider";
import { buildCacheKey } from "@/lib/client-cache/session-data-cache";
import { CACHE_TTL } from "@/lib/client-cache/ttl";
import { CACHE_RESOURCE } from "@/lib/client-cache/resources";

const TaskFormModal = dynamic(
  () => import("@/components/tasks/TaskFormModal").then((mod) => mod.TaskFormModal),
  { ssr: false, loading: () => <ModalLoadingFallback /> }
);

const EMPTY_PROJECTS: ProjectDirectoryItem[] = [];
const EMPTY_MEMBERS: ProjectMember[] = [];
const EMPTY_TASKS: WorkTask[] = [];
const EMPTY_TASK_DIRECTORY: WorkTaskDirectoryItem[] = [];

type ViewMode = "table" | "grid";
type FormModalState = { mode: "create" } | { mode: "edit"; task: WorkTask } | null;
type TaskOptimisticAction = { task: WorkTask; visible: boolean; insert: boolean };

interface TaskListClientProps {
  accountId: string;
  accountRole: AccountRole;
  initialTasks: TaskPageResult;
  initialProjects?: ProjectDirectoryItem[];
  initialMembers?: ProjectMember[];
  initialDependencyTasks?: WorkTaskDirectoryItem[];
}

function matchesTaskFilters(task: WorkTask, filters: TaskFilters): boolean {
  const term = filters.search?.trim().toLocaleLowerCase();
  if (term && !task.title.toLocaleLowerCase().includes(term)) return false;
  if (filters.projectId && task.projectId !== filters.projectId) return false;
  if (filters.assigneeIds?.length && !task.assignees.some((assignee) => filters.assigneeIds!.includes(assignee.id))) {
    return false;
  }
  if (filters.priority && task.priority !== filters.priority) return false;
  if (filters.status && task.status !== filters.status) return false;
  return !filters.overdueOnly || isTaskOverdue(task);
}

function buildOptimisticTask(
  input: WorkTaskInput,
  members: ProjectMember[],
  existing?: WorkTask
): WorkTask {
  const membersById = new Map(members.map((member) => [member.id, member]));
  const assignees = input.assigneeIds
    .map((id) => membersById.get(id))
    .filter((member): member is ProjectMember => Boolean(member));

  return {
    id: existing?.id ?? `optimistic-task-${crypto.randomUUID()}`,
    title: input.title,
    description: input.description,
    createdAt: existing?.createdAt ?? new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    projectId: input.projectId,
    assigneeId: assignees[0]?.id ?? input.assigneeIds[0],
    assignees,
    status: input.status,
    priority: input.priority,
    startDate: input.startDate,
    dueDate: input.dueDate,
    progress: input.progress,
    tags: input.tags,
    dependsOnTaskId: input.dependsOnTaskId,
    files: input.files,
    links: input.links,
    images: input.images,
  };
}

export function TaskListClient({
  accountId,
  accountRole,
  initialTasks,
  initialProjects,
  initialMembers,
  initialDependencyTasks,
}: TaskListClientProps) {
  const router = useRouter();
  const { confirm, notify } = useFeedback();
  const cache = useSessionDataCache();
  const isMember = accountRole === "member";
  const readOnly = isMember;

  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [projectId, setProjectId] = useState("");
  const [assigneeIds, setAssigneeIds] = useState<string[]>([]);
  const [priority, setPriority] = useState<TaskPriority | "">("");
  const [status, setStatus] = useState<TaskStatus | "">("");
  const [overdueOnly, setOverdueOnly] = useState(false);

  const [viewMode, setViewMode] = useState<ViewMode>("table");
  const [grouped, setGrouped] = useState(true);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [formModal, setFormModal] = useState<FormModalState>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const deleteInProgress = useRef(false);
  const [pageSize, setPageSize] = useState(50);
  const [page, setPage] = useState(1);
  const [, startTransition] = useTransition();

  function currentFilters(): TaskFilters {
    return {
      search,
      projectId: projectId || undefined,
      assigneeIds: assigneeIds.length > 0 ? assigneeIds : undefined,
      priority: priority || undefined,
      status: status || undefined,
      overdueOnly,
    };
  }

  const listKey = buildCacheKey({
    accountId,
    role: accountRole,
    resource: CACHE_RESOURCE.tasksList,
    filters: { search, projectId, assigneeIds, priority, status, overdueOnly },
    page,
    pageSize,
  });

  const {
    data: taskPage,
    status: listStatus,
    error: listError,
    refresh: refreshTasks,
    setData: setTaskPage,
  } = useSessionQuery<TaskPageResult>({
    key: listKey,
    fetcher: (signal) => taskService.getTasksPage({ ...currentFilters(), page, pageSize }, { signal }),
    ttl: CACHE_TTL.list,
    initialData: initialTasks,
  });

  const [lastLoadedTaskPage, setLastLoadedTaskPage] = useState(initialTasks);
  if (taskPage && taskPage !== lastLoadedTaskPage) {
    setLastLoadedTaskPage(taskPage);
  }
  const visibleTaskPage = taskPage ?? lastLoadedTaskPage;
  const tasks = visibleTaskPage?.items ?? EMPTY_TASKS;
  const total = visibleTaskPage?.total ?? 0;
  const loading = listStatus === "loading" && visibleTaskPage === undefined;
  const error = listStatus === "error" && visibleTaskPage === undefined;

  const directoryKeyBase = { accountId, role: accountRole };

  const projectsKey = buildCacheKey({ ...directoryKeyBase, resource: CACHE_RESOURCE.directoryProjects });
  const { data: projectsData, error: projectsError } = useSessionQuery<ProjectDirectoryItem[]>({
    key: projectsKey,
    fetcher: (signal) => projectService.getProjectDirectory({ signal }),
    ttl: CACHE_TTL.directory,
    initialData: initialProjects,
  });
  const projects = projectsData ?? EMPTY_PROJECTS;

  const membersKey = buildCacheKey({ ...directoryKeyBase, resource: CACHE_RESOURCE.directoryMembers });
  const { data: membersData, error: membersError } = useSessionQuery<ProjectMember[]>({
    key: membersKey,
    fetcher: (signal) => projectService.getDirectory({ signal }),
    ttl: CACHE_TTL.directory,
    initialData: initialMembers,
  });
  const members = membersData ?? EMPTY_MEMBERS;

  const dependencyKey = buildCacheKey({ ...directoryKeyBase, resource: CACHE_RESOURCE.directoryTasks });
  const { data: dependencyTasksData, setData: setDependencyTasks } = useSessionQuery<WorkTaskDirectoryItem[]>({
    key: dependencyKey,
    fetcher: (signal) => taskService.getTaskDirectory({ signal }),
    ttl: CACHE_TTL.directory,
    initialData: initialDependencyTasks,
  });
  const dependencyTasks = dependencyTasksData ?? EMPTY_TASK_DIRECTORY;

  const [optimisticTasks, addOptimisticTask] = useOptimistic(
    tasks,
    (current, action: TaskOptimisticAction) => {
      if (!action.visible) return current.filter((task) => task.id !== action.task.id);
      const exists = current.some((task) => task.id === action.task.id);
      if (exists) return current.map((task) => task.id === action.task.id ? action.task : task);
      return action.insert ? [action.task, ...current].slice(0, pageSize) : current;
    }
  );

  const projectsById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  const taskGroups = useMemo(() => buildTaskGroups(optimisticTasks, projectsById), [optimisticTasks, projectsById]);
  const membersById = useMemo(() => new Map(members.map((m) => [m.id, m])), [members]);

  useEffect(() => {
    if (!listError) return;
    notify({
      type: "error",
      title: "Không thể tải danh sách công việc",
      description: getErrorMessage(listError, "Vui lòng kiểm tra kết nối và thử lại."),
    });
  }, [listError, notify]);

  useEffect(() => {
    if (!projectsError && !membersError) return;
    notify({
      type: "error",
      title: "Không thể tải dữ liệu bộ lọc",
      description: getErrorMessage(projectsError ?? membersError, "Không thể tải dự án hoặc danh sách nhân sự."),
    });
  }, [projectsError, membersError, notify]);

  useEffect(() => {
    // Bộ lọc thay đổi thì quay về trang đầu để không rơi vào trang trống.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPage(1);
  }, [search, projectId, assigneeIds, priority, status, overdueOnly]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(searchInput);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  async function openEdit(task: WorkTask) {
    try {
      const full = await taskService.getTaskById(task.id);
      if (!full) throw new Error("Không tìm thấy công việc.");
      setFormModal({ mode: "edit", task: full });
    } catch (editError) {
      notify({
        type: "error",
        title: "Không thể mở công việc",
        description: getErrorMessage(editError, "Vui lòng thử lại."),
      });
    }
  }

  function toggleSelect(id: string) {
    if (optimisticTasks.some((task) => task.id === id && task.status === "done")) return;
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  }

  function toggleSelectAll() {
    const visibleIds = optimisticTasks
      .filter((task) => task.status !== "done")
      .map((task) => task.id);
    const allVisibleSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedIds.includes(id));
    setSelectedIds((current) =>
      allVisibleSelected
        ? current.filter((id) => !visibleIds.includes(id))
        : [...new Set([...current, ...visibleIds])]
    );
  }

  const selectedTasks = optimisticTasks.filter((task) => task.status !== "done" && selectedIds.includes(task.id));

  async function deleteTasks(tasks: WorkTask[]) {
    if (readOnly || deleteInProgress.current || tasks.length === 0) return;
    deleteInProgress.current = true;

    try {
      const subject = tasks.length === 1 ? `công việc “${tasks[0].title}”` : `${tasks.length} công việc`;
      const confirmed = await confirm({
        title: `Xóa ${subject}?`,
        description: "Các công việc được chọn và các Task trực thuộc sẽ bị xóa. Hành động này không thể hoàn tác.",
        confirmLabel: "Xác nhận xóa",
        tone: "danger",
      });
      if (!confirmed) return;

      const deletedIds = new Set<string>();
      const failures: string[] = [];
      for (const task of tasks) {
        setDeletingId(task.id);
        try {
          const deleted = await taskService.deleteTask(task.id);
          if (!deleted) throw new Error("Công việc không tồn tại hoặc đã được xóa trước đó.");
          deletedIds.add(task.id);
        } catch (error) {
          failures.push(`${task.title} — ${getErrorMessage(error, "Không thể xóa công việc.")}`);
        }
      }

      if (deletedIds.size > 0) {
        setTaskPage((previous) => ({
          items: (previous?.items ?? []).filter((item) => !deletedIds.has(item.id)),
          total: Math.max(0, (previous?.total ?? 0) - deletedIds.size),
        }));
        setDependencyTasks((previous) => (previous ?? []).filter((item) => !deletedIds.has(item.id)));
        setSelectedIds((current) => current.filter((id) => !deletedIds.has(id)));
      }
      cache.invalidate(CACHE_RESOURCE.tasksList, listKey);
      cache.invalidate(CACHE_RESOURCE.directoryTasks, dependencyKey);
      router.refresh();

      notify({
        type: failures.length > 0 ? "error" : "success",
        title: failures.length > 0
          ? `Đã xóa ${deletedIds.size}/${tasks.length} công việc`
          : `Đã xóa ${deletedIds.size} công việc`,
        description: failures.length > 0 ? failures.join("\n") : undefined,
      });
      if (failures.length > 0) await refreshTasks();
    } finally {
      setDeletingId(null);
      deleteInProgress.current = false;
    }
  }

  function handleDelete(task: WorkTask) {
    return deleteTasks([task]);
  }

  function saveTask(input: WorkTaskInput, idempotencyKey?: string): Promise<WorkTask> {
    if (readOnly) {
      return Promise.reject(new Error("Tài khoản nhân viên không có quyền lưu công việc."));
    }
    const existing = formModal?.mode === "edit" ? formModal.task : undefined;
    if (existing?.status === "done") {
      return Promise.reject(new Error("Công việc đã hoàn thành nên chỉ có thể xem."));
    }
    const filters = currentFilters();
    const optimisticTask = buildOptimisticTask(input, members, existing);
    const wasVisible = existing ? matchesTaskFilters(existing, filters) : false;
    const willBeVisible = matchesTaskFilters(optimisticTask, filters);

    return new Promise((resolve, reject) => {
      startTransition(async () => {
        addOptimisticTask({
          task: optimisticTask,
          visible: willBeVisible,
          insert: !existing && page === 1,
        });
        try {
          const saved = existing
            ? await taskService.updateTask(existing.id, input)
            : await taskService.createTask(input, { idempotencyKey });
          if (!saved) throw new Error("Không tìm thấy công việc để cập nhật.");

          const isVisible = matchesTaskFilters(saved, filters);
          const visibleSnapshot = tasks;
          setTaskPage((previous) => {
            const currentItems = previous?.items?.length ? previous.items : visibleSnapshot;
            const currentTotal = Math.max(previous?.total ?? 0, visibleSnapshot.length);
            let nextItems: WorkTask[];
            if (!isVisible) {
              nextItems = currentItems.filter((item) => item.id !== saved.id);
            } else {
              const exists = currentItems.some((item) => item.id === saved.id);
              nextItems = exists
                ? currentItems.map((item) => item.id === saved.id ? saved : item)
                : (!existing && page === 1 ? [saved, ...currentItems].slice(0, pageSize) : currentItems);
            }
            const totalDelta = wasVisible !== isVisible || (!existing && isVisible) ? (isVisible ? 1 : -1) : 0;
            return { items: nextItems, total: Math.max(0, currentTotal + totalDelta) };
          });
          setDependencyTasks((previous) => {
            const currentItems = previous ?? [];
            const exists = currentItems.some((item) => item.id === saved.id);
            return exists
              ? currentItems.map((item) => item.id === saved.id ? saved : item)
              : [saved, ...currentItems];
          });
          cache.invalidate(CACHE_RESOURCE.tasksList, listKey);
          cache.invalidate(CACHE_RESOURCE.directoryTasks, dependencyKey);
          resolve(saved);
        } catch (saveError) {
          reject(saveError);
        }
      });
    });
  }

  async function handleExportPdf() {
    try {
      const exportTasks = await taskService.getTasks(currentFilters());
      const rows = exportTasks.map((task) => [
        task.title,
        projectsById.get(task.projectId)?.name ?? "",
        membersById.get(task.assigneeId)?.name ?? "",
        formatDateVN(task.dueDate),
        `${task.progress}%`,
        TASK_PRIORITY_OPTIONS.find((o) => o.value === task.priority)?.label ?? "",
        TASK_STATUS_OPTIONS.find((o) => o.value === task.status)?.label ?? "",
      ]);
      await exportTablePdf({
        title: "Danh sách công việc",
        filename: "danh-sach-cong-viec.pdf",
        orientation: "landscape",
        columns: [
          { label: "Tên công việc", width: "*" }, { label: "Dự án", width: 95 },
          { label: "Người phụ trách", width: 75 }, { label: "Hạn", width: 55, alignment: "center" },
          { label: "Tiến độ", width: 45, alignment: "right" }, { label: "Ưu tiên", width: 50 },
          { label: "Trạng thái", width: 62 },
        ],
        rows,
      });
      notify({ type: "success", title: "Đã xuất danh sách công việc PDF", description: `${exportTasks.length} bản ghi đã được xuất.` });
    } catch (exportError) {
      notify({
        type: "error",
        title: "Xuất PDF thất bại",
        description: getErrorMessage(exportError, "Không thể tạo PDF danh sách công việc."),
      });
    }
  }

  return (
    <div className="flex h-full min-h-0 min-w-0 max-w-full flex-col overflow-hidden bg-white [contain:inline-size]">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-gray-100 px-3 py-2 xl:flex-nowrap">
        <button
          type="button"
          onClick={() => router.back()}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-gray-200 bg-white text-gray-500 hover:bg-gray-50"
          aria-label="Quay lại"
        >
          <ArrowLeft className="h-4 w-4" />
        </button>

        <div className="relative min-w-[180px] max-w-[525px] flex-1 xl:min-w-0">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
          <input
            type="search"
            value={searchInput}
            onChange={(event) => setSearchInput(event.target.value)}
            placeholder="Tìm công việc..."
            className="h-9 w-full rounded-lg border border-gray-200 bg-white pl-9 pr-3 text-xs text-gray-700 outline-none placeholder:text-gray-400 focus:border-brand-400 focus:ring-2 focus:ring-brand-100"
          />
        </div>

        <SearchableFilterSelect
          className="w-[110px] shrink-0 2xl:w-[130px]"
          label="Dự án"
          searchPlaceholder="Tìm dự án..."
          value={projectId}
          onChange={setProjectId}
          options={projects.map((p) => ({ value: p.id, label: p.name, sublabel: p.code }))}
        />
        {!isMember && (
          <MemberFilterMultiSelect
            className="w-[130px] shrink-0 2xl:w-[150px]"
            label="Người phụ trách"
            value={assigneeIds}
            onChange={setAssigneeIds}
            options={members}
          />
        )}
        <FilterSelect
          compact
          className="w-[112px] shrink-0 2xl:w-[124px]"
          label="Mức độ ưu tiên"
          value={priority}
          onChange={(value) => setPriority(value as TaskPriority | "")}
          options={TASK_PRIORITY_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
        />
        <FilterSelect
          compact
          className="w-[92px] shrink-0 2xl:w-[104px]"
          label="Trạng thái"
          value={status}
          onChange={(value) => setStatus(value as TaskStatus | "")}
          options={TASK_STATUS_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
        />
        <button
          type="button"
          onClick={() => setOverdueOnly((prev) => !prev)}
          className={cn(
            "flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 text-xs font-medium",
            overdueOnly ? "border-rose-300 bg-rose-50 text-rose-600" : "border-gray-200 bg-white text-gray-600 hover:bg-gray-50"
          )}
        >
          <AlertTriangle className="h-4 w-4" />
          Việc trễ hạn
        </button>

        <div className="ml-auto flex shrink-0 items-center gap-2">
          {!readOnly && viewMode === "table" && selectedTasks.length > 0 && (
            <Button size="sm" variant="danger" className="whitespace-nowrap" disabled={Boolean(deletingId)} onClick={() => void deleteTasks(selectedTasks)}>
              <Trash2 className="h-4 w-4" />
              {deletingId ? "Đang xóa..." : `Xóa đã chọn (${selectedTasks.length})`}
            </Button>
          )}
          {!readOnly && <Button size="sm" className="whitespace-nowrap px-2.5" onClick={() => setFormModal({ mode: "create" })}>
            <Plus className="h-4 w-4" />
            Thêm mới
          </Button>}
          <div className="flex overflow-hidden rounded-lg border border-gray-200 bg-white">
            <button
              type="button"
              onClick={() => setViewMode("table")}
              className={cn("flex h-9 w-9 items-center justify-center", viewMode === "table" ? "bg-gray-100 text-gray-700" : "text-gray-400 hover:bg-gray-50")}
              aria-label="Xem dạng bảng"
            >
              <TableIcon className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setViewMode("grid")}
              className={cn("flex h-9 w-9 items-center justify-center border-l border-gray-200", viewMode === "grid" ? "bg-gray-100 text-gray-700" : "text-gray-400 hover:bg-gray-50")}
              aria-label="Xem dạng lưới"
            >
              <LayoutGrid className="h-4 w-4" />
            </button>
          </div>
          <button
            type="button"
            onClick={() => setGrouped((current) => !current)}
            title="Nhóm theo dự án"
            aria-pressed={grouped}
            className={cn(
              "flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 text-xs font-medium transition-colors",
              grouped ? "border-violet-300 bg-violet-50 text-violet-700" : "border-gray-200 bg-white text-gray-600 hover:bg-gray-50"
            )}
          >
            <ListTree className="h-4 w-4" />
            <span className="hidden sm:inline">Nhóm</span>
          </button>
          <button
            type="button"
            onClick={() => void handleExportPdf()}
            title="Xuất PDF"
            disabled={total === 0}
            className="flex h-9 w-9 items-center justify-center rounded-lg border border-gray-200 bg-white text-gray-500 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
            aria-label="Xuất PDF"
          >
            <Download className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-white">
        <div className="account-table-scroll @container min-h-0 w-0 min-w-full flex-1 overflow-auto [contain:inline-size]">
        {loading ? (
          <TableSkeleton rows={5} />
        ) : error ? (
          <ErrorState onRetry={refreshTasks} />
        ) : optimisticTasks.length === 0 ? (
          <EmptyState
            icon={ListChecks}
            title="Không tìm thấy công việc nào"
            description="Thử thay đổi bộ lọc hoặc tạo công việc mới."
            action={readOnly ? undefined :
              <Button size="sm" onClick={() => setFormModal({ mode: "create" })}>
                <Plus className="h-4 w-4" />
                Thêm công việc
              </Button>
            }
          />
        ) : viewMode === "table" ? (
          <TaskTable
            tasks={optimisticTasks}
            grouped={grouped}
            hideProjectColumn={grouped}
            projectsById={projectsById}
            membersById={membersById}
            selectedIds={selectedIds}
            onToggleSelect={toggleSelect}
            onToggleSelectAll={toggleSelectAll}
            onEdit={(task) => void openEdit(task)}
            onDelete={handleDelete}
            deletingId={deletingId}
            readOnly={readOnly}
          />
        ) : (
          <div className={grouped ? "space-y-6 p-5" : "grid grid-cols-1 gap-4 p-5 sm:grid-cols-2 xl:grid-cols-3"}>
            {grouped ? taskGroups.map((group) => (
              <section key={group.key} className="space-y-3">
                <h2 className="flex items-center gap-2 rounded-lg bg-violet-50 px-3 py-2.5 text-xs font-semibold text-violet-800">
                  <FolderOpen className="h-4 w-4 shrink-0" />
                  <span>{group.name}</span>
                  <span className="rounded-full bg-violet-100 px-2 py-0.5 text-[10px]">{group.items.length} công việc</span>
                </h2>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
                  {group.items.map((task) => (
                    <TaskCard
                      key={task.id}
                      task={task}
                      project={projectsById.get(task.projectId)}
                      assignee={membersById.get(task.assigneeId)}
                      onEdit={(task) => void openEdit(task)}
                      onDelete={handleDelete}
                      deletingId={deletingId}
                      readOnly={readOnly}
                    />
                  ))}
                </div>
              </section>
            )) : (
            optimisticTasks.map((task) => (
              <TaskCard
                key={task.id}
                task={task}
                project={projectsById.get(task.projectId)}
                assignee={membersById.get(task.assigneeId)}
                onEdit={(task) => void openEdit(task)}
                onDelete={handleDelete}
                deletingId={deletingId}
                readOnly={readOnly}
              />
            ))
            )}
          </div>
        )}
        </div>

        {!loading && !error && (
          <ListPaginationFooter
            total={total}
            page={page}
            pageSize={pageSize}
            onPageChange={setPage}
            onPageSizeChange={(size) => {
              setPageSize(size);
              setPage(1);
            }}
          />
        )}
      </div>

      {formModal && !readOnly && (
        <TaskFormModal
          mode={formModal.mode}
          task={formModal.mode === "edit" ? formModal.task : undefined}
          projects={projects}
          members={members}
          otherTasks={dependencyTasks}
          onClose={() => setFormModal(null)}
          onSave={saveTask}
        />
      )}

    </div>
  );
}
