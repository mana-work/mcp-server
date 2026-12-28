import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";

type ToolHandler = (args: Record<string, unknown>) => Promise<{ content: { type: string; text: string }[] }>;

function createMockServer() {
  const tools: { name: string; handler: ToolHandler }[] = [];
  return {
    tool: vi.fn((name: string, _desc: string, _schema: unknown, handler: ToolHandler) => {
      tools.push({ name, handler });
    }),
    getHandler: (name: string) => {
      const t = tools.find((t) => t.name === name);
      if (!t) throw new Error(`Tool "${name}" not registered`);
      return t.handler;
    },
    getNames: () => tools.map((t) => t.name),
  };
}

type MockClient = {
  get: ReturnType<typeof vi.fn>;
  post: ReturnType<typeof vi.fn>;
  put: ReturnType<typeof vi.fn>;
  del: ReturnType<typeof vi.fn>;
};

function createMockClient(): MockClient {
  return {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    del: vi.fn(),
    getRaw: vi.fn(),
    postMultipart: vi.fn(),
  };
}

import { registerWorkspaceTools } from "../tools/workspace.js";
import { registerProjectTools } from "../tools/project.js";
import { registerTaskTools } from "../tools/task.js";
import { registerCommentTools } from "../tools/comment.js";
import { registerDashboardTools } from "../tools/dashboard.js";
import { registerSearchTools } from "../tools/search.js";
import { registerMemberTools } from "../tools/members.js";
import { registerFileTools } from "../tools/files.js";
import { registerAllTools } from "../tools/index.js";

describe("registerAllTools", () => {
  it("registers every tool, by name", () => {
    const server = createMockServer();
    const client = createMockClient() as unknown as import("../client.js").ManaClient;
    registerAllTools(
      server as unknown as import("@modelcontextprotocol/sdk/server/mcp.js").McpServer,
      client
    );
    // a new tool is added to this list on purpose, never by accident
    expect([...server.getNames()].sort()).toEqual([
      "add_assignee", "add_comment", "add_follower", "copy_card", "copy_task_list", "create_project",
      "create_task", "create_task_link", "delete_task", "done_task", "download_file", "get_overdue_tasks", "get_project",
      "get_project_dashboard", "get_task", "get_workspace", "get_workspace_summary", "list_project_members",
      "list_projects", "list_tasks", "list_workspace_members", "list_workspaces", "manawork_guide",
      "move_card", "move_task_list", "remove_assignee", "search_tasks", "update_comment", "update_project_status",
      "update_task", "upload_file",
    ]);
  });
});

describe("workspace tools", () => {
  let server: ReturnType<typeof createMockServer>;
  let client: MockClient;

  beforeEach(() => {
    server = createMockServer();
    client = createMockClient();
    registerWorkspaceTools(
      server as unknown as import("@modelcontextprotocol/sdk/server/mcp.js").McpServer,
      client as unknown as import("../client.js").ManaClient
    );
  });

  it("list_workspaces - should format workspace list", async () => {
    client.get.mockResolvedValue({
      success: true,
      obj: [
        { _id: "w1", name: "Workspace A", members: ["u1", "u2"], projects: ["p1"] },
        { _id: "w2", name: "Workspace B", members: [], projects: [] },
      ],
    });

    const handler = server.getHandler("list_workspaces");
    const result = await handler({});
    expect(result.content[0].text).toContain("Workspace A");
    expect(result.content[0].text).toContain("Workspace B");
    expect(result.content[0].text).toContain("Members: 2");
  });

  it("list_workspaces - should handle empty list", async () => {
    client.get.mockResolvedValue({ success: true, obj: [] });

    const handler = server.getHandler("list_workspaces");
    const result = await handler({});
    expect(result.content[0].text).toContain("My Workspaces");
  });

  it("get_workspace - should show workspace details", async () => {
    // [FIX: BUG-02W] project count now comes from GET /get/all/projects/:ws
    // (backend no longer sends a `projects` field) — mock per-URL.
    client.get.mockImplementation(async (url: string) => {
      if (url === "/get/all/projects/w1") {
        return {
          success: true,
          obj: [
            { _id: "p1", name: "Project 1", inTrashcan: false, isSave: false },
            { _id: "p2", name: "Project 2", inTrashcan: false, isSave: false },
            { _id: "p3", name: "Trashed", inTrashcan: true, isSave: false },
          ],
        };
      }
      return {
        success: true,
        obj: {
          _id: "w1",
          name: "My Workspace",
          ownedBy: "u1",
          admins: ["u1"],
          members: ["u2"],
          guest: ["u3"],
          happiness: true,
          createdAt: "2024-01-01",
        },
      };
    });

    const handler = server.getHandler("get_workspace");
    const result = await handler({ workspaceId: "w1" });
    expect(result.content[0].text).toContain("My Workspace");
    expect(result.content[0].text).toContain("Enabled");
    expect(result.content[0].text).toContain("**Projects:** 2");
    // [FIX: ISSUE-07] regression: response must NOT include "**Created:**" because
    // the real backend /get/workspace/by/<id> doesn't send `createdAt` — previous
    // handler rendered "**Created:** undefined".
    expect(result.content[0].text).not.toContain("**Created:**");
    expect(result.content[0].text).not.toContain("undefined");
  });

  it("get_workspace - should handle not found", async () => {
    client.get.mockResolvedValue({ success: true, obj: null });

    const handler = server.getHandler("get_workspace");
    const result = await handler({ workspaceId: "w1" });
    expect(result.content[0].text).toContain("not found");
  });
});

