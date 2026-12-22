import { apiClient } from "@/services/api-client";
import type { Subtask, SubtaskHandover, SubtaskInput, SubtaskPromptItem, SubtaskReport, SubtaskTestHistoryEntry, SubtaskTestResult, SubtaskTimeRecord } from "@/types/subtask";
import type {
  ProgressReportSubmission,
  TaskPriority,
  TaskStatus,
} from "@/types/task";
import type { TaskActivityEvent, TaskActivityNoteInput } from "@/types/activity";

export interface SubtaskFilters {
  search?: string;
  workTaskId?: string;
  assigneeId?: string;
  priority?: TaskPriority;
  /** Lọc đồng thời nhiều mức ưu tiên; `priority` được giữ cho các màn hình cũ. */
  priorities?: TaskPriority[];
  status?: TaskStatus;
  /** Lọc đồng thời nhiều trạng thái; `status` được giữ cho các màn hình cũ. */
  statuses?: TaskStatus[];
  overdueOnly?: boolean;
  runningOnly?: boolean;
  needsTesting?: boolean;
}

function buildQuery(filters: SubtaskFilters): string {
  const params = new URLSearchParams();
  if (filters.search) params.set("search", filters.search);
  if (filters.workTaskId) params.set("workTaskId", filters.workTaskId);
  if (filters.assigneeId) params.set("assigneeId", filters.assigneeId);
  if (filters.priority) params.set("priority", filters.priority);
  if (filters.priorities && filters.priorities.length > 0) params.set("priorities", filters.priorities.join(","));
  if (filters.status) params.set("status", filters.status);
  if (filters.statuses && filters.statuses.length > 0) params.set("statuses", filters.statuses.join(","));
  if (filters.overdueOnly) params.set("overdueOnly", "true");
  if (filters.runningOnly) params.set("runningOnly", "true");
  if (filters.needsTesting) params.set("needsTesting", "true");
  const query = params.toString();
  return query ? `?${query}` : "";
}

export interface SubtaskListFilters extends SubtaskFilters {
  projectId?: string;
  workTaskIds?: string[];
  assigneeIds?: string[];
  page: number;
  pageSize: number;
}

export interface SubtaskPage {
  items: Subtask[];
  total: number;
}

export interface TaskActivityPage {
  items: TaskActivityEvent[];
  total: number;
}

