import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { ManaClient } from "../client.js";
import type { GanttTask } from "../types.js";

function formatTask(t: GanttTask): string {
  // [MCP-BOARD] compact 1-line format - เดิม 4 บรรทัด/การ์ด + description 200 ตัวอักษร
  // ทำให้ output ยาวเกินและโดน client ตัดกลางทาง (agent เจอตัดที่การ์ดที่ 5 จาก 8)
  // รายละเอียดเต็มให้ใช้ get_task ต่อรายการ
  const status = t.done ? "[DONE]" : t.inTrashcan ? "[DELETED]" : "[ACTIVE]";
  const overdue = !t.done && t.end_date && new Date(t.end_date) < new Date() ? " [OVERDUE]" : "";
  return `- **${t.text}** ${status}${overdue} | ID: ${t._id} | P:${t.priority || "-"} | ${Math.round((t.progress || 0) * 100)}% | End: ${t.end_date || "-"} | Asg: ${(t.assignee || []).length} | Cmt: ${(t.comments || []).length}`;
}

// [FIX: TC-C04/TC-C08] backend /gantt/:id คืน assignee/follower เป็น array ของ object
// {_id, name, email, profileImg} (verified probe 2026-07-30) ไม่ใช่ string[] ตามที่ type เดิมระบุ.
// ก่อนหน้านี้ .join(", ") ทำให้แสดง [object Object]. helper นี้รองรับทั้ง string และ object.
type Person = string | { _id?: string; name?: string; email?: string };
function formatPeople(people: unknown): string {
  if (!Array.isArray(people)) return "";
  return people
    .map((p: Person) => {
      if (typeof p === "string") return p;
      if (p && typeof p === "object") return p.name || p.email || p._id || "";
      return String(p);
    })
    .filter(Boolean)
    .join(", ");
}