describe("project tools", () => {
  let server: ReturnType<typeof createMockServer>;
  let client: MockClient;

  beforeEach(() => {
    server = createMockServer();
    client = createMockClient();
    registerProjectTools(
      server as unknown as import("@modelcontextprotocol/sdk/server/mcp.js").McpServer,
      client as unknown as import("../client.js").ManaClient
    );
  });

  it("list_projects - should filter out trashed and saved projects", async () => {
    client.get.mockResolvedValue({
      success: true,
      obj: [
        { _id: "p1", name: "Active Project", status: 2, percent: 50, tasksDone: 3, task: 10, inTrashcan: false, isSave: false },
        { _id: "p2", name: "Trashed", status: 0, percent: 0, tasksDone: 0, task: 0, inTrashcan: true, isSave: false },
        { _id: "p3", name: "Archived", status: 0, percent: 0, tasksDone: 0, task: 0, inTrashcan: false, isSave: true },
      ],
    });

    const handler = server.getHandler("list_projects");
    const result = await handler({ workspaceId: "w1" });
    expect(result.content[0].text).toContain("Active Project");
    expect(result.content[0].text).not.toContain("Trashed");
    expect(result.content[0].text).not.toContain("Archived");
  });

  // [FIX: ISSUE-06] updated mock + assertions to match the real backend response shape
  // (verified via runtime probe of GET /get/project/<id>) — backend does NOT send
  // _id/percent/tasksDone/task/activities, but DOES send guests + createdAt.
  it("get_project - should show project details", async () => {
    client.get.mockResolvedValue({
      success: true,
      obj: {
        name: "My Project", status: 2,
        start: "2024-01-01", dueDate: "2024-06-01", doneDate: "", description: "Test desc",
        private: false, ownedBy: "u1",
        admins: [{ _id: "u1", name: "a", email: "a@b.c", profileImg: "", inWorkspace: true }],
        members: ["u2"], guests: [],
        isSave: false, createdAt: "2026-07-17T00:00:00.000Z",
      },
    });

    const handler = server.getHandler("get_project");
    const result = await handler({ projectId: "p1" });
    expect(result.content[0].text).toContain("My Project");
    expect(result.content[0].text).toContain("In progress");
    expect(result.content[0].text).toContain("**ID:** p1");
    expect(result.content[0].text).toContain("2026-07-17");
    // must NOT contain stale undefined fields (the bug we fixed)
    expect(result.content[0].text).not.toContain("undefined");
    expect(result.content[0].text).not.toContain("Progress:");
    expect(result.content[0].text).not.toContain("Tasks:**");
  });

  it("create_project - should send correct body", async () => {
    client.post.mockResolvedValue({
      success: true,
      obj: { _id: "p_new", name: "New Project" },
    });

    const handler = server.getHandler("create_project");
    const result = await handler({
      workspaceId: "w1", name: "New Project",
      description: "Desc", startDate: "2024-01-01", dueDate: "2024-06-01",
    });
    expect(client.post).toHaveBeenCalledWith("/create/project", {
      name: "New Project", workspaceId: "w1", memberTeam: [],
      description: "Desc", start: "2024-01-01", dueDate: "2024-06-01",
    });
    expect(result.content[0].text).toContain("Created project");
  });

  it("create_project - should handle failure", async () => {
    client.post.mockResolvedValue({
      success: false, message: "Unauthorized",
    });

    const handler = server.getHandler("create_project");
    const result = await handler({ workspaceId: "w1", name: "Fail" });
    expect(result.content[0].text).toContain("Failed to create");
  });

  // [FIX: ISSUE-05] Regression test: the exact UAT failure shape — success:false,
  // obj:null, data:"create project failed" (a truthy error string). Before the fix
  // the handler did `res.obj || res.data` → fell back to the error string → tried
  // to access .name/.id on it → reported "Created project **undefined** (ID: undefined)".
  it("create_project - should not falsely report success when backend returns success:false with obj:null (ISSUE-05)", async () => {
    client.post.mockResolvedValue({
      success: false, data: "create project failed", obj: null,
    });

    const handler = server.getHandler("create_project");
    const result = await handler({ workspaceId: "w1", name: "X" });
    expect(result.content[0].text).toContain("Failed to create project");
    expect(result.content[0].text).toContain("create project failed");
    expect(result.content[0].text).not.toContain("Created project");
    expect(result.content[0].text).not.toContain("undefined");
  });

  it("update_project_status - should call PUT with status", async () => {
    client.put.mockResolvedValue({ success: true });

    const handler = server.getHandler("update_project_status");
    const result = await handler({ projectId: "p1", status: 3 });
    expect(client.put).toHaveBeenCalledWith("/update/status/project/p1", { status: 3 });
    expect(result.content[0].text).toContain("Completed");
  });
});