export const subtaskService = {
  async uploadImage(file: File): Promise<string> {
    const formData = new FormData();
    formData.set("file", file);
    const uploaded = await apiClient.postFormData<{
      url: string;
      publicId: string;
    }>("/media/task-image", formData);
    return uploaded.url;
  },

  /** Tải tệp lên Google Drive qua Apps Script proxy, trả về tên và link Drive. */
  async uploadFile(file: File): Promise<{ name: string; url: string }> {
    const formData = new FormData();
    formData.set("file", file);
    return apiClient.postFormData<{ name: string; url: string }>(
      "/media/task-file",
      formData
    );
  },

  async getSubtasks(filters: SubtaskFilters = {}): Promise<Subtask[]> {
    return apiClient.get<Subtask[]>(`/subtasks${buildQuery(filters)}`);
  },

  /** Tải một trang task từ server, có thể lọc theo dự án và nhiều người thực hiện. */
  async getSubtasksPage(
    filters: SubtaskListFilters,
    options?: { signal?: AbortSignal }
  ): Promise<SubtaskPage> {
    const params = new URLSearchParams();
    if (filters.search) params.set("search", filters.search);
    if (filters.workTaskId) params.set("workTaskId", filters.workTaskId);
    if (filters.workTaskIds && filters.workTaskIds.length > 0) {
      params.set("workTaskIds", filters.workTaskIds.join(","));
    }
    if (filters.projectId) params.set("projectId", filters.projectId);
    if (filters.assigneeId) params.set("assigneeId", filters.assigneeId);
    if (filters.assigneeIds && filters.assigneeIds.length > 0) {
      params.set("assigneeIds", filters.assigneeIds.join(","));
    }
    if (filters.priority) params.set("priority", filters.priority);
    if (filters.priorities && filters.priorities.length > 0) {
      params.set("priorities", filters.priorities.join(","));
    }
    if (filters.status) params.set("status", filters.status);
    if (filters.statuses && filters.statuses.length > 0) {
      params.set("statuses", filters.statuses.join(","));
    }
    if (filters.overdueOnly) params.set("overdueOnly", "true");
    if (filters.runningOnly) params.set("runningOnly", "true");
    if (filters.needsTesting) params.set("needsTesting", "true");
    params.set("page", String(filters.page));
    params.set("pageSize", String(filters.pageSize));
    return apiClient.get<SubtaskPage>(`/subtasks?${params.toString()}`, {
      signal: options?.signal,
    });
  },

  async getSubtaskById(id: string): Promise<Subtask | null> {
    return apiClient.get<Subtask>(`/subtasks/${id}`);
  },

  async getSubtasksByWorkTask(workTaskId: string): Promise<Subtask[]> {
    return apiClient.get<Subtask[]>(`/tasks/${workTaskId}/subtasks`);
  },

  async createSubtask(input: SubtaskInput, options?: { idempotencyKey?: string }): Promise<Subtask> {
    return apiClient.post<Subtask>("/subtasks", input, {
      headers: options?.idempotencyKey ? { "Idempotency-Key": options.idempotencyKey } : undefined,
    });
  },

  async updateSubtask(
    id: string,
    input: SubtaskInput
  ): Promise<Subtask | null> {
    return apiClient.put<Subtask>(`/subtasks/${id}`, input);
  },

  async updateUpdates(id: string, updates: Subtask["updates"], details: { description?: string; handover?: SubtaskHandover } = {}): Promise<Subtask | null> {
    return apiClient.put<Subtask>(`/subtasks/${id}/updates`, { updates, ...details });
  },

  async updateHandover(id: string, handover: SubtaskHandover): Promise<SubtaskHandover> {
    return apiClient.put<SubtaskHandover>(`/subtasks/${id}/handover`, handover);
  },

  async updatePromptItems(id: string, items: SubtaskPromptItem[]): Promise<SubtaskPromptItem[]> {
    return apiClient.put<SubtaskPromptItem[]>(`/subtasks/${id}/prompts`, { items });
  },

  async getPromptItems(id: string): Promise<SubtaskPromptItem[]> {
    return apiClient.get<SubtaskPromptItem[]>(`/subtasks/${id}/prompts`);
  },

  async getTimeRecords(id: string): Promise<SubtaskTimeRecord[]> {
    return apiClient.get<SubtaskTimeRecord[]>(`/subtasks/${id}/time-records`);
  },

  async appendTimeRecord(
    id: string,
    type: SubtaskTimeRecord["type"],
    detailId: string,
    at?: string
  ): Promise<SubtaskTimeRecord[]> {
    return apiClient.post<SubtaskTimeRecord[]>(`/subtasks/${id}/time-records`, { type, detailId, ...(at ? { at } : {}) });
  },

  async startJournalSessions(
    id: string,
    detailIds: string[],
    workContent: string,
    range?: { at: string; endedAt: string },
  ): Promise<SubtaskTimeRecord[]> {
    return apiClient.post<SubtaskTimeRecord[]>(`/subtasks/${id}/time-records`, { type: "start", detailIds, workContent, ...range });
  },

  async deleteSubtask(id: string): Promise<boolean> {
    return apiClient.delete<boolean>(`/subtasks/${id}`);
  },

  /** Duyệt task đã báo cáo tiến độ 100% ("Chờ duyệt") sang "Hoàn thành". Chỉ admin được gọi. */
  async approveSubtask(id: string): Promise<Subtask | null> {
    return apiClient.post<Subtask>(`/subtasks/${id}/approve`);
  },

  async submitTestResult(id: string, result: SubtaskTestResult): Promise<Subtask> {
    return apiClient.post<Subtask>(`/subtasks/${id}/test-result`, result);
  },

  async acceptSubtask(id: string): Promise<Subtask> {
    return apiClient.post<Subtask>(`/subtasks/${id}/accept`);
  },

  async getSubtaskReports(subtaskId: string): Promise<SubtaskReport[]> {
    return apiClient.get<SubtaskReport[]>(`/subtasks/${subtaskId}/reports`);
  },

  async getSubtaskTestHistory(subtaskId: string): Promise<SubtaskTestHistoryEntry[]> {
    return apiClient.get<SubtaskTestHistoryEntry[]>(`/subtasks/${subtaskId}/test-history`);
  },

  async getSubtaskActivity(
    subtaskId: string,
    page = 1,
    pageSize = 20
  ): Promise<TaskActivityPage> {
    return apiClient.get<TaskActivityPage>(
      `/subtasks/${subtaskId}/activity?page=${page}&pageSize=${pageSize}`
    );
  },

  async addSubtaskActivityNote(taskId: string, input: TaskActivityNoteInput): Promise<TaskActivityEvent> {
    return apiClient.post<TaskActivityEvent>(`/subtasks/${taskId}/activity-notes`, input);
  },

  async updateSubtaskActivityNote(
    taskId: string,
    noteId: string,
    input: TaskActivityNoteInput
  ): Promise<TaskActivityEvent> {
    return apiClient.patch<TaskActivityEvent>(`/subtasks/${taskId}/activity-notes/${noteId}`, input);
  },

  async deleteSubtaskActivityNote(taskId: string, noteId: string): Promise<boolean> {
    return apiClient.delete<boolean>(`/subtasks/${taskId}/activity-notes/${noteId}`);
  },

  async addSubtaskReport(
    subtaskId: string,
    input: ProgressReportSubmission
  ): Promise<SubtaskReport> {
    const formData = new FormData();
    formData.set("content", input.content);
    formData.set("progress", String(input.progress));
    if (input.authorId) formData.set("authorId", input.authorId);
    if (input.testerId) formData.set("testerId", input.testerId);
    if (input.links.length > 0) {
      formData.set("links", JSON.stringify(input.links));
    }
    for (const image of input.images) formData.append("images", image);
    for (const file of input.files) formData.append("files", file);

    return apiClient.postFormData<SubtaskReport>(
      `/subtasks/${subtaskId}/reports`,
      formData
    );
  },
};
