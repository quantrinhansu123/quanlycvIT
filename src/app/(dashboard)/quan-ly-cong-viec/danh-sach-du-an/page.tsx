import { createServerSupabaseClient } from "@/lib/supabase/api";
import { listProjectsPage } from "@/lib/supabase/data";
import { requireRequestAccount } from "@/lib/supabase/authorization";
import { ProjectListClient } from "./ProjectListClient";

const INITIAL_PAGE = 1;
const INITIAL_PAGE_SIZE = 20;

export default async function ProjectListPage() {
  const supabase = await createServerSupabaseClient();
  const access = await requireRequestAccount(supabase);
  const readOnly = access.role === "member";
  const participantAccountId = readOnly ? access.id : undefined;

  const initialProjects = await listProjectsPage(supabase, {
    participantAccountId,
    page: INITIAL_PAGE,
    pageSize: INITIAL_PAGE_SIZE,
  });

  return (
    <ProjectListClient
      accountId={access.id}
      accountRole={access.role}
      initialProjects={initialProjects}
      initialPageSize={INITIAL_PAGE_SIZE}
    />
  );
}