export function registerTaskTools(server: McpServer, client: ManaClient) {
  server.tool(
    "list_tasks",
    "List all tasks in a project, grouped by section (task list / swimlane). Each section header shows its section ID, and every card sits under its own section - so you can see board membership at a glance. Optional sectionId param filters to a single section. Use get_task for full details of one card.",
    {
      projectId: z.string().describe("Project ID"),
      sectionId: z
        .string()
        .optional()
        .describe("Only show cards in this section (section IDs appear in list_tasks section headers)"),
    },
    async ({ projectId, sectionId }) => {
      // [FIX: BUG-01T] เพิ่ม field `mode` ใน request body ของ MCP ให้ backend สามารถเลือกเงื่อนไขการดึงข้อมูล task ได้
      // [FIX: BUG-01T] branch "cards" คืน res.obj = { data: [active], tasksDone: [done],
      // collections, project } (verified ใน getData3.db.js) - ต้องอ่าน res.obj.data +
      // res.obj.tasksDone โดยตรง ไม่ใช่ res.data?.data (res.data เป็น string "Get tasks...") - 2026-07-24
      const res = await client.post<{ data: GanttTask[]; tasksDone: GanttTask[] }>("/data", {
        projectId,
        mode: "cards",
      });
      const obj = (res.obj || {}) as { data?: GanttTask[]; tasksDone?: GanttTask[] };
      const tasks = [...(obj.data || []), ...(obj.tasksDone || [])];
      if (!Array.isArray(tasks) || tasks.length === 0) {
        return { content: [{ type: "text", text: "# Tasks (0/0 completed)\n\nNo tasks found" }] };
      }

      // [MCP-BOARD] จัดกลุ่มตาม section - backend ส่ง parentId กลับมาใน mode "cards" แล้ว
      // (getData3.db.js projection มี parentId: 1) แต่เดิม formatTask ทิ้ง field นี้ทั้งหมด
      // ทำให้ AI agent มองไม่เห็นว่าการ์ดใบไหนอยู่ section ไหน ต้องไปเดาจาก parentId
      // หรืออ่านโน้ตเก่าจาก session ก่อนหน้า
      // โมเดลข้อมูล: section (task list/swimlane) = task ที่ parentId == projectId,
      // card = task ที่ parentId == section._id, subtask = task ที่ parentId == card._id
      const pid = String(projectId);
      const idOf = (t: GanttTask) => String(t._id);
      const parentOf = new Map<string, string>(); // taskId -> parentId
      const byId = new Map<string, GanttTask>();
      for (const t of tasks) {
        byId.set(idOf(t), t);
        if (t.parentId) parentOf.set(idOf(t), String(t.parentId));
      }
      const isSection = (t: GanttTask) => String(t.parentId || "") === pid;
      const sections = tasks.filter(isSection);
      // cards = ทุก task ที่ไม่ใช่ section (นับ done/total เฉพาะการ์ด - section เป็น container)
      const cards = tasks.filter((t) => !isSection(t));
      const total = cards.length;
      const done = cards.filter((t: GanttTask) => t.done).length;
      // ไต่ parent chain ขึ้นไปหา section รากของการ์ด (รองรับ subtask หลายชั้น)
      const rootSectionOf = (t: GanttTask): GanttTask | undefined => {
        let cur: string | undefined = parentOf.get(idOf(t));
        const seen = new Set<string>();
        while (cur && !seen.has(cur)) {
          seen.add(cur);
          if (cur === pid) return undefined; // parent คือ project แปลว่าตัวเองเป็น section
          const parent = byId.get(cur);
          if (!parent) return undefined;
          if (isSection(parent)) return parent;
          cur = parentOf.get(cur);
        }
        return undefined;
      };
      const groups = new Map<string, GanttTask[]>();
      for (const card of cards) {
        const root = rootSectionOf(card);
        const key = root ? idOf(root) : "__unsorted__";
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key)!.push(card);
      }

      const renderSection = (s: GanttTask | undefined): string => {
        const list = groups.get(s ? idOf(s) : "__unsorted__") || [];
        const secDone = list.filter((t) => t.done).length;
        const header = s
          ? `## ${s.text} (${list.length} cards, ${secDone} done) - section ID: ${s._id}`
          : `## (unsorted - no section) (${list.length} cards)`;
        const lines = list.map((t) => formatTask(t));
        return `${header}\n${lines.join("\n") || "(no cards)"}`;
      };

      let body: string;
      if (sectionId) {
        const sec = sections.find((s) => idOf(s) === String(sectionId));
        body = sec
          ? renderSection(sec)
          : sections.length
            ? `Section ${sectionId} not found. Sections in this project:\n${sections
                .map((s) => `- ${s.text} (ID: ${s._id})`)
                .join("\n")}`
            : `Section ${sectionId} not found and this project has no sections.`;
      } else {
        const parts = sections.map((s) => renderSection(s));
        const unsorted = groups.get("__unsorted__");
        if (unsorted && unsorted.length) parts.push(renderSection(undefined));
        body = parts.join("\n\n");
      }

      return {
        content: [
          { type: "text", text: `# Tasks (${done}/${total} completed) - grouped by section\n\n${body}` },
        ],
      };
    }
  );

  server.tool(
    "get_task",
    "Get detailed information about a specific task including comments, files, and todo list",
    { taskId: z.string().describe("Task ID") },
    async ({ taskId }) => {
      const res = await client.get<GanttTask>(`/gantt/${encodeURIComponent(taskId)}`);
      // [FIX: TC-T05] backend คืน { success:false, data:"not found data", obj:null } เมื่อ taskId
      // ไม่มีอยู่ — ก่อนหน้านี้ `res.obj || res.data` ตกลงไปที่ error string (truthy) แล้ว render
      // `# undefined`. เช็ค success ก่อน + guard กรณี t เป็น string - 2026-07-30
      if (!res.success) {
        return { content: [{ type: "text", text: "Task not found" }] };
      }
      const t = res.obj || res.data;
      if (!t || typeof t === "string") return { content: [{ type: "text", text: "Task not found" }] };

      // [FIX: BUG-01C] backend /gantt/:id คืนแค่ countComments ไม่คืน array comments
      // (getGanttById.db.js:165) -> ก่อนหน้านี้ get_task แสดง "Comments (0)" เสมอ.
      // ดึง comment จริงผ่าน /data mode:"commentsAndFiles" (getCommentFile.db.js) ที่คืน
      // res.obj = [{_id, text, createBy, createName, createdAt, type:"comment"|"file"}] - 2026-07-24
      let realComments: Array<{ _id?: string; text: string; createBy: string; createName?: string; createdAt: string }> = [];
      try {
        // [FIX: BUG-NEW-03] getData.module.js บังคับ req.body.projectId สำหรับทุก mode
        // (เช็คก่อน dispatch เข้า getData3.db.js) ก่อนหน้านี้ส่งแค่ {_id, mode} -> projectId
        // undefined -> คืน "invalid data" -> cf.obj null -> แสดง Comments (0) ทั้งที่มี comment.
        // เพิ่ม projectId (มีใน task object t) เข้าไปใน payload - 2026-07-24
        const cf = await client.post<unknown[]>("/data", {
          projectId: t.projectId,
          _id: taskId,
          mode: "commentsAndFiles",
        });
        const arr = (cf.obj || []) as Array<{ type?: string; _id?: string; text?: string; createBy?: string; createName?: string; createdAt?: string }>;
        realComments = arr
          .filter((item) => item.type === "comment")
          .map((item) => ({ _id: item._id, text: item.text || "", createBy: item.createBy || "", createName: item.createName, createdAt: item.createdAt || "" }));
      } catch {
        // ถ้าดึงไม่ได้ ใช้ countComments เป็นจำนวน แต่ไม่แสดงรายละเอียด
      }

      const todoList = (t.toDolist || [])
        .map((item) => `  - [${item.check ? "x" : " "}] ${item.name}`)
        .join("\n");
      const comments = realComments
        .map((c) => `  - **${c.createName || c.createBy}** (${c.createdAt}): ${c.text}${c._id ? ` _(ID: ${c._id})_` : ""}`)
        .join("\n");
      const files = (t.files || [])
        .filter((f) => !f.inTrashcan)
        .map((f) => `  - ${f.defaultName}`)
        .join("\n");

      const text = `# ${t.text}

**ID:** ${t._id}
**Section/Parent ID:** ${t.parentId || "-"} (use list_tasks to see which section this is and its name)
**Status:** ${t.done ? "Done" : "Active"}${!t.done && t.end_date && new Date(t.end_date) < new Date() ? " (OVERDUE)" : ""}
**Priority:** ${t.priority || "-"}
**Impact:** ${t.impact || "-"}
**Progress:** ${Math.round((t.progress || 0) * 100)}%
**Start:** ${t.start_date || "Not set"}
**End:** ${t.end_date || "Not set"}
**Duration:** ${t.duration || 0} days
**Description:** ${t.description || "No description"}
**Assignees:** ${formatPeople(t.assignee) || "None"}
**Followers:** ${formatPeople(t.follower) || "None"}
**Done by:** ${t.doneBy || "-"} ${t.doneDate ? `on ${t.doneDate}` : ""}
**Income:** ${t.income || 0} | **Expenses:** ${t.expenses || 0}

## Todo List
${todoList || "No items"}

## Comments (${realComments.length})
${comments || "No comments"}

## Files (${(t.files || []).filter((f) => !f.inTrashcan).length})
${files || "No files"}
Load attachments with download_file(taskId, "<fileName>") - images inline, text as text, binaries saved locally`;

      return { content: [{ type: "text", text }] };
    }
  );

  server.tool(
    "create_task",
    "Create a new task in a project",
    {
      projectId: z.string().describe("Project ID"),
      name: z.string().describe("Task name"),
      description: z.string().optional().describe("Task description"),
      startDate: z.string().optional().describe("Start date (YYYY-MM-DD)"),
      endDate: z.string().optional().describe("End date (YYYY-MM-DD)"),
      duration: z.number().optional().describe("Duration in days"),
      // [FIX: TC-T07] backend schema ganttTasks.model.js:19 กำหนด priority: Number
      // (1=Low,2=Medium,3=High ตาม sendEmailRemind.db.js:63-67) — ก่อนหน้านี้รับเป็น string
      // ทำให้ส่ง "high" -> Mongoose CastError -> 500 internal server - 2026-07-30
      priority: z.number().optional().describe("Priority level: 1=Low, 2=Medium, 3=High"),
      parentTaskId: z.string().optional().describe("Parent task ID for subtasks"),
    },
    async ({ projectId, name, description, startDate, endDate, duration, priority, parentTaskId }) => {
      const body: Record<string, unknown> = {
        projectId,
        text: name,
      };
      if (description) body.description = description;
      if (startDate) body.start_date = startDate;
      if (endDate) body.end_date = endDate;
      if (duration) body.duration = duration;
      if (priority !== undefined) body.priority = priority;
      // [FIX: BUG-02T] เมื่อไม่มี parentTaskId ต้อง set parentId = projectId เพื่อให้ backend
      // (createTask.db.js:175,203,214) จัด task เป็น activity ระดับบนสุดของ project ถูกต้อง
      // ก่อนหน้านี้ไม่ส่ง parentId เลย -> model.parentId !== model.projectId -> task ไม่ขึ้นใน project.
      // พร้อมตั้ง type = 1 (task) เพื่อให้ updateCountTaskProject นับ task ใน project ถูก - 2026-07-24
      body.parentId = parentTaskId || projectId;
      if (!parentTaskId) body.type = 1;

      const res = await client.post<GanttTask>("/data/task", body);
      const t = res.obj || res.data;
      if (!t) return { content: [{ type: "text", text: `Failed to create task: ${res.message}` }] };
      return { content: [{ type: "text", text: `Created task **${t.text}** (ID: ${t._id || t.id})` }] };
    }
  );

  server.tool(
    "update_task",
    "Update an existing task's properties. Supports changing parentId to move the task to a different section/swimlane (e.g., 'Ready to dev', 'Dev Done', 'Testing'). Also supports status changes, dates, and more.",
    {
      taskId: z.string().describe("Task ID"),
      name: z.string().optional().describe("New task name"),
      description: z.string().optional().describe("New description"),
      startDate: z.string().optional().describe("New start date (YYYY-MM-DD)"),
      endDate: z.string().optional().describe("New end date (YYYY-MM-DD)"),
      duration: z.number().optional().describe("New duration in days"),
      progress: z.number().optional().describe("Progress (0-1)"),
      // [FIX: TC-T09] priority เป็น Number ใน backend (เหมือน create_task) - 2026-07-30
      priority: z.number().optional().describe("Priority level: 1=Low, 2=Medium, 3=High"),
      parentId: z.string().optional().describe("Parent task ID — changes which section/swimlane this task belongs to. Use list_tasks to find section IDs. Example: to move to 'Dev Done', set parentId to the Dev Done section's task ID"),
      status: z.string().optional().describe("Task status: 'active' or 'done'"),
    },
    async ({ taskId, name, description, startDate, endDate, duration, progress, priority, parentId, status }) => {
      const body: Record<string, unknown> = {};
      if (name) body.text = name;
      if (description) body.description = description;
      if (startDate) body.start_date = startDate;
      if (endDate) body.end_date = endDate;
      if (duration !== undefined) body.duration = duration;
      if (progress !== undefined) body.progress = progress;
      if (priority !== undefined) body.priority = priority;
      if (parentId) body.parentId = parentId;
      if (status === "done") body.done = true;
      if (status === "active") body.done = false;

      const res = await client.put(`/data/task/${encodeURIComponent(taskId)}`, body);
      // [FIX: BUG-02] ตรวจ `res.success` ก่อนรายงาน success — ก่อนหน้านี้ discard ผลแล้ว
      // รายงาน `updated successfully` เสมอ ทำให้ update ล้มเหลวแต่ผู้ใช้ไม่รู้ (verified ระหว่าง
      // retest TC-10 — backend คืน success:false แต่ tool รายงาน success ลวง). pattern
      // เดียวกับ ISSUE-04 ที่แก้แล้วใน done_task/delete_task - 2026-07-22
      if (!res.success) {
        return { content: [{ type: "text", text: `Failed to update task ${encodeURIComponent(taskId)}: ${res.message || res.data || "backend rejected the request"}` }] };
      }
      return { content: [{ type: "text", text: `Task ${encodeURIComponent(taskId)} updated successfully` }] };
    }
  );

  server.tool(
    "done_task",
    "Mark a task as completed",
    { taskId: z.string().describe("Task ID") },
    async ({ taskId }) => {
      // [FIX: ISSUE-04] ตรวจผลลัพธ์จาก backend ก่อนรายงาน success - ก่อนหน้านี้ discard
      // ผลแล้วรายงานสำเร็จเสมอ ทำให้ done ล้มเหลวแต่ get_task ยังแสดง Active - 2026-07-17
      // [FIX: BUG-03T] backend doneTask.db.js:17 ต้องการ model.done เป็น true/false อย่างชัดเจน
      // — ก่อนหน้านี้เรียก put โดยไม่ส่ง body -> model.done undefined -> invalidData ->
      // "backend rejected the request". ส่ง { done: true } ตาม contract - 2026-07-24
      const res = await client.put(`/done/task/${encodeURIComponent(taskId)}`, { done: true });
      if (!res.success) {
        return { content: [{ type: "text", text: `Failed to mark task ${encodeURIComponent(taskId)} as done: ${res.message || res.data || "backend rejected the request"}` }] };
      }
      return { content: [{ type: "text", text: `Task ${encodeURIComponent(taskId)} marked as done` }] };
    }
  );

  server.tool(
    "delete_task",
    "Delete a task (moves to trashcan)",
    { taskId: z.string().describe("Task ID") },
    async ({ taskId }) => {
      // [FIX: ISSUE-04] ตรวจผลลัพธ์จาก backend ก่อนรายงาน success - ก่อนหน้านี้ discard
      // ผลแล้วรายงานสำเร็จเสมอ ทำให้ delete ล้มเหลวแต่ get_task ยังอ่านได้ - 2026-07-17
      const res = await client.del(`/data/task/${encodeURIComponent(taskId)}`);
      if (!res.success) {
        return { content: [{ type: "text", text: `Failed to delete task ${encodeURIComponent(taskId)}: ${res.message || "backend rejected the request"}` }] };
      }
      return { content: [{ type: "text", text: `Task ${encodeURIComponent(taskId)} deleted` }] };
    }
  );

  server.tool(
    "create_task_link",
    "Create a dependency link between two tasks",
    {
      projectId: z.string().describe("Project ID"),
      sourceTaskId: z.string().describe("Source task ID (predecessor)"),
      targetTaskId: z.string().describe("Target task ID (successor)"),
      linkType: z.string().optional().describe("Link type: '0'=finish-to-start (default)"),
    },
    async ({ projectId, sourceTaskId, targetTaskId, linkType }) => {
      const body: Record<string, unknown> = {
        projectId,
        source: sourceTaskId,
        target: targetTaskId,
        type: linkType || "0",
      };
      const res = await client.post("/data/link", body);
      return { content: [{ type: "text", text: `Task dependency created: ${sourceTaskId} -> ${targetTaskId}` }] };
    }
  );
}