describe("task tools", () => {
  let server: ReturnType<typeof createMockServer>;
  let client: MockClient;

  beforeEach(() => {
    server = createMockServer();
    client = createMockClient();
    registerTaskTools(
      server as unknown as import("@modelcontextprotocol/sdk/server/mcp.js").McpServer,
      client as unknown as import("../client.js").ManaClient
    );
  });

  it("list_tasks - should format tasks with counts", async () => {
    // [FIX: BUG-01T] POST /data {mode:"cards"} → res.obj = { data:[active], tasksDone:[done] }
    client.post.mockResolvedValue({
      success: true,
      obj: {
        data: [
          { _id: "t1", text: "Task A", done: false, inTrashcan: false, progress: 0.5, duration: 5, assignee: ["u1"], follower: [], comments: [] },
        ],
        tasksDone: [
          { _id: "t2", text: "Task B", done: true, inTrashcan: false, progress: 1, duration: 3, assignee: [], follower: [], comments: [] },
        ],
      },
    });

    const handler = server.getHandler("list_tasks");
    const result = await handler({ projectId: "p1" });
    expect(client.post).toHaveBeenCalledWith("/data", { projectId: "p1", mode: "cards" });
    expect(result.content[0].text).toContain("Task A");
    expect(result.content[0].text).toContain("[DONE]");
    expect(result.content[0].text).toContain("1/2 completed");
    // ไม่มี parentId → การ์ดทั้งคู่ตกกลุ่ม unsorted
    expect(result.content[0].text).toContain("(unsorted - no section) (2 cards)");
  });

  // [MCP-BOARD] list_tasks จัดกลุ่มการ์ดตาม section และแสดง section ID ใน header
  it("list_tasks - should group cards by section and show section IDs", async () => {
    client.post.mockResolvedValue({
      success: true,
      obj: {
        data: [
          { _id: "sec1", text: "Sprint Backlog", done: false, inTrashcan: false, parentId: "p1", progress: 0, assignee: [], comments: [] },
          { _id: "sec2", text: "Dev Done", done: false, inTrashcan: false, parentId: "p1", progress: 0, assignee: [], comments: [] },
          { _id: "t1", text: "Card A", done: false, inTrashcan: false, parentId: "sec1", progress: 0.5, assignee: ["u1"], comments: [] },
          { _id: "t2", text: "Card B", done: true, inTrashcan: false, parentId: "sec1", progress: 1, assignee: [], comments: [] },
          { _id: "t3", text: "Card C", done: true, inTrashcan: false, parentId: "sec2", progress: 1, assignee: [], comments: [] },
          // subtask ใต้ Card A - ต้องตกกลุ่มเดียวกับ section ของ Card A
          { _id: "t9", text: "Subtask X", done: false, inTrashcan: false, parentId: "t1", progress: 0, assignee: [], comments: [] },
        ],
        tasksDone: [],
      },
    });

    const handler = server.getHandler("list_tasks");
    const result = await handler({ projectId: "p1" });
    const text = result.content[0].text;
    // header ของแต่ละ section แสดงชื่อ + ID
    expect(text).toContain("## Sprint Backlog (3 cards, 1 done) - section ID: sec1");
    expect(text).toContain("## Dev Done (1 cards, 1 done) - section ID: sec2");
    // การ์ดอยู่ใต้ section ของตัวเอง (รวม subtask ที่ไต่ขึ้นไปหา sec1)
    expect(text).toContain("**Card A**");
    expect(text).toContain("**Subtask X**");
    // นับเฉพาะการ์ด (ไม่รวม section เป็น container): 4 การ์ด 2 done
    expect(text).toContain("# Tasks (2/4 completed) - grouped by section");
  });

  it("list_tasks - should filter by sectionId", async () => {
    client.post.mockResolvedValue({
      success: true,
      obj: {
        data: [
          { _id: "sec1", text: "Sprint Backlog", done: false, inTrashcan: false, parentId: "p1", progress: 0, assignee: [], comments: [] },
          { _id: "sec2", text: "Dev Done", done: false, inTrashcan: false, parentId: "p1", progress: 0, assignee: [], comments: [] },
          { _id: "t1", text: "Card A", done: false, inTrashcan: false, parentId: "sec1", progress: 0, assignee: [], comments: [] },
          { _id: "t3", text: "Card C", done: true, inTrashcan: false, parentId: "sec2", progress: 1, assignee: [], comments: [] },
        ],
        tasksDone: [],
      },
    });

    const handler = server.getHandler("list_tasks");
    const result = await handler({ projectId: "p1", sectionId: "sec2" });
    const text = result.content[0].text;
    expect(text).toContain("## Dev Done");
    expect(text).toContain("**Card C**");
    expect(text).not.toContain("**Card A**");
    expect(text).not.toContain("## Sprint Backlog");
  });

  it("list_tasks - should list available sections when sectionId not found", async () => {
    client.post.mockResolvedValue({
      success: true,
      obj: {
        data: [
          { _id: "sec1", text: "Sprint Backlog", done: false, inTrashcan: false, parentId: "p1", progress: 0, assignee: [], comments: [] },
          { _id: "t1", text: "Card A", done: false, inTrashcan: false, parentId: "sec1", progress: 0, assignee: [], comments: [] },
        ],
        tasksDone: [],
      },
    });

    const handler = server.getHandler("list_tasks");
    const result = await handler({ projectId: "p1", sectionId: "nope" });
    expect(result.content[0].text).toContain("Section nope not found");
    expect(result.content[0].text).toContain("Sprint Backlog (ID: sec1)");
  });

  it("list_tasks - should handle no tasks", async () => {
    client.post.mockResolvedValue({ success: true, obj: { data: [], tasksDone: [] } });

    const handler = server.getHandler("list_tasks");
    const result = await handler({ projectId: "p1" });
    expect(result.content[0].text).toContain("0/0 completed");
  });

  it("get_task - should show task details with comments and files", async () => {
    // GET /gantt/:id → task · GET /get/comment/file/:id → comments+files (route ใหม่แทน POST /data mode เก่า)
    client.get
      .mockResolvedValueOnce({
        success: true,
        obj: {
          _id: "t1", projectId: "p1", parentId: "sec1", text: "My Task", done: false, progress: 0.3, duration: 10,
          start_date: "2024-01-01", end_date: "2024-01-10", description: "Desc",
          assignee: ["u1", "u2"], follower: ["u3"], priority: "High", impact: "Medium",
          doneBy: "", doneDate: "", income: 1000, expenses: 500,
          toDolist: [{ check: true, name: "Sub task 1", assignee: "", doneBy: "" }],
          files: [{ defaultName: "file.pdf", pathFile: "1798file.pdf", inTrashcan: false }],
        },
      })
      .mockResolvedValueOnce({
        success: true,
        obj: [
          { _id: "f1", type: "file", defaultName: "file.pdf", pathFile: "1798file.pdf", createBy: "u1", createdAt: "2024-01-01" },
          { _id: "c1", type: "comment", text: "Hello", createBy: "u1", createName: "User One", createdAt: "2024-01-01" },
        ],
      });

    const handler = server.getHandler("get_task");
    const result = await handler({ taskId: "t1" });
    expect(client.get).toHaveBeenNthCalledWith(2, "/get/comment/file/t1");
    expect(result.content[0].text).toContain("My Task");
    expect(result.content[0].text).toContain("**Section/Parent ID:** sec1");
    expect(result.content[0].text).toContain("[x] Sub task 1");
    expect(result.content[0].text).toContain("Hello");
    expect(result.content[0].text).toContain("file.pdf");
  });

  it("get_task - should handle not found", async () => {
    client.get.mockResolvedValue({ success: true, obj: null });

    const handler = server.getHandler("get_task");
    const result = await handler({ taskId: "t1" });
    expect(result.content[0].text).toContain("not found");
  });

  it("create_task - should build body with optional fields", async () => {
    client.post.mockResolvedValue({
      success: true, obj: { _id: "t_new", text: "New Task" },
    });

    const handler = server.getHandler("create_task");
    await handler({
      projectId: "p1", name: "New Task", description: "Desc",
      startDate: "2024-01-01", endDate: "2024-01-10", duration: 10,
      priority: "High", parentTaskId: "t_parent",
    });

    expect(client.post).toHaveBeenCalledWith("/data/task", {
      projectId: "p1", text: "New Task", description: "Desc",
      start_date: "2024-01-01", end_date: "2024-01-10", duration: 10,
      priority: "High", parentId: "t_parent",
    });
  });

  it("create_task - should handle failure", async () => {
    client.post.mockResolvedValue({ success: false, message: "Error" });

    const handler = server.getHandler("create_task");
    const result = await handler({ projectId: "p1", name: "Fail" });
    expect(result.content[0].text).toContain("Failed to create");
  });

  it("update_task - should only send provided fields", async () => {
    client.put.mockResolvedValue({ success: true });

    const handler = server.getHandler("update_task");
    const result = await handler({ taskId: "t1", name: "Updated", progress: 0.8 });
    expect(client.put).toHaveBeenCalledWith("/data/task/t1", { text: "Updated", progress: 0.8 });
    expect(result.content[0].text).toContain("updated");
  });

  it("done_task - should mark task done", async () => {
    client.put.mockResolvedValue({ success: true });

    const handler = server.getHandler("done_task");
    const result = await handler({ taskId: "t1" });
    // [FIX: BUG-03T] backend requires explicit { done: true } body
    expect(client.put).toHaveBeenCalledWith("/done/task/t1", { done: true });
    expect(result.content[0].text).toContain("done");
  });

  it("delete_task - should delete task", async () => {
    client.del.mockResolvedValue({ success: true });

    const handler = server.getHandler("delete_task");
    const result = await handler({ taskId: "t1" });
    expect(client.del).toHaveBeenCalledWith("/data/task/t1");
    expect(result.content[0].text).toContain("deleted");
  });

  it("create_task_link - should create dependency", async () => {
    client.post.mockResolvedValue({ success: true });

    const handler = server.getHandler("create_task_link");
    const result = await handler({ projectId: "p1", sourceTaskId: "t1", targetTaskId: "t2" });
    expect(client.post).toHaveBeenCalledWith("/data/link", {
      projectId: "p1", source: "t1", target: "t2", type: "0",
    });
    expect(result.content[0].text).toContain("dependency");
  });

  it("formatTask - should mark overdue tasks", async () => {
    const pastDate = new Date(Date.now() - 86400000 * 3).toISOString();
    client.post.mockResolvedValue({
      success: true,
      obj: {
        data: [
          { _id: "t1", text: "Overdue Task", done: false, inTrashcan: false, end_date: pastDate, progress: 0, duration: 5, assignee: [], follower: [], comments: [] },
        ],
        tasksDone: [],
      },
    });

    const handler = server.getHandler("list_tasks");
    const result = await handler({ projectId: "p1" });
    expect(result.content[0].text).toContain("OVERDUE");
  });
});

