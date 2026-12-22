import { ApiException, apiSuccess, handleApiError, readJsonObject } from "@/lib/api/response";
import { createApiSupabaseClient } from "@/lib/supabase/api";
import { assertSubtaskReadable, requireRequestAccount } from "@/lib/supabase/authorization";
import { appendSubtaskTimeRecord, appendSubtaskTimeRecords, listSubtaskTimeRecords } from "@/lib/supabase/data";

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function GET(request: Request, { params }: RouteParams) {
  try {
    const { id } = await params;
    const supabase = createApiSupabaseClient(request);
    const access = await requireRequestAccount(supabase);
    await assertSubtaskReadable(supabase, access, id);
    return apiSuccess(await listSubtaskTimeRecords(supabase, id));
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request, { params }: RouteParams) {
  try {
    const { id } = await params;
    const supabase = createApiSupabaseClient(request);
    const access = await requireRequestAccount(supabase);
    await assertSubtaskReadable(supabase, access, id);
    const body = await readJsonObject(request);
    if (Array.isArray(body.detailIds)) {
      const detailIds = [...new Set(body.detailIds)];
      if (body.type !== "start" || detailIds.length === 0 ||
          !detailIds.every((detail): detail is string => typeof detail === "string" && Boolean(detail.trim()) && detail.length <= 80) ||
          typeof body.workContent !== "string" || body.workContent.length > 10000) {
        throw new ApiException("Chi tiết Task hoặc nội dung công việc không hợp lệ.", 400);
      }
      const now = Date.now();
      const manual = body.at !== undefined || body.endedAt !== undefined;
      const start = manual && typeof body.at === "string" ? Date.parse(body.at) : now;
      const end = typeof body.endedAt === "string" ? Date.parse(body.endedAt) : NaN;
      if (manual && (!Number.isFinite(start) || !Number.isFinite(end) || typeof body.at !== "string" ||
          end <= start || Math.max(Math.abs(now - start), Math.abs(now - end)) > 365 * 86_400_000)) {
        throw new ApiException("Thời gian nhập không hợp lệ.", 400);
      }
      const workContent = body.workContent.trim();
      const records = await appendSubtaskTimeRecords(supabase, id, access.id, detailIds.flatMap((detailId) => [
        { type: "start", detailId, at: new Date(start).toISOString(), workContent },
        ...(manual ? [{ type: "end" as const, detailId, at: new Date(end).toISOString() }] : []),
      ]));
      if (!records) throw new ApiException("Không tìm thấy Task.", 404);
      return apiSuccess(records, 200, "Đã ghi nhận thời gian.");
    }
    if (body.type !== "start" && body.type !== "pause" && body.type !== "end") {
      throw new ApiException("Mốc thời gian không hợp lệ.", 400);
    }
    if (typeof body.detailId !== "string" || !body.detailId.trim() || body.detailId.length > 80) {
      throw new ApiException("Chi tiết Task không hợp lệ.", 400);
    }
    const at = typeof body.at === "string" ? body.at : undefined;
    if (at && (!Number.isFinite(Date.parse(at)) || Math.abs(Date.now() - Date.parse(at)) > 365 * 24 * 60 * 60 * 1000)) {
      throw new ApiException("Thời gian nhập không hợp lệ.", 400);
    }
    const records = await appendSubtaskTimeRecord(supabase, id, body.type, access.id, body.detailId, at);
    if (!records) throw new ApiException("Không tìm thấy Task.", 404);
    return apiSuccess(records, 200, "Đã ghi nhận mốc thời gian.");
  } catch (error) {
    return handleApiError(error);
  }
}