describe("comment tools", () => {
  let server: ReturnType<typeof createMockServer>;
  let client: MockClient;

  beforeEach(() => {
    server = createMockServer();
    client = createMockClient();
    registerCommentTools(
      server as unknown as import("@modelcontextprotocol/sdk/server/mcp.js").McpServer,
      client as unknown as import("../client.js").ManaClient
    );
  });

  it("add_comment - should PUT comment", async () => {
    client.put.mockResolvedValue({ success: true });

    const handler = server.getHandler("add_comment");
    const result = await handler({ taskId: "t1", text: "Hello" });
    expect(client.put).toHaveBeenCalledWith("/push/comment/t1", { text: "Hello" });
    expect(result.content[0].text).toContain("Comment added");
  });

  it("update_comment - should PUT updated comment", async () => {
    client.put.mockResolvedValue({ success: true });

    // [FIX: BUG-01C] commentId (ObjectId) replaces commentIndex — backend looks up by _id
    const handler = server.getHandler("update_comment");
    const result = await handler({ taskId: "t1", commentId: "c123", text: "Updated" });
    expect(client.put).toHaveBeenCalledWith("/update/comment/t1", { _id: "c123", text: "Updated" });
    expect(result.content[0].text).toContain("updated");
  });

  it("add_assignee - should PUT assignee", async () => {
    client.put.mockResolvedValue({ success: true });

    const handler = server.getHandler("add_assignee");
    const result = await handler({ taskId: "t1", userId: "u1" });
    expect(client.put).toHaveBeenCalledWith("/push/assignee/t1", { userId: "u1" });
    expect(result.content[0].text).toContain("assigned");
  });

  it("remove_assignee - should PUT remove", async () => {
    client.put.mockResolvedValue({ success: true });

    const handler = server.getHandler("remove_assignee");
    const result = await handler({ taskId: "t1", userId: "u1" });
    expect(client.put).toHaveBeenCalledWith("/pull/assignee/t1", { userId: "u1" });
    expect(result.content[0].text).toContain("removed");
  });

  it("add_follower - should PUT follower", async () => {
    client.put.mockResolvedValue({ success: true });

    const handler = server.getHandler("add_follower");
    const result = await handler({ taskId: "t1", userId: "u1" });
    expect(client.put).toHaveBeenCalledWith("/push/follower/t1", { userId: "u1" });
    expect(result.content[0].text).toContain("follower");
  });
});

describe("dashboard tools", () => {
  let server: ReturnType<typeof createMockServer>;
  let client: MockClient;

  beforeEach(() => {
    server = createMockServer();
    client = createMockClient();
    registerDashboardTools(
      server as unknown as import("@modelcontextprotocol/sdk/server/mcp.js").McpServer,
      client as unknown as import("../client.js").ManaClient
    );
  });

  it("get_workspace_summary - should return JSON dashboard", async () => {
    client.post.mockResolvedValue({
      success: true, obj: { totalTasks: 100, completed: 50 },
    });

    const handler = server.getHandler("get_workspace_summary");
    const result = await handler({ workspaceId: "w1" });
    expect(result.content[0].text).toContain("totalTasks");
  });

  // The backend only answers when the body carries `period` (0 = all time, n = the last n days);
  // without it every workspace is an "invalid data" - seen on a real deployment.
  it("get_workspace_summary - sends the period the backend requires (all time by default)", async () => {
    client.post.mockResolvedValue({ success: true, obj: { totalTasks: 100, completed: 50 } });

    const handler = server.getHandler("get_workspace_summary");
    await handler({ workspaceId: "w1" });
    expect(client.post).toHaveBeenCalledWith("/dashboard/workspace", { workspaceId: "w1", period: 0 });
  });

  it("get_workspace_summary - passes a period given by the caller on", async () => {
    client.post.mockResolvedValue({ success: true, obj: { totalTasks: 3, completed: 1 } });

    const handler = server.getHandler("get_workspace_summary");
    await handler({ workspaceId: "w1", period: 7 });
    expect(client.post).toHaveBeenCalledWith("/dashboard/workspace", { workspaceId: "w1", period: 7 });
  });

  it("get_workspace_summary - says so instead of printing an error text as if it were data", async () => {
    client.post.mockResolvedValue({ success: false, data: "invalid data" });

    const handler = server.getHandler("get_workspace_summary");
    const result = await handler({ workspaceId: "w1" });
    expect(result.content[0].text).toContain("Failed");
    expect(result.content[0].text).not.toContain("```json");
  });

  it("get_workspace_summary - should handle no data", async () => {
    client.post.mockResolvedValue({ success: true, obj: null });

    const handler = server.getHandler("get_workspace_summary");
    const result = await handler({ workspaceId: "w1" });
    expect(result.content[0].text).toContain("No dashboard data");
  });

  it("get_project_dashboard - should include optional projectId", async () => {
    // [FIX: BUG-02A] dashboard is computed in MCP from GET /get/all/projects/:ws
    client.get.mockResolvedValue({
      success: true,
      obj: [
        { _id: "p1", name: "Project 1", status: 2, task: 10, tasksDone: 5, inTrashcan: false, isSave: false },
        { _id: "p2", name: "Project 2", status: 2, task: 4, tasksDone: 4, inTrashcan: false, isSave: false },
      ],
    });

    const handler = server.getHandler("get_project_dashboard");
    const result = await handler({ workspaceId: "w1", projectId: "p1" });
    expect(client.get).toHaveBeenCalledWith("/get/all/projects/w1");
    expect(result.content[0].text).toContain("Project 1");
    expect(result.content[0].text).not.toContain("Project 2");
    expect(result.content[0].text).toContain("5/10 tasks (50%)");
  });

  it("get_project_dashboard - should work without projectId", async () => {
    client.get.mockResolvedValue({
      success: true,
      obj: [
        { _id: "p1", name: "Project 1", status: 2, task: 10, tasksDone: 5, inTrashcan: false, isSave: false },
        { _id: "p2", name: "Project 2", status: 3, task: 4, tasksDone: 4, inTrashcan: false, isSave: false },
      ],
    });

    const handler = server.getHandler("get_project_dashboard");
    const result = await handler({ workspaceId: "w1" });
    expect(client.get).toHaveBeenCalledWith("/get/all/projects/w1");
    expect(result.content[0].text).toContain("Project 1");
    expect(result.content[0].text).toContain("Project 2");
    expect(result.content[0].text).toContain("9/14 tasks");
  });

  it("get_overdue_tasks - should filter overdue non-done tasks", async () => {
    const pastDate = new Date(Date.now() - 86400000 * 2).toISOString();
    // [FIX: BUG-03A] POST /data {mode:"cards"} → res.obj = { data, tasksDone }
    client.post.mockResolvedValue({
      success: true,
      obj: {
        data: [
          { _id: "t1", text: "Overdue", done: false, inTrashcan: false, end_date: pastDate },
          { _id: "t2", text: "Done", done: true, inTrashcan: false, end_date: pastDate },
          { _id: "t3", text: "Active", done: false, inTrashcan: false, end_date: new Date(Date.now() + 86400000 * 5).toISOString() },
        ],
        tasksDone: [],
      },
    });

    const handler = server.getHandler("get_overdue_tasks");
    const result = await handler({ projectId: "p1" });
    expect(client.post).toHaveBeenCalledWith("/data", { projectId: "p1", mode: "cards" });
    expect(result.content[0].text).toContain("Overdue");
    expect(result.content[0].text).toContain("days overdue");
    expect(result.content[0].text).not.toContain("Done");
    expect(result.content[0].text).not.toContain("Active");
  });

  it("get_overdue_tasks - should show message when none overdue", async () => {
    client.post.mockResolvedValue({
      success: true,
      obj: { data: [], tasksDone: [] },
    });

    const handler = server.getHandler("get_overdue_tasks");
    const result = await handler({ projectId: "p1" });
    expect(result.content[0].text).toContain("No overdue tasks");
  });
});

describe("member tools", () => {
  let server: ReturnType<typeof createMockServer>;
  let client: MockClient;

  beforeEach(() => {
    server = createMockServer();
    client = createMockClient();
    registerMemberTools(
      server as unknown as import("@modelcontextprotocol/sdk/server/mcp.js").McpServer,
      client as unknown as import("../client.js").ManaClient
    );
  });

  // move_card (same project) needs the task's current project for PUT /move/card/:id. It used to read the
  // task with GET /get/task/:id, a route the backend has never had: since the client rejects non-JSON answers
  // (an HTML 404) every move failed. The task is now read with GET /gantt/:id — the route get_task uses.
  it("move_card - same project: reads the task from GET /gantt/:id and moves it with PUT /move/card/:id", async () => {
    client.get.mockResolvedValue({ success: true, obj: { _id: "t1", projectId: "p1" } });
    client.put.mockResolvedValue({ success: true });
    const result = await server.getHandler("move_card")({ taskId: "t1", toSectionId: "sec2" });
    expect(client.get).toHaveBeenCalledWith("/gantt/t1");
    expect(client.put).toHaveBeenCalledWith("/move/card/t1", { activityId: "sec2", projectId: "p1" });
    expect(result.content[0].text).toContain("moved");
  });

  it("move_card - when the task cannot be read, falls back to the parentId update instead of failing", async () => {
    client.get.mockRejectedValue(new Error("Mana API GET /gantt/t1 returned non-JSON response: HTTP 404 Not Found"));
    client.put.mockImplementation(async (path: string) =>
      path === "/move/card/t1" ? { success: false, data: "internal server error" } : { success: true }
    );
    const result = await server.getHandler("move_card")({ taskId: "t1", toSectionId: "sec2" });
    expect(client.put).toHaveBeenCalledWith("/move/card/t1", { activityId: "sec2" });
    expect(client.put).toHaveBeenCalledWith("/data/task/t1", { parentId: "sec2" });
    expect(result.content[0].text).toContain("moved");
  });

  // GET /get/user/in/workspace/:id answers with the members GROUPED BY ROLE - { admins, members, guest } -
  // and each entry carries `_id`, `name` (first and last name together) and `email`. The role is the group;
  // there is no `isAdmin` / `isGuest` on the entries. (backend/db/workspace/getUserInWorkspace.db.js)
  it("list_workspace_members - lists admins, members and guests from the grouped response", async () => {
    client.get.mockResolvedValue({
      success: true,
      data: "get user in workspace",
      obj: {
        admins: [{ _id: "u1", name: "Ada Admin", email: "ada@example.com" }],
        members: [{ _id: "u2", name: "Bob Member", email: "bob@example.com" }],
        guest: [{ _id: "u3", name: "Gus Guest", email: "gus@example.com" }],
      },
    });

    const handler = server.getHandler("list_workspace_members");
    const result = await handler({ workspaceId: "w1" });
    const text = result.content[0].text;
    expect(text).toContain("Workspace members (3)");
    expect(text).toContain("Ada Admin (admin)");
    expect(text).toContain("ada@example.com");
    expect(text).toContain("[ID: u1]");
    expect(text).toContain("Bob Member (member)");
    expect(text).toContain("bob@example.com");
    expect(text).toContain("[ID: u2]");
    expect(text).toContain("Gus Guest (guest)");
    expect(text).toContain("gus@example.com");
    expect(text).toContain("[ID: u3]");
  });

  it("list_workspace_members - says so when the workspace has no members at all", async () => {
    client.get.mockResolvedValue({
      success: true,
      data: "get user in workspace",
      obj: { admins: [], members: [], guest: [] },
    });

    const handler = server.getHandler("list_workspace_members");
    const result = await handler({ workspaceId: "w1" });
    expect(result.content[0].text).toBe("No members.");
  });

  it("list_workspace_members - reports a refused request", async () => {
    client.get.mockResolvedValue({ success: false, data: "not to acess", obj: null });

    const handler = server.getHandler("list_workspace_members");
    const result = await handler({ workspaceId: "w1" });
    expect(result.content[0].text).toBe("Failed: not to acess");
  });

  // GET /get/user/in/project/:id groups them the same way; a project has no guests.
  // (backend/db/projects/getUserInProject.db.js)
  it("list_project_members - lists admins and members from the grouped response", async () => {
    client.get.mockResolvedValue({
      success: true,
      data: "get user in project success",
      obj: {
        admins: [{ _id: "u1", name: "Ada Admin", email: "ada@example.com" }],
        members: [
          { _id: "u2", name: "Bob Member", email: "bob@example.com" },
          { _id: "u3", name: "Gus Guest", email: "" },
        ],
      },
    });

    const handler = server.getHandler("list_project_members");
    const result = await handler({ projectId: "p1" });
    const text = result.content[0].text;
    expect(text).toContain("Project members (3)");
    expect(text).toContain("Ada Admin (admin)");
    expect(text).toContain("Bob Member (member)");
    expect(text).toContain("Gus Guest (member)");
    expect(text).toContain("[ID: u3]");
  });

  it("list_project_members - says so when the project has no members", async () => {
    client.get.mockResolvedValue({ success: true, obj: { admins: [], members: [] } });

    const handler = server.getHandler("list_project_members");
    const result = await handler({ projectId: "p1" });
    expect(result.content[0].text).toBe("No members.");
  });

  it("list_project_members - reports a refused request", async () => {
    client.get.mockResolvedValue({ success: false, data: "not to acess", obj: null });

    const handler = server.getHandler("list_project_members");
    const result = await handler({ projectId: "p1" });
    expect(result.content[0].text).toBe("Failed: not to acess");
  });

  it("both tools still read a plain list whose entries carry the role (an older backend)", async () => {
    const plain = [
      { _id: "u1", name: "Ada", surname: "Admin", email: "ada@example.com", isAdmin: true },
      { _id: "u3", name: "Gus", surname: "Guest", email: "gus@example.com", isGuest: true },
    ];
    client.get.mockResolvedValue({ success: true, obj: plain });

    const workspace = await server.getHandler("list_workspace_members")({ workspaceId: "w1" });
    expect(workspace.content[0].text).toContain("Workspace members (2)");
    expect(workspace.content[0].text).toContain("Ada Admin (admin)");
    expect(workspace.content[0].text).toContain("Gus Guest (guest)");

    client.get.mockResolvedValue({ success: true, obj: [{ _id: "u1", name: "Ada", surname: "Admin", role: "admin" }] });
    const project = await server.getHandler("list_project_members")({ projectId: "p1" });
    expect(project.content[0].text).toContain("Ada Admin (admin)");
  });
});

describe("search tools", () => {
  let server: ReturnType<typeof createMockServer>;
  let client: MockClient;

  beforeEach(() => {
    server = createMockServer();
    client = createMockClient();
    registerSearchTools(
      server as unknown as import("@modelcontextprotocol/sdk/server/mcp.js").McpServer,
      client as unknown as import("../client.js").ManaClient
    );
  });

  it("search_tasks - should return matching tasks", async () => {
    client.post.mockResolvedValue({
      success: true,
      obj: [
        { _id: "t1", text: "Design homepage", done: false, start_date: "2024-01-01", end_date: "2024-01-10" },
        { _id: "t2", text: "Design about page", done: true, start_date: "2024-02-01", end_date: "2024-02-10" },
      ],
    });

    const handler = server.getHandler("search_tasks");
    const result = await handler({ query: "Design", projectId: "p1" });
    expect(result.content[0].text).toContain("Design homepage");
    expect(result.content[0].text).toContain("2 found");
    // [FIX: TC-S02] backend search reads `words`, not `text`
    expect(client.post).toHaveBeenCalledWith("/search/task", { words: "Design", projectId: "p1" });
  });

  it("search_tasks - should handle no results", async () => {
    client.post.mockResolvedValue({ success: true, obj: null });

    const handler = server.getHandler("search_tasks");
    const result = await handler({ query: "Nothing", projectId: "p1" });
    expect(result.content[0].text).toContain("No tasks found");
  });
});

// [FIX: ISSUE-04] regression tests — mutation handlers must surface backend
// failures instead of always reporting success.
describe("mutation tools - backend failure handling (ISSUE-04)", () => {
  let server: ReturnType<typeof createMockServer>;
  let client: MockClient;

  function fresh(taskRegister: typeof registerTaskTools, commentRegister: typeof registerCommentTools) {
    server = createMockServer();
    client = createMockClient();
    taskRegister(
      server as unknown as import("@modelcontextprotocol/sdk/server/mcp.js").McpServer,
      client as unknown as import("../client.js").ManaClient
    );
    commentRegister(
      server as unknown as import("@modelcontextprotocol/sdk/server/mcp.js").McpServer,
      client as unknown as import("../client.js").ManaClient
    );
  }

  it("done_task - reports failure when backend rejects", async () => {
    fresh(registerTaskTools, registerCommentTools);
    client.put.mockResolvedValue({ success: false, message: "Not allowed" });
    const result = await server.getHandler("done_task")({ taskId: "t1" });
    expect(result.content[0].text).toContain("Failed to mark task t1");
    expect(result.content[0].text).toContain("Not allowed");
  });

  it("delete_task - reports failure when backend rejects", async () => {
    fresh(registerTaskTools, registerCommentTools);
    client.del.mockResolvedValue({ success: false, message: "Permission denied" });
    const result = await server.getHandler("delete_task")({ taskId: "t1" });
    expect(result.content[0].text).toContain("Failed to delete task t1");
    expect(result.content[0].text).toContain("Permission denied");
  });

  it("add_comment - reports failure when backend rejects", async () => {
    fresh(registerTaskTools, registerCommentTools);
    client.put.mockResolvedValue({ success: false });
    const result = await server.getHandler("add_comment")({ taskId: "t1", text: "hi" });
    expect(result.content[0].text).toContain("Failed to add comment");
  });

  it("update_comment - reports failure when backend rejects", async () => {
    fresh(registerTaskTools, registerCommentTools);
    client.put.mockResolvedValue({ success: false, message: "Index out of range" });
    const result = await server.getHandler("update_comment")({ taskId: "t1", commentIndex: 9, text: "x" });
    expect(result.content[0].text).toContain("Failed to update comment");
    expect(result.content[0].text).toContain("Index out of range");
  });

  it("add_follower - reports failure when backend rejects", async () => {
    fresh(registerTaskTools, registerCommentTools);
    client.put.mockResolvedValue({ success: false });
    const result = await server.getHandler("add_follower")({ taskId: "t1", userId: "u1" });
    expect(result.content[0].text).toContain("Failed to add follower");
  });
});

describe("file tools", () => {
  let server: ReturnType<typeof createMockServer>;
  let client: MockClient;

  beforeEach(() => {
    server = createMockServer();
    client = createMockClient();
    registerFileTools(
      server as unknown as import("@modelcontextprotocol/sdk/server/mcp.js").McpServer,
      client as unknown as import("../client.js").ManaClient
    );
  });

  it("download_file - returns the presigned link with expiry", async () => {
    client.get.mockResolvedValue({
      success: true,
      obj: { url: "https://bucket.s3.ap-southeast-1.amazonaws.com/gantt/t1/report.pdf?X-Amz-Signature=abc", expiresIn: 300 },
    });

    const result = await server.getHandler("download_file")({ taskId: "t1", fileName: "report.pdf" });
    expect(client.get).toHaveBeenCalledWith("/file/link/t1/report.pdf");
    expect(result.content[0].text).toContain("https://bucket.s3.ap-southeast-1.amazonaws.com/gantt/t1/report.pdf?X-Amz-Signature=abc");
    expect(result.content[0].text).toContain("expires in 5 minutes");
  });

  it("download_file - URL-encodes unsafe file names in the request path", async () => {
    client.get.mockResolvedValue({ success: true, obj: { url: "https://x/y", expiresIn: 300 } });
    await server.getHandler("download_file")({ taskId: "t1", fileName: "my file (v2).pdf" });
    expect(client.get).toHaveBeenCalledWith("/file/link/t1/my%20file%20(v2).pdf");
  });

  // local storage (prod วันนี้): link เป็น path สัมพัทธ์ → ดึงไบต์ผ่าน /file/download ที่ auth แล้ว
  function fakeRawResponse(contentType: string, body: Buffer) {
    return {
      ok: true,
      status: 200,
      statusText: "OK",
      headers: { get: (name: string) => (name.toLowerCase() === "content-type" ? contentType : null) },
      arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
    };
  }

  it("download_file - local storage: image comes back as an image content block", async () => {
    client.get.mockResolvedValue({ success: true, obj: { url: "/download/gantt/t1/pic.png", expiresIn: 300 } });
    const png = Buffer.from("89504e470d0a1a0a", "hex"); // PNG magic bytes
    client.getRaw.mockResolvedValue(fakeRawResponse("image/png", png));

    const result = await server.getHandler("download_file")({ taskId: "t1", fileName: "pic.png" });
    expect(client.getRaw).toHaveBeenCalledWith("/file/download/t1/pic.png");
    expect(result.content[0].type).toBe("image");
    expect((result.content[0] as { data?: string }).data).toBe(png.toString("base64"));
    expect((result.content[0] as { mimeType?: string }).mimeType).toBe("image/png");
    expect(result.content[1].type).toBe("text");
    expect(result.content[1].text).toContain("pic.png");
  });

  it("download_file - local storage: text file comes back as text content", async () => {
    client.get.mockResolvedValue({ success: true, obj: { url: "/download/gantt/t1/notes.txt", expiresIn: 300 } });
    client.getRaw.mockResolvedValue(fakeRawResponse("text/plain", Buffer.from("hello world")));

    const result = await server.getHandler("download_file")({ taskId: "t1", fileName: "notes.txt" });
    expect(result.content[0].type).toBe("text");
    expect(result.content[0].text).toContain("hello world");
  });

  // 28 Dec 2026: an .xlsx came out as text — its type carries "openxmlformats", and "xml" was enough to call it text
  it("download_file - local storage: a spreadsheet (a zip under a type that carries \"xml\") is saved as a file, never shown as text", async () => {
    client.get.mockResolvedValue({ success: true, obj: { url: "/download/gantt/t1/report.xlsx", expiresIn: 300 } });
    const book = Buffer.concat([Buffer.from("504b0304", "hex"), Buffer.from([0x14, 0x00, 0x06, 0x00, 0x08, 0x00, 0x00, 0x00]), Buffer.from("report.xlsx"), Buffer.alloc(64, 0)]);
    client.getRaw.mockResolvedValue(fakeRawResponse("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", book));

    const result = await server.getHandler("download_file")({ taskId: "t1", fileName: "report.xlsx" });
    expect(result.content[0].type).toBe("text");
    const text = (result.content[0] as { text?: string }).text || "";
    expect(text).toContain("Saved **report.xlsx**");
    expect(text).toContain("/tmp/manawork-files/t1/report.xlsx");
    expect(text).not.toContain("PK");
    expect(fs.readFileSync("/tmp/manawork-files/t1/report.xlsx")).toEqual(book);
    fs.rmSync("/tmp/manawork-files/t1", { recursive: true, force: true });
  });

  it("download_file - local storage: text whose type says xml is still shown as text", async () => {
    client.get.mockResolvedValue({ success: true, obj: { url: "/download/gantt/t1/notes.xml", expiresIn: 300 } });
    client.getRaw.mockResolvedValue(fakeRawResponse("application/xml; charset=utf-8", Buffer.from("<note><to>you</to></note>")));

    const result = await server.getHandler("download_file")({ taskId: "t1", fileName: "notes.xml" });
    expect(result.content[0].type).toBe("text");
    expect((result.content[0] as { text?: string }).text).toContain("<note><to>you</to></note>");
  });

  it("download_file - reports failure without leaking whether the file exists", async () => {
    client.get.mockResolvedValue({ success: false, data: "not found data", obj: null });
    client.getRaw.mockResolvedValue({ ok: false, status: 404, statusText: "Not Found", headers: { get: () => null }, arrayBuffer: async () => new ArrayBuffer(0) });

    const result = await server.getHandler("download_file")({ taskId: "t1", fileName: "report.pdf" });
    expect(result.content[0].text).toContain("Failed to download");
    expect(result.content[0].text).toContain("404");
  });
});

describe("file tools - upload_file", () => {
  let server: ReturnType<typeof createMockServer>;
  let client: MockClient;
  const tmp = "/tmp/opencode/upload-test.txt";

  beforeEach(async () => {
    server = createMockServer();
    client = createMockClient();
    registerFileTools(
      server as unknown as import("@modelcontextprotocol/sdk/server/mcp.js").McpServer,
      client as unknown as import("../client.js").ManaClient
    );
    const { writeFile, mkdir } = await import("node:fs/promises");
    await mkdir("/tmp/opencode", { recursive: true });
    await writeFile(tmp, "hello attachment");
  });

  it("upload_file - posts multipart with the task id and reports the stored name", async () => {
    client.postMultipart.mockResolvedValue({ success: true, obj: { name: "1737_upload-test.txt", mimetype: "text/plain" } });

    const result = await server.getHandler("upload_file")({ taskId: "t1", filePath: tmp });
    expect(client.postMultipart).toHaveBeenCalledWith("/upload/file", expect.any(FormData));
    const form = client.postMultipart.mock.calls[0][1] as FormData;
    expect(form.get("_id")).toBe("t1");
    expect((form.get("file") as File).name).toBe("upload-test.txt");
    expect(result.content[0].text).toContain("1737_upload-test.txt");
    expect(result.content[0].text).toContain("task t1");
  });

  it("upload_file - surfaces backend rejection (malware scan)", async () => {
    client.postMultipart.mockResolvedValue({ success: false, data: "upload rejected: file content looks like Windows executable (MZ)" });
    const result = await server.getHandler("upload_file")({ taskId: "t1", filePath: tmp });
    expect(result.content[0].text).toContain("Upload rejected");
    expect(result.content[0].text).toContain("Windows executable");
  });

  it("upload_file - missing local file fails before any request", async () => {
    const result = await server.getHandler("upload_file")({ taskId: "t1", filePath: "/tmp/opencode/definitely-missing-xyz.bin" });
    expect(result.content[0].text).toContain("file not found");
    expect(client.postMultipart).not.toHaveBeenCalled();
  });
});
